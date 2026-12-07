"""MPs' official portraits from eduskunta.fi, kept in the archive's R2 bucket.

Every member of parliament in the open data (``MemberOfParliament``, about
2,700 since 1907) is looked up on their eduskunta.fi page; the portrait
the page shows is downloaded once and kept at
``portraits/eduskunta/{personId}.jpg``, where ``personId`` is Eduskunta's
HenkiloNro: the same number as the votes' ``EdustajaHenkiloNumero`` and our
``person_external_id`` for MPs. The site never links to eduskunta.fi for
them: it serves its own copy (docs/archive.md, "Portraits").

``portraits/eduskunta/manifest.json`` says who has one: the people with
an entry have a photo, everyone else has none. Pages without a photo are
noted under ``checked`` and looked at again after ``RECHECK_DAYS``.

    vahti-archive portraits [personId ...] [--refresh]
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import logging
import re
import struct
from collections.abc import Iterable
from pathlib import Path
from urllib.parse import urljoin

from selectolax.lexbor import LexborHTMLParser as HTMLParser

from .http import MissingDocument, PoliteClient

log = logging.getLogger("vahti.portraits")

PREFIX = "portraits/eduskunta/"
MANIFEST_KEY = PREFIX + "manifest.json"
OPEN_DATA = "https://avoindata.eduskunta.fi/api/v1/tables/MemberOfParliament/rows"
PAGE = "https://www.eduskunta.fi/FI/kansanedustajat/Sivut/{id}.aspx"
# The credit shown beside the photo. To be checked against eduskunta.fi's
# terms of use for the photos (docs/archive.md, "Portraits").
CREDIT = "Kuva: Eduskunta"
RECHECK_DAYS = 90


def _now() -> str:
    return dt.datetime.now(dt.UTC).isoformat(timespec="seconds")


def member_ids(client: PoliteClient, per_page: int = 100) -> list[str]:
    """Every personId in the open data's MemberOfParliament table."""
    ids: list[str] = []
    page = 0
    while True:
        data = client.get(f"{OPEN_DATA}?perPage={per_page}&page={page}&columnName=personId").json()
        col = data["columnNames"].index("personId")
        ids += [str(row[col]).strip() for row in data["rowData"]]
        if not data.get("hasMore"):
            return ids
        page += 1


_IMAGE = re.compile(r"\.(jpe?g|png)(\?|$)", re.I)


def portrait_url(html: str, page_url: str, person_id: str) -> str | None:
    """The portrait on an MP's page: its Open Graph image, else the first
    picture whose file name carries the person's number, else the first
    picture under PublishingImages (where the MPs' photos are kept)."""
    tree = HTMLParser(html)
    for node in tree.css('meta[property="og:image"]'):
        src = (node.attributes.get("content") or "").strip()
        if src and _IMAGE.search(src) and "logo" not in src.lower():
            return urljoin(page_url, src)
    images = [(node.attributes.get("src") or "").strip() for node in tree.css("img")]
    images = [s for s in images if s and _IMAGE.search(s)]
    for src in images:
        if re.search(rf"(^|[^0-9]){re.escape(person_id)}([^0-9]|$)", src.rsplit("/", 1)[-1]):
            return urljoin(page_url, src)
    for src in images:
        if "publishingimages" in src.lower() and "logo" not in src.lower():
            return urljoin(page_url, src)
    return None


def image_size(content: bytes) -> tuple[int, int] | None:
    """Width and height of a JPEG or PNG, from its header."""
    if content[:8] == b"\x89PNG\r\n\x1a\n":
        return struct.unpack(">II", content[16:24])
    if content[:2] != b"\xff\xd8":
        return None
    i = 2
    while i + 9 < len(content):
        if content[i] != 0xFF:
            i += 1
            continue
        marker = content[i + 1]
        if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
            i += 2
            continue
        length = struct.unpack(">H", content[i + 2 : i + 4])[0]
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            height, width = struct.unpack(">HH", content[i + 5 : i + 9])
            return width, height
        i += 2 + length
    return None


