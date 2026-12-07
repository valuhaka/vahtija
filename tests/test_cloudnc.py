import datetime as dt
import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path

import httpx
import pytest

from pipeline.adapters import CloudNCAdapter
from pipeline.adapters.cloudnc import parse_body_page
from pipeline.backfill import backfill_source, load_sources
from pipeline.http import (
    MissingDocument,
    Pacer,
    PoliteClient,
    Robots,
    RobotsDisallowed,
    cloud_of,
)
from pipeline.raw_store import Index, LocalRawStore, guess_ext
from pipeline.status import missing_report, summary

FIX = Path(__file__).parent / "fixtures" / "cloudnc"
BASE = "https://pirha.cloudnc.fi"


def pdf(tag: str) -> bytes:
    return b"%PDF-1.7\n" + tag.encode() + b"\n%%EOF"


class FakeSite:
    """Serves the fixtures as pirha.cloudnc.fi and records every request."""

    def __init__(self):
        self.requests: list[str] = []
        self.pages = {
            "/robots.txt": ((FIX / "robots.txt").read_bytes(), "text/plain"),
            "/fi-FI/Toimielimet/Aluevaltuusto": (
                (FIX / "body_aluevaltuusto.html").read_bytes(),
                "text/html",
            ),
            "/fi-FI/Toimielimet/Aluevaltuusto/Kokous_3112025": (
                (FIX / "meeting_3112025.html").read_bytes(),
                "text/html",
            ),
        }
        for item in (39447, 39448, 39450, 39451):
            self.pages[f"/fi-FI/content/{item}/14583"] = (
                (FIX / f"item_{item}.html").read_bytes(),
                "text/html",
            )
        for i, slug in enumerate(["Kokous_2112026", "Kokous_2192026", "Kokous_962025"]):
            dl = f"/download/noname/{{aaaaaaaa-0000-0000-0000-00000000000{i}}}/9000{i}"
            html = (
                f"<html><body><h1>Aluevaltuusto</h1><h2>Pöytäkirja "
                f'<a href="{BASE}{dl}">Lataa</a></h2></body></html>'
            ).encode()
            self.pages[f"/fi-FI/Toimielimet/Aluevaltuusto/{slug}"] = (html, "text/html")
            self.pages[dl] = (pdf(slug), "application/pdf")
        self.pages["/download/noname/{21b67a7a-666c-4aeb-ad8b-62c7a25d8b61}/71217"] = (
            pdf("minutes 3.11.2025"),
            "application/pdf",
        )
        self.pages["/download/noname/{ea2e3042-496b-4f85-9e4c-9cb61ff1be78}/71219"] = (
            pdf("attachment 71219"),
            "application/pdf",
        )
        self.pages["/download/noname/{5d4f5158-7a3f-4f04-85a2-228fa0bf82db}/71228"] = (
            pdf("attachment 71228"),
            "application/pdf",
        )

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.raw_path.decode()
        from urllib.parse import unquote

        path = unquote(path)
        self.requests.append(path)
        if path not in self.pages:
            return httpx.Response(404, text="not found")
        body, ctype = self.pages[path]
        headers = {"content-type": ctype + ("; charset=utf-8" if ctype.startswith("text") else "")}
        if ctype == "application/pdf":
            headers["content-disposition"] = 'attachment; filename="doc.pdf"'
        return httpx.Response(200, content=body, headers=headers)


class FakeClock:
    def __init__(self):
        self.t = 0.0
        self.sleeps: list[float] = []

    def clock(self):
        return self.t

    def sleep(self, s):
        self.sleeps.append(s)
        self.t += s


def make_client(site: FakeSite, clock: FakeClock | None = None) -> PoliteClient:
    clock = clock or FakeClock()
    return PoliteClient(
        "bot@example.org",
        transport=httpx.MockTransport(site.handler),
        sleep=clock.sleep,
        clock=clock.clock,
    )


@pytest.fixture
def source():
    # The fixtures were recorded with the second term's start as 'since'.
    return replace(load_sources()["pirha-aluevaltuusto"], since=dt.date(2025, 6, 1))


def test_config_row():
    source = load_sources()["pirha-aluevaltuusto"]
    assert source.platform == "cloudnc"
    assert source.base_url == BASE
    assert source.since == dt.date(2022, 3, 1)


