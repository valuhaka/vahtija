import datetime as dt
import gzip
import io
import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace

import pytest
from test_cloudnc import FakeSite, make_client

from pipeline import archive, backfill
from pipeline.adapters import CloudNCAdapter
from pipeline.backfill import backfill_source, load_sources
from pipeline.raw_store import Index, R2RawStore


class NoSuchKey(Exception):
    def __init__(self):
        self.response = {"Error": {"Code": "NoSuchKey"}}


class FakeS3:
    """The few S3 calls the archive makes, in memory."""

    def __init__(self):
        self.objects: dict[str, bytes] = {}
        self.calls: list[str] = []

    def put_object(self, Bucket, Key, Body, ContentType=None):
        self.calls.append(f"put {Key}")
        self.objects[Key] = bytes(Body)

    def get_object(self, Bucket, Key):
        self.calls.append(f"get {Key}")
        if Key not in self.objects:
            raise NoSuchKey()
        return {"Body": io.BytesIO(self.objects[Key])}

    def delete_object(self, Bucket, Key):
        self.objects.pop(Key, None)

    def get_paginator(self, name):
        assert name == "list_objects_v2"
        s3 = self

        class Pages:
            def paginate(self, Bucket, Prefix):
                s3.calls.append(f"list {Prefix}")
                keys = sorted(k for k in s3.objects if k.startswith(Prefix))
                for i in range(0, max(len(keys), 1), 2):  # two to a page
                    yield (
                        {
                            "Contents": [
                                {"Key": k, "Size": len(s3.objects[k])} for k in keys[i : i + 2]
                            ]
                        }
                        if keys
                        else {}
                    )

        return Pages()


@pytest.fixture
def source():
    return replace(load_sources()["pirha-aluevaltuusto"], since=dt.date(2025, 6, 1))


def test_r2_store_writes_once_and_lists_each_org_once():
    s3 = FakeS3()
    s3.objects["raw/pirha/" + "a" * 64 + ".pdf"] = b"old"
    s3.objects["raw/pirha/" + "b" * 64 + ".pdf"] = b"old"
    s3.objects["raw/pirha/" + "c" * 64 + ".pdf"] = b"old"
    store = R2RawStore(s3, "bucket")
    assert store.exists("raw/pirha/" + "c" * 64 + ".pdf")  # on the second page
    assert not store.exists("raw/pirha/" + "d" * 64 + ".pdf")
    key, sha, written = store.put("pirha", b"%PDF new", "pdf")
    assert written and key == f"raw/pirha/{sha}.pdf" and s3.objects[key] == b"%PDF new"
    assert store.put("pirha", b"%PDF new", "pdf")[2] is False
    assert store.exists(key)
    assert [c for c in s3.calls if c.startswith("list")] == ["list raw/pirha/"]
    assert not store.exists("not/a/raw/key")


def test_backfill_into_r2_oldest_first(tmp_path, source, caplog):
    s3 = FakeS3()
    store = R2RawStore(s3, "bucket")
    index = Index(tmp_path / "vahti.sqlite")
    caplog.set_level("INFO", logger="vahti.backfill")
    with make_client(FakeSite()) as client:
        stats = backfill_source(
            "pirha-aluevaltuusto", source, CloudNCAdapter(client), store, index, oldest_first=True
        )
    assert stats["meetings"] == 4 and stats["failed"] == 0
    raw = [k for k in s3.objects if k.startswith("raw/pirha/")]
    assert len(raw) == stats["files_new"] > 0
    assert not (tmp_path / "raw").exists()  # nothing on disk
    days = [r.getMessage().split()[1] for r in caplog.records if "pirha-aluevaltuusto 20" in
            r.getMessage()]  # fmt: skip
    assert len(days) == 4 and days == sorted(days)

    # The next run holds everything: no file is written again.
    with make_client(FakeSite()) as client:
        again = backfill_source(
            "pirha-aluevaltuusto", source, CloudNCAdapter(client), store, index, oldest_first=True
        )
    assert again["files_new"] == 0 and again["documents_new"] == 0


def test_stop_leaves_the_rest_for_the_next_run(tmp_path, source):
    store = R2RawStore(FakeS3(), "bucket")
    index = Index(tmp_path / "vahti.sqlite")
    backfill.stop.set()
    try:
        with make_client(FakeSite()) as client:
            stats = backfill_source(
                "pirha-aluevaltuusto", source, CloudNCAdapter(client), store, index
            )
    finally:
        backfill.stop.clear()
    assert stats["meetings"] == 0 and stats["stopped"] == 4