def load_manifest(s3, bucket: str) -> dict:
    try:
        return json.loads(s3.get_object(Bucket=bucket, Key=MANIFEST_KEY)["Body"].read())
    except Exception as exc:
        code = getattr(exc, "response", {}).get("Error", {}).get("Code", "")
        if code not in ("NoSuchKey", "404", "NotFound"):
            raise
    return {"source": "eduskunta", "credit": CREDIT, "people": {}, "checked": {}}


def save_manifest(s3, bucket: str, manifest: dict) -> None:
    manifest["fetched_at"] = _now()
    body = json.dumps(manifest, ensure_ascii=False, indent=1, sort_keys=True).encode()
    s3.put_object(Bucket=bucket, Key=MANIFEST_KEY, Body=body, ContentType="application/json")


def _recently_checked(manifest: dict, person_id: str, today: dt.date) -> bool:
    when = manifest.get("checked", {}).get(person_id)
    if not when:
        return False
    return (today - dt.date.fromisoformat(when[:10])).days < RECHECK_DAYS


def collect(
    client: PoliteClient,
    s3,
    bucket: str,
    ids: Iterable[str] | None = None,
    *,
    refresh: bool = False,
    save_every: int = 50,
    today: dt.date | None = None,
) -> dict:
    """Fetch the portraits the manifest lacks. Returns counts."""
    today = today or dt.date.today()
    manifest = load_manifest(s3, bucket)
    manifest.setdefault("checked", {})
    people = manifest.setdefault("people", {})
    ids = list(ids) if ids is not None else member_ids(client)
    stats = {"new": 0, "held": 0, "none": 0, "failed": 0}
    for n, pid in enumerate(ids, 1):
        if not refresh and (pid in people or _recently_checked(manifest, pid, today)):
            stats["held" if pid in people else "none"] += 1
            continue
        page_url = PAGE.format(id=pid)
        try:
            html = client.get(page_url).text
            src = portrait_url(html, page_url, pid)
            if src is None:
                manifest["checked"][pid] = _now()
                stats["none"] += 1
                continue
            content = client.get(src).content
        except MissingDocument:
            manifest["checked"][pid] = _now()
            stats["none"] += 1
            continue
        except Exception as exc:  # noqa: BLE001 - one MP's page should not stop the rest
            log.warning("portrait %s: %r", pid, exc)
            stats["failed"] += 1
            continue
        size = image_size(content)
        if size is None:
            log.warning("portrait %s: %s is not a JPEG or PNG", pid, src)
            stats["failed"] += 1
            continue
        ext = "png" if content.startswith(b"\x89PNG") else "jpg"
        key = f"{PREFIX}{pid}.{ext}"
        s3.put_object(
            Bucket=bucket,
            Key=key,
            Body=content,
            ContentType="image/png" if ext == "png" else "image/jpeg",
        )
        people[pid] = {
            "key": key,
            "sha256": hashlib.sha256(content).hexdigest(),
            "width": size[0],
            "height": size[1],
            "bytes": len(content),
            "source_url": src,
            "fetched_at": _now(),
        }
        manifest["checked"].pop(pid, None)
        stats["new"] += 1
        if stats["new"] % save_every == 0:
            save_manifest(s3, bucket, manifest)
        log.info("portrait %s: %s (%dx%d), %d of %d", pid, src, *size, n, len(ids))
    save_manifest(s3, bucket, manifest)
    return stats


def pull(s3, bucket: str, dest: Path) -> dict:
    """Copy the bucket's ``portraits/`` folder to ``dest`` (for the site
    build: data/portraits/), fetching only files missing or changed here.
    The manifest is always fetched again. Returns counts."""
    stats = {"fetched": 0, "kept": 0}
    pages = s3.get_paginator("list_objects_v2")
    for page in pages.paginate(Bucket=bucket, Prefix="portraits/"):
        for obj in page.get("Contents", []):
            key = obj["Key"]
            path = dest / key.removeprefix("portraits/")
            if (
                not key.endswith("manifest.json")
                and path.exists()
                and path.stat().st_size == obj["Size"]
            ):
                stats["kept"] += 1
                continue
            body = s3.get_object(Bucket=bucket, Key=key)["Body"].read()
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(path.suffix + ".part")
            tmp.write_bytes(body)
            tmp.replace(path)
            stats["fetched"] += 1
    return stats