def test_parse_body_page(source):
    html = (FIX / "body_aluevaltuusto.html").read_text("utf-8")
    meetings = parse_body_page(html, BASE + source.body_path, source)
    assert [m.held_on for m in meetings] == [
        dt.date(2026, 11, 2),
        dt.date(2026, 9, 21),
        dt.date(2025, 11, 3),
        dt.date(2025, 6, 9),
        dt.date(2025, 4, 1),
        dt.date(2024, 12, 17),
    ]
    assert meetings[0].status == "minutes_unchecked"
    assert meetings[1].status == "minutes"
    # relative href resolved against the page
    assert meetings[2].source_url == BASE + "/fi-FI/Toimielimet/Aluevaltuusto/Kokous_3112025"


def test_fetch_documents_walks_items_and_attachments(source):
    site = FakeSite()
    with make_client(site) as client:
        adapter = CloudNCAdapter(client)
        meeting = next(
            m for m in adapter.list_meetings(source) if m.held_on == dt.date(2025, 11, 3)
        )
        docs = list(adapter.fetch_documents(meeting))

    kinds = [(d.ref.kind, d.ref.section_no) for d in docs]
    assert kinds[0] == ("meeting_page", None)
    assert ("minutes", None) in kinds
    # § 104 is plain text on the meeting page but found via the item pages
    assert sorted(s for k, s in kinds if k == "item") == ["104", "105", "98", "99"]
    atts = [d for d in docs if d.ref.kind == "attachment"]
    assert len(atts) == 2  # 71228 is linked from two items, fetched once
    by_id = {d.ref.source_url.rsplit("/", 1)[1]: d.ref.section_no for d in atts}
    assert by_id["71219"] == "104"
    # the earlier Aluehallitus item belongs to another meeting: not followed
    assert "/fi-FI/content/39001/14400" not in site.requests
    # the logo image is not a document
    assert not any("38405" in d.ref.source_url for d in docs)


def test_backfill_stores_and_is_idempotent(tmp_path, source):
    site = FakeSite()
    store = LocalRawStore(tmp_path)
    index = Index(tmp_path / "vahti.sqlite")
    with make_client(site) as client:
        stats = backfill_source("pirha-aluevaltuusto", source, CloudNCAdapter(client), store, index)
    # since=2025-06-01 drops 1.4.2025 and 17.12.2024
    assert stats["meetings"] == 4
    assert stats["failed"] == 0
    files = sorted(p.name for p in (tmp_path / "raw" / "pirha").iterdir())
    assert all(len(f.split(".")[0]) == 64 for f in files)
    n_files = len(files)

    rows = index.db.execute(
        "SELECT kind, count(*) FROM document GROUP BY kind ORDER BY kind"
    ).fetchall()
    assert dict(rows) == {"attachment": 2, "item": 4, "meeting_page": 4, "minutes": 4}
    assert (
        index.db.execute("SELECT count(*) FROM document WHERE extracted_at IS NULL").fetchone()[0]
        == 14
    )
    key = index.db.execute(
        "SELECT r2_key, sha256 FROM document WHERE kind='minutes' LIMIT 1"
    ).fetchone()
    assert key["r2_key"] == f"raw/pirha/{key['sha256']}.pdf"
    run = index.db.execute("SELECT * FROM run_log").fetchone()
    assert run["parsed"] == 4 and run["fetched"] == 14 and run["finished_at"]

    # Second run: approved meetings are skipped, the unchecked one is checked
    # again, and nothing new is written.
    site.requests.clear()
    with make_client(site) as client:
        stats = backfill_source("pirha-aluevaltuusto", source, CloudNCAdapter(client), store, index)
    assert stats["skipped"] == 3
    assert stats["meetings"] == 1
    assert stats["files_new"] == 0 and stats["documents_new"] == 0
    assert len(list((tmp_path / "raw" / "pirha").iterdir())) == n_files
    assert not any("Kokous_3112025" in r for r in site.requests)
    assert not any("/download/" in r for r in site.requests)  # PDF already held


