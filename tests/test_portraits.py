import datetime as dt
import json
import struct

import httpx
from test_archive import FakeS3

from pipeline import portraits
from pipeline.http import PoliteClient


def jpeg(width: int, height: int) -> bytes:
    sof = b"\xff\xc0" + struct.pack(">HBHH", 11, 8, height, width) + b"\x03\x01\x22\x00"
    app0 = b"\xff\xe0" + struct.pack(">H", 16) + b"JFIF\x00" + b"\x00" * 9
    return b"\xff\xd8" + app0 + sof + b"\xff\xd9"


def test_image_size():
    assert portraits.image_size(jpeg(300, 400)) == (300, 400)
    png = b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + struct.pack(">II", 120, 160) + b"\x08"
    assert portraits.image_size(png) == (120, 160)
    assert portraits.image_size(b"<html>") is None


def test_portrait_url_prefers_og_image_then_the_persons_number():
    page = "https://www.eduskunta.fi/FI/kansanedustajat/Sivut/1432.aspx"
    og = (
        '<meta property="og:image" content="/FI/kansanedustajat/PublishingImages/A-B-web-1432.jpg">'
    )
    assert portraits.portrait_url(og, page, "1432").endswith("/PublishingImages/A-B-web-1432.jpg")
    imgs = (
        '<img src="/_layouts/logo.png"><img src="/x/Other-web-14320.jpg">'
        '<img src="/FI/kansanedustajat/PublishingImages/Nimi-web-1432.jpg?w=300">'
    )
    assert portraits.portrait_url(imgs, page, "1432").startswith(
        "https://www.eduskunta.fi/FI/kansanedustajat/PublishingImages/Nimi-web-1432.jpg"
    )
    assert portraits.portrait_url('<img src="/_layouts/logo.png">', page, "1432") is None


def make_client(routes: dict[str, tuple[int, bytes, str]], seen: list[str]) -> PoliteClient:
    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        seen.append(url)
        if url.endswith("/robots.txt"):
            return httpx.Response(200, text="User-agent: *\nDisallow:\n")
        status, body, ctype = routes.get(url, (404, b"", "text/plain"))
        return httpx.Response(status, content=body, headers={"content-type": ctype})

    return PoliteClient(
        "bot@example.org", transport=httpx.MockTransport(handler), sleep=lambda s: None
    )


def test_collect_stores_photos_and_the_manifest():
    page = portraits.PAGE.format
    photo = "https://www.eduskunta.fi/FI/kansanedustajat/PublishingImages/A-web-1.jpg"
    routes = {
        page(id="1"): (200, f'<img src="{photo}">'.encode(), "text/html"),
        photo: (200, jpeg(300, 400), "image/jpeg"),
        page(id="2"): (200, b"<html><p>no photo</p></html>", "text/html"),
    }
    s3, seen = FakeS3(), []
    with make_client(routes, seen) as client:
        stats = portraits.collect(client, s3, "bucket", ["1", "2", "3"])
    assert stats == {"new": 1, "held": 0, "none": 2, "failed": 0}
    assert s3.objects["portraits/eduskunta/1.jpg"] == jpeg(300, 400)
    manifest = json.loads(s3.objects[portraits.MANIFEST_KEY])
    assert manifest["credit"] == portraits.CREDIT
    entry = manifest["people"]["1"]
    assert (entry["width"], entry["height"], entry["source_url"]) == (300, 400, photo)
    assert set(manifest["checked"]) == {"2", "3"}

    # The next run fetches nothing: held, or checked recently.
    seen.clear()
    with make_client(routes, seen) as client:
        again = portraits.collect(client, s3, "bucket", ["1", "2", "3"])
    assert again == {"new": 0, "held": 1, "none": 2, "failed": 0}
    assert seen == []

    # After RECHECK_DAYS a page without a photo is looked at again.
    later = dt.date.today() + dt.timedelta(days=portraits.RECHECK_DAYS + 1)
    with make_client(routes, seen) as client:
        portraits.collect(client, s3, "bucket", ["2"], today=later)
    assert seen and seen[-1] == page(id="2")


def test_member_ids_pages_through_the_open_data():
    def rows(page, more):
        return {"columnNames": ["personId", "lastname"], "hasMore": more,
                "rowData": [[f"{page}{i}", "x"] for i in range(2)]}  # fmt: skip

    base = portraits.OPEN_DATA + "?perPage=2&columnName=personId"
    routes = {
        f"{portraits.OPEN_DATA}?perPage=2&page=0&columnName=personId": (
            200, json.dumps(rows(0, True)).encode(), "application/json"),
        f"{portraits.OPEN_DATA}?perPage=2&page=1&columnName=personId": (
            200, json.dumps(rows(1, False)).encode(), "application/json"),
    }  # fmt: skip
    assert base
    with make_client(routes, []) as client:
        assert portraits.member_ids(client, per_page=2) == ["00", "01", "10", "11"]


def test_pull_copies_portraits_and_skips_unchanged(tmp_path):
    s3 = FakeS3()
    s3.objects["portraits/eduskunta/1.jpg"] = jpeg(300, 400)
    s3.objects["portraits/eduskunta/manifest.json"] = b"{}"
    s3.objects["raw/pirha/x.pdf"] = b"not a portrait"
    assert portraits.pull(s3, "bucket", tmp_path) == {"fetched": 2, "kept": 0}
    assert (tmp_path / "eduskunta" / "1.jpg").read_bytes() == jpeg(300, 400)
    assert not (tmp_path / "pirha").exists()
    assert portraits.pull(s3, "bucket", tmp_path) == {"fetched": 1, "kept": 1}