def test_sqlite_takes_several_writers(tmp_path, monkeypatch):
    """The backfill's jobs on one SQLite file (WAL): every write lands."""
    monkeypatch.delenv("VAHTI_DATABASE_URL", raising=False)
    Index.open(tmp_path).close()
    db = sqlite3.connect(tmp_path / "vahti.sqlite")
    db.execute("PRAGMA journal_mode=WAL")
    db.close()

    def write(n: int) -> None:
        index = Index.open(tmp_path)
        try:
            for i in range(50):
                index.start_run(f"source-{n}-{i}")
        finally:
            index.close()

    with ThreadPoolExecutor(6) as pool:
        list(pool.map(write, range(6)))
    db = sqlite3.connect(tmp_path / "vahti.sqlite")
    assert db.execute("SELECT count(*) FROM run_log").fetchone()[0] == 300


def test_index_round_trip_and_lock(tmp_path):
    s3 = FakeS3()
    path = tmp_path / "a" / "vahti.sqlite"
    assert archive.pull_index(s3, "bucket", path) is False  # the first run: none yet
    path.parent.mkdir()
    db = sqlite3.connect(path)
    db.execute("CREATE TABLE t (x)")
    db.execute("INSERT INTO t VALUES (42)")
    db.commit()
    db.close()
    archive.push_index(s3, "bucket", path)
    assert gzip.decompress(s3.objects[archive.INDEX_KEY]).startswith(b"SQLite format 3")

    other = tmp_path / "b" / "vahti.sqlite"
    assert archive.pull_index(s3, "bucket", other) is True
    assert sqlite3.connect(other).execute("SELECT x FROM t").fetchone()[0] == 42
    assert archive.pull_index(s3, "bucket", other) is False  # a local index wins

    archive.take_lock(s3, "bucket")
    with pytest.raises(SystemExit, match="being collected"):
        archive.take_lock(s3, "bucket")
    stale = {"host": "laptop", "since": "2026-01-01T00:00:00+00:00"}
    s3.objects[archive.LOCK_KEY] = json.dumps(stale).encode()
    archive.take_lock(s3, "bucket")  # a stale lock is taken over
    archive.drop_lock(s3, "bucket")
    assert archive.read_lock(s3, "bucket") is None


def test_run_collects_without_the_production_database(tmp_path, monkeypatch):
    s3 = FakeS3()
    monkeypatch.setattr(archive, "r2_client", lambda: (s3, "bucket"))
    monkeypatch.setenv("VAHTI_DATABASE_URL", "postgresql://prod.example/db")
    seen = {}

    def fake_main(argv):
        seen["argv"] = argv
        seen["db"] = __import__("os").environ.get("VAHTI_DATABASE_URL")
        seen["kinds"] = __import__("os").environ.get("VAHTI_KINDS")
        Index.open(tmp_path).close()
        return 0

    monkeypatch.setattr(backfill, "main", fake_main)
    monkeypatch.delenv("VAHTI_KINDS", raising=False)
    assert archive.main(["--data-dir", str(tmp_path), "run", "--jobs", "3"]) == 0
    assert seen["db"] is None
    assert seen["kinds"] == "county,municipality"
    assert {"--all-years", "--oldest-first", "r2"} <= set(seen["argv"])
    assert archive.INDEX_KEY in s3.objects and archive.LOCK_KEY not in s3.objects


def test_s3_endpoint_r2_by_default(monkeypatch):
    from pipeline.raw_store import s3_endpoint

    monkeypatch.delenv("VAHTI_R2_ENDPOINT", raising=False)
    monkeypatch.delenv("VAHTI_R2_REGION", raising=False)
    monkeypatch.setenv("VAHTI_R2_ACCOUNT_ID", "abc")
    assert s3_endpoint() == ("https://abc.r2.cloudflarestorage.com", "auto")


def test_s3_endpoint_b2_region_from_host(monkeypatch):
    from pipeline.raw_store import s3_endpoint

    monkeypatch.delenv("VAHTI_R2_ACCOUNT_ID", raising=False)
    monkeypatch.delenv("VAHTI_R2_REGION", raising=False)
    monkeypatch.setenv("VAHTI_R2_ENDPOINT", "s3.eu-central-003.backblazeb2.com/")
    assert s3_endpoint() == ("https://s3.eu-central-003.backblazeb2.com", "eu-central-003")
    monkeypatch.setenv("VAHTI_R2_REGION", "custom")
    assert s3_endpoint()[1] == "custom"


def test_r2_client_b2_needs_no_account_id(monkeypatch):
    from pipeline.raw_store import r2_client

    monkeypatch.delenv("VAHTI_R2_ACCOUNT_ID", raising=False)
    monkeypatch.setenv("VAHTI_R2_ENDPOINT", "https://s3.eu-central-003.backblazeb2.com")
    monkeypatch.setenv("VAHTI_R2_ACCESS_KEY_ID", "k")
    monkeypatch.setenv("VAHTI_R2_SECRET_ACCESS_KEY", "s")
    monkeypatch.setenv("VAHTI_R2_BUCKET", "vahti-archive")
    client, bucket = r2_client()
    assert bucket == "vahti-archive"
    assert client.meta.endpoint_url == "https://s3.eu-central-003.backblazeb2.com"
    assert client.meta.region_name == "eu-central-003"