def test_earlier_since_collects_only_the_older_meetings(tmp_path, source, caplog):
    """Moving ``since`` back fetches the meetings it brings into range, once,
    and the log says they are collected for the first time, not again."""
    site = FakeSite()
    for slug in ("Kokous_1242025", "Kokous_17122024"):
        page = f"<html><body><h1>Aluevaltuusto</h1><p>{slug}</p></body></html>"
        site.pages[f"/fi-FI/Toimielimet/Aluevaltuusto/{slug}"] = (page.encode(), "text/html")
    store = LocalRawStore(tmp_path)
    index = Index(tmp_path / "vahti.sqlite")
    with make_client(site) as client:
        backfill_source("pirha-aluevaltuusto", source, CloudNCAdapter(client), store, index)

    older = replace(source, since=dt.date(2024, 1, 1))
    caplog.set_level("INFO", logger="vahtija.backfill")
    with make_client(site) as client:
        stats = backfill_source("pirha-aluevaltuusto", older, CloudNCAdapter(client), store, index)
    assert stats["skipped"] == 3
    assert stats["meetings"] == 3  # 1.4.2025 and 17.12.2024, plus the unchecked one
    lines = [r.getMessage() for r in caplog.records]
    assert any("2025-04-01" in m and "first time" in m for m in lines)
    assert any("2024-12-17" in m and "first time" in m for m in lines)
    assert any("unchecked minutes again" in m for m in lines)

    caplog.clear()
    with make_client(site) as client:
        stats = backfill_source("pirha-aluevaltuusto", older, CloudNCAdapter(client), store, index)
    assert stats["skipped"] == 5 and stats["meetings"] == 1


def test_approved_minutes_replace_unchecked(tmp_path, source):
    site = FakeSite()
    store = LocalRawStore(tmp_path)
    index = Index(tmp_path / "vahti.sqlite")
    with make_client(site) as client:
        backfill_source("pirha-aluevaltuusto", source, CloudNCAdapter(client), store, index)

    # The site approves the 2.11.2026 minutes; same download URL, new file.
    body, ctype = site.pages["/fi-FI/Toimielimet/Aluevaltuusto"]
    site.pages["/fi-FI/Toimielimet/Aluevaltuusto"] = (
        body.replace("Pöytäkirja (tarkastamaton)".encode(), "Pöytäkirja".encode()),
        ctype,
    )
    dl = "/download/noname/{aaaaaaaa-0000-0000-0000-000000000000}/90000"
    site.pages[dl] = (pdf("approved"), "application/pdf")

    with make_client(site) as client:
        stats = backfill_source("pirha-aluevaltuusto", source, CloudNCAdapter(client), store, index)
    assert stats["documents_new"] == 1 and stats["files_new"] == 1
    shas = index.db.execute(
        "SELECT d.sha256 FROM document d JOIN meeting m ON m.id = d.meeting_id"
        " WHERE m.source_url LIKE '%Kokous_2112026' AND d.kind='minutes'"
    ).fetchall()
    assert len(shas) == 2  # both versions kept; files are never overwritten
    status = index.db.execute(
        "SELECT collected_status FROM meeting WHERE source_url LIKE '%Kokous_2112026'"
    ).fetchone()[0]
    assert status == "minutes"


def test_rate_limit_one_request_per_second(source):
    site = FakeSite()
    clock = FakeClock()
    with make_client(site, clock) as client:
        client.get(BASE + "/fi-FI/Toimielimet/Aluevaltuusto")
        client.get(BASE + "/fi-FI/Toimielimet/Aluevaltuusto/Kokous_3112025")
    # robots.txt, body page, meeting page: two waits of a full second
    assert clock.sleeps == [1.0, 1.0]


def test_pacer_spaces_hosts_and_shared_clouds():
    clock = FakeClock()
    pacer = Pacer(sleep=clock.sleep, clock=clock.clock, clouds={"cloudnc.fi": 4.0})
    # Two hosts on one shared cloud: each its own second, together 4 a second.
    for _ in range(2):
        pacer.wait("pirha.cloudnc.fi")
        pacer.wait("keuh.cloudnc.fi")
    assert clock.sleeps == [0.25, 0.75, 0.25]
    # A site of its own waits only for itself.
    clock.sleeps.clear()
    pacer.wait("dynastyjulkaisu.pohjoiskarjala.net")
    pacer.wait("example.org")
    assert clock.sleeps == []
    assert cloud_of("pshva.oncloudos.com") == "oncloudos.com"
    assert cloud_of("KEUH.cloudnc.fi") == "cloudnc.fi"
    assert cloud_of("evilcloudnc.fi") is None
    assert cloud_of("dynastyjulkaisu.kase.fi") is None


def test_pacer_is_shared_between_threads():
    clock = FakeClock()
    lock = threading.Lock()

    def sleep(s):
        with lock:
            clock.sleeps.append(s)

    pacer = Pacer(sleep=sleep, clock=lambda: 0.0, clouds={"oncloudos.com": 2.0})
    hosts = [f"org{i}.oncloudos.com" for i in range(6)]
    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(pacer.wait, hosts))
    # Six hosts of one cloud at 2 a second: slots at 0, 0.5, ... 2.5, none shared.
    assert sorted(clock.sleeps) == [0.5, 1.0, 1.5, 2.0, 2.5]


def test_user_agent_has_contact():
    with pytest.raises(ValueError):
        PoliteClient("")
    client = PoliteClient("bot@example.org")
    assert "bot@example.org" in client.user_agent
    client.close()


def test_robots_respected():
    site = FakeSite()
    with make_client(site) as client, pytest.raises(RobotsDisallowed):
        client.get(BASE + "/fi-FI/rss/Aluevaltuusto")
    assert "/fi-FI/rss/Aluevaltuusto" not in site.requests


def test_guess_ext():
    assert guess_ext(b"%PDF-1.4", "application/octet-stream", None) == "pdf"
    assert guess_ext(b"<html>", "text/html", None) == "html"
    assert guess_ext(b"PK..", "application/octet-stream", "liite.docx") == "docx"
    assert guess_ext(b"\x00", "", None) == "bin"


def test_failed_meeting_is_retried_next_run(tmp_path, source):
    site = FakeSite()
    del site.pages["/fi-FI/content/39451/14583"]
    store = LocalRawStore(tmp_path)
    index = Index(tmp_path / "vahti.sqlite")
    with make_client(site) as client:
        stats = backfill_source("pirha-aluevaltuusto", source, CloudNCAdapter(client), store, index)
    assert stats["failed"] == 1
    assert index.db.execute("SELECT error FROM run_log").fetchone()[0]
    site2 = FakeSite()
    with make_client(site2) as client:
        stats = backfill_source("pirha-aluevaltuusto", source, CloudNCAdapter(client), store, index)
    assert stats["failed"] == 0
    assert any("Kokous_3112025" in r for r in site2.requests)


ATT_71228 = "/download/noname/{5d4f5158-7a3f-4f04-85a2-228fa0bf82db}/71228"


def test_missing_attachment_is_skipped_and_retried(tmp_path, source, caplog):
    site = FakeSite()
    held = site.pages.pop(ATT_71228)
    store = LocalRawStore(tmp_path)
    index = Index(tmp_path / "vahti.sqlite")
    soon = dt.date(2025, 11, 20)  # 17 days after the 3.11.2025 meeting
    with make_client(site) as client:
        stats = backfill_source(
            "pirha-aluevaltuusto", source, CloudNCAdapter(client), store, index, today=soon
        )
    assert stats["failed"] == 0 and stats["missing"] == 1
    assert any(ATT_71228 in r.getMessage() for r in caplog.records if r.levelname == "WARNING")
    kinds = index.db.execute(
        "SELECT d.kind, count(*) FROM document d JOIN meeting m ON m.id = d.meeting_id"
        " WHERE m.source_url LIKE '%Kokous_3112025' GROUP BY d.kind ORDER BY d.kind"
    ).fetchall()
    assert dict(kinds) == {"attachment": 1, "item": 4, "meeting_page": 1, "minutes": 1}
    status = "SELECT collected_status FROM meeting WHERE source_url LIKE '%Kokous_3112025'"
    assert index.db.execute(status).fetchone()[0] is None
    gap = (
        "SELECT kind, source_url, http_status, first_seen, last_seen, gave_up_at FROM missing_file"
    )
    rows = index.db.execute(gap).fetchall()
    assert len(rows) == 1
    kind, url, code, first_seen, _, gave_up_at = rows[0]
    assert kind == "attachment" and url.endswith(ATT_71228) and code == 404
    assert gave_up_at is None

    # Still missing on the next run: the same row, seen again.
    with make_client(site) as client:
        backfill_source(
            "pirha-aluevaltuusto", source, CloudNCAdapter(client), store, index, today=soon
        )
    rows = index.db.execute(gap).fetchall()
    assert len(rows) == 1 and rows[0][3] == first_seen

    # The attachment appears: the next run fetches only it, not the files held.
    site.pages[ATT_71228] = held
    site.requests.clear()
    with make_client(site) as client:
        stats = backfill_source(
            "pirha-aluevaltuusto", source, CloudNCAdapter(client), store, index, today=soon
        )
    assert stats["missing"] == 0 and stats["documents_new"] == 1
    assert index.db.execute("SELECT count(*) FROM missing_file").fetchone()[0] == 0
    downloads = [r for r in site.requests if r.startswith("/download/")]
    assert ATT_71228 in downloads and "71217" not in " ".join(downloads)
    assert index.db.execute(status).fetchone()[0] == "minutes"


def test_missing_attachment_on_old_meeting_is_given_up(tmp_path, source):
    site = FakeSite()
    del site.pages[ATT_71228]
    store = LocalRawStore(tmp_path)
    index = Index(tmp_path / "vahti.sqlite")
    with make_client(site) as client:
        stats = backfill_source(
            "pirha-aluevaltuusto",
            source,
            CloudNCAdapter(client),
            store,
            index,
            today=dt.date(2026, 6, 1),
        )
    assert stats["failed"] == 0 and stats["missing"] == 1
    status = "SELECT collected_status FROM meeting WHERE source_url LIKE '%Kokous_3112025'"
    assert index.db.execute(status).fetchone()[0] == "minutes"
    gave_up = index.db.execute("SELECT gave_up_at FROM missing_file").fetchall()
    assert len(gave_up) == 1 and gave_up[0][0] is not None
    assert "pirha: 0, 1" in summary(tmp_path / "vahti.sqlite")
    report = missing_report(index.db)
    assert "pirha / Aluevaltuusto 2025-11-03: attachment" in report
    assert ", 404, given up " in report and ATT_71228 in report


def test_missing_document_is_an_http_status_error():
    site = FakeSite()
    with make_client(site) as client, pytest.raises(MissingDocument) as info:
        client.get(BASE + "/download/noname/{nope}/1")
    assert isinstance(info.value, httpx.HTTPStatusError)


def test_robots_wildcards_and_groups():
    text = (FIX / "robots.txt").read_text()
    ours = Robots(text, "VahtijaBot/0.1 (+mailto:bot@example.org)")
    assert not ours.can_fetch("/fi-FI/rss/Aluevaltuusto")
    assert not ours.can_fetch("/WebResource.axd")
    assert ours.can_fetch("/fi-FI/Toimielimet/Aluevaltuusto")
    assert ours.can_fetch("/download/noname/{x}/71217")
    semrush = Robots(text, "SemrushBot/7")
    assert not semrush.can_fetch("/fi-FI")
    r = Robots("User-agent: *\nDisallow: /a\nAllow: /a/ok$\n", "VahtijaBot")
    assert r.can_fetch("/a/ok") and not r.can_fetch("/a/ok/more")
    assert Robots("", "VahtijaBot").can_fetch("/anything")


def test_robots_rules_for_the_former_name_still_apply():
    old = Robots("User-agent: VahtiBot\nDisallow: /\n", "VahtijaBot/0.3 (+mailto:x@example.org)")
    assert not old.can_fetch("/fi-FI")
    new = Robots("User-agent: VahtijaBot\nDisallow: /p\n", "VahtijaBot/0.3")
    assert not new.can_fetch("/p") and new.can_fetch("/q")


def test_status_summary(tmp_path, source):
    assert "No index" in summary(tmp_path / "missing.sqlite")
    site = FakeSite()
    index = Index(tmp_path / "vahti.sqlite")
    with make_client(site) as client:
        backfill_source(
            "pirha-aluevaltuusto", source, CloudNCAdapter(client), LocalRawStore(tmp_path), index
        )
    index.close()
    text = summary(tmp_path / "vahti.sqlite")
    assert "pirha / Aluevaltuusto: 4 meetings" in text
    assert "attachment" in text and "pirha-aluevaltuusto: 4, 14, 0" in text


def test_item_links_ignore_fragments():
    from pipeline.adapters.cloudnc import parse_item_links

    page = "https://pirha.cloudnc.fi/fi-FI/content/42836/14780"
    html = (
        '<a href="/fi-FI/content/42836/14780#ContentStart">Hyppää sisältöön</a>'
        '<a href="/fi-FI/content/42836/14780#2b74b050">Aluehallitus, 16.2.2026</a>'
        '<a href="/fi-FI/content/42836/14780">§ 33 Vastaus valtuustoaloitteeseen</a>'
        '<a href="/fi-FI/content/42837/14780">§ 34 Toinen asia</a>'
    )
    refs = parse_item_links(html, page)
    assert [(r.source_url, r.section_no) for r in refs] == [
        (page, "33"),
        ("https://pirha.cloudnc.fi/fi-FI/content/42837/14780", "34"),
    ]


def test_item_links_skip_other_language_versions():
    # Itä-Uusimaa's item pages link their Swedish version, which 404s when
    # the item was never translated: it failed the whole meeting.
    from pipeline.adapters.cloudnc import parse_item_links

    page = (
        "https://itauusimaa.cloudnc.fi/fi-FI/Toimielimet/Aluehallitus/Kokous_8102026/"
        "Kokouksen_laillisuus_ja_paatosvaltaisuus(31536)"
    )
    html = (
        '<a href="../../../../sv-FI">Svenska</a>'
        '<a href="../../../../sv-FI/content/31535/13216">På svenska</a>'
        '<a href="/fi-FI/content/31538/13216">§ 2 Pöytäkirjan tarkastus</a>'
    )
    refs = parse_item_links(html, page)
    assert [r.source_url for r in refs] == [
        "https://itauusimaa.cloudnc.fi/fi-FI/content/31538/13216"
    ]


def test_robots_error_names_the_rule():
    site = FakeSite()
    with make_client(site) as client, pytest.raises(RobotsDisallowed) as err:
        client.get(BASE + "/fi-FI/rss/Aluevaltuusto")
    assert "robots.txt disallows" in str(err.value)
    assert err.value.rule == "Disallow: /fi-FI/rss/*"
    r = Robots("User-agent: *\nDisallow: /ktwebbin/\n", "VahtijaBot")
    assert r.blocking_rule("/ktwebbin/dbisa.dll/ktwebscr/pk_tek_tweb.htm") == "Disallow: /ktwebbin/"
    assert r.blocking_rule("/") is None


def test_undated_agenda_link_takes_date_from_url(source):
    html = (
        '<a href="/fi-FI/Toimielimet/Aluevaltuusto/Kokous_18112026">Esityslista</a>'
        '<a href="/fi-FI/Toimielimet/Aluevaltuusto/Kokous_1112026">Esityslista</a>'
    )
    # 18112026 reads only as 18.11.2026; 1112026 could be 1.11. or 11.1.,
    # and half a year from both, there is no telling which.
    meetings = parse_body_page(html, BASE + source.body_path, source, today=dt.date(2026, 6, 15))
    assert [m.held_on for m in meetings] == [dt.date(2026, 11, 18)]
    assert meetings[0].status == "agenda"
    assert meetings[0].title == "Kokous 18.11.2026 Esityslista"


def test_undated_agenda_link_picks_the_reading_near_today(source):
    """keuh.cloudnc.fi listed Kokous_1122026 as plain "Esityslista" on
    1.12.2026: a fresh agenda, so 1.12.2026, not 11.2.2026."""
    html = '<a href="/fi-FI/Toimielimet/Aluehallitus/Kokous_1122026">Esityslista</a>'
    meetings = parse_body_page(html, BASE + source.body_path, source, today=dt.date(2026, 12, 1))
    assert [m.held_on for m in meetings] == [dt.date(2026, 12, 1)]
    assert meetings[0].title == "Kokous 1.12.2026 Esityslista"


def test_one_failing_source_does_not_stop_the_rest(tmp_path, monkeypatch):
    from pipeline import backfill

    cfg = tmp_path / "sources.yaml"
    cfg.write_text(
        "sources:\n"
        + "".join(
            f"  - id: {sid}\n    org: {sid}\n    org_name_fi: X\n    org_kind: county\n"
            f"    platform: cloudnc\n    base_url: {BASE}\n    body_name_fi: Aluevaltuusto\n"
            "    body_kind: council\n"
            for sid in ("broken", "fine")
        ),
        "utf-8",
    )
    ran = []

    def fake_backfill(sid, *a, **k):
        ran.append(sid)
        if sid == "broken":
            raise LookupError("broken: both body lists refused")
        return {"meetings": 0, "skipped": 0, "documents_new": 0, "files_new": 0, "failed": 0}

    monkeypatch.setattr(backfill, "backfill_source", fake_backfill)
    code = backfill.main(
        ["--contact", "bot@example.org", "--data-dir", str(tmp_path), "--config", str(cfg)]
    )
    assert ran == ["broken", "fine"]
    assert code == 1


def test_robots_that_never_answers_counts_as_none():
    # tulospalvelu.vaalit.fi lets a request for its missing robots.txt time out.
    seen = []

    def handler(request):
        seen.append(request.url.path)
        if request.url.path == "/robots.txt":
            raise httpx.ReadTimeout("The read operation timed out", request=request)
        return httpx.Response(200, content=b"data")

    clock = FakeClock()
    sleeps = clock.sleeps
    with PoliteClient(
        "bot@example.org",
        transport=httpx.MockTransport(handler),
        sleep=clock.sleep,
        clock=clock.clock,
    ) as client:
        assert client.get("https://example.org/file.zip").content == b"data"
        assert client.get("https://example.org/other.zip").content == b"data"
    # One try for robots.txt, no retry backoff, and it is not asked again.
    assert seen == ["/robots.txt", "/file.zip", "/other.zip"]
    assert all(s <= 1.0 for s in sleeps)


def test_a_site_that_keeps_failing_is_left_for_the_next_run(tmp_path, source, caplog):
    """pohde.cloudnc.fi answered 503 for every meeting for an hour; after three
    meetings in a row fail, the rest wait for the next run, and each failure
    is one line, not a traceback."""
    from pipeline.backfill import SITE_DOWN_AFTER, source_summary

    site = FakeSite()
    down = site.handler

    def handler(request: httpx.Request) -> httpx.Response:
        if "/Kokous_" in request.url.path:
            site.requests.append(request.url.path)
            return httpx.Response(503, headers={"retry-after": "5"})
        return down(request)

    site.handler = handler
    caplog.set_level("INFO", logger="vahtija.backfill")
    clock = FakeClock()
    with make_client(site, clock) as client:
        stats = backfill_source(
            "pirha-aluevaltuusto",
            source,
            CloudNCAdapter(client),
            LocalRawStore(tmp_path),
            Index(tmp_path / "vahti.sqlite"),
        )
    assert stats["failed"] == SITE_DOWN_AFTER
    assert stats["stopped"] == stats["listed"] - SITE_DOWN_AFTER > 0
    errors = [r for r in caplog.records if r.levelname == "ERROR"]
    assert len(errors) == SITE_DOWN_AFTER + 1
    assert "503 Service Unavailable from pirha.cloudnc.fi" in errors[0].getMessage()
    assert all(getattr(r, "brief", False) for r in errors[:-1])
    assert "for the next run" in errors[-1].getMessage()
    assert 5.0 in clock.sleeps  # Retry-After is honoured
    line = source_summary("pirha-aluevaltuusto", stats, "1 s")
    assert "!! 3 failed" in line and "left for the next run" in line


def test_summary_line_reads_short():
    from pipeline.backfill import source_summary

    quiet = {"meetings": 0, "skipped": 19, "documents_new": 0, "files_new": 0, "failed": 0,
             "missing": 0, "listed": 19, "stopped": 0}  # fmt: skip
    assert source_summary("a", quiet, "5 s") == "= a: nothing new; 19 already complete; 5 s"
    busy = dict(quiet, meetings=1, skipped=75, documents_new=71, files_new=37)
    assert source_summary("b", busy, "25 s") == (
        "= b: 1 meeting collected, 71 new documents (37 files); 75 already complete; 25 s"
    )
