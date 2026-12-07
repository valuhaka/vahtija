"""Shared types for platform adapters.

Every publication platform gets one adapter implementing
``list_meetings(org)`` and ``fetch_documents(meeting)`` (see docs/stack.md,
section 3). Adding a body on a known platform is a config row, not code.
"""

from __future__ import annotations

import datetime as dt
import logging
import re
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from typing import Protocol

from ..http import MissingDocument

log = logging.getLogger("vahtija.adapters")

_META_CHARSET = re.compile(rb"""<meta[^>]+charset\s*=\s*["']?([A-Za-z0-9_-]+)""", re.IGNORECASE)


def decode_html(content: bytes, declared: str | None = None) -> str:
    """Decode an HTML page whatever its charset.

    CloudNC serves UTF-8; older Dynasty sites may serve ISO-8859-1 or
    windows-1252. Order: BOM, the HTTP header's charset, a <meta> charset,
    strict UTF-8, then windows-1252 (which never fails on Finnish text).
    """
    if content.startswith(b"\xef\xbb\xbf"):
        return content[3:].decode("utf-8", errors="replace")
    candidates = [declared] if declared else []
    m = _META_CHARSET.search(content[:4096])
    if m:
        candidates.append(m.group(1).decode("ascii"))
    for enc in candidates:
        try:
            return content.decode(enc)
        except (LookupError, UnicodeDecodeError):
            continue
    try:
        return content.decode("utf-8")
    except UnicodeDecodeError:
        return content.decode("cp1252", errors="replace")


def _norm_name(text: str) -> str:
    return " ".join(text.lower().split())


def find_body(bodies: list[tuple[str, str]], names: list[str]) -> str | None:
    """URL of the body whose name matches one of ``names``, trying in turn an
    exact match, a prefix ("Aluevaltuusto 2025-2029") and a last word
    ("Keski-Pohjanmaan aluevaltuusto"). Case and spacing are ignored."""
    wanted = [_norm_name(n) for n in names if n]
    tests = (
        lambda name, want: name == want,
        lambda name, want: name.startswith(want + " "),
        lambda name, want: name.endswith(" " + want),
    )
    for test in tests:
        for want in wanted:
            for name, url in bodies:
                if test(_norm_name(name), want):
                    return url
    return None


@dataclass(frozen=True)
class Source:
    """One body to collect, as configured in config/sources.yaml."""

    org: str  # short slug, used in raw store paths, e.g. "pirha"
    org_name_fi: str
    org_kind: str  # 'municipality' | 'county' | 'parliament'
    # 'cloudnc' | 'dynasty' (document adapters) | 'eduskunta' (structured import)
    platform: str
    base_url: str  # e.g. "https://pirha.cloudnc.fi"
    body_name_fi: str
    body_kind: str  # 'council' | 'board' | 'committee' | 'plenary'
    body_path: str = ""  # platform-specific locator for the body
    since: dt.date | None = None  # earliest meeting to collect
    org_name_sv: str | None = None
    body_name_sv: str | None = None
    # False for a body whose platform has no adapter yet; `note` says why.
    # Disabled sources are listed but never collected.
    enabled: bool = True
    note: str = ""
    # Collected by default even when its org_kind is not in VAHTI_KINDS: the
    # few municipalities collected on the free database plan.
    pilot: bool = False


@dataclass(frozen=True)
class Meeting:
    source: Source
    held_on: dt.date
    source_url: str
    # 'minutes' | 'minutes_unchecked' | 'agenda'
    status: str
    title: str = ""


@dataclass(frozen=True)
class DocumentRef:
    """A document found on the platform, not yet downloaded."""

    # 'minutes' | 'agenda' | 'item' | 'attachment' | 'meeting_page'
    kind: str
    source_url: str
    title: str = ""
    section_no: str | None = None  # '§ 104' -> '104' for items


@dataclass
class FetchedDocument:
    ref: DocumentRef
    content: bytes
    content_type: str
    filename: str | None = None
    extra: dict = field(default_factory=dict)


class Adapter(Protocol):
    def list_meetings(self, source: Source) -> Iterator[Meeting]: ...

    def fetch_documents(
        self,
        meeting: Meeting,
        skip: Callable[[str], bool] = ...,
        on_missing: Callable[[DocumentRef, int], None] | None = None,
    ) -> Iterator[FetchedDocument]: ...


def fetch_file(
    get: Callable[[DocumentRef], FetchedDocument],
    ref: DocumentRef,
    on_missing: Callable[[DocumentRef, int], None] | None = None,
) -> FetchedDocument | None:
    """``get(ref)``, or None when the server says the file does not exist.

    Used for a meeting's downloadable files (whole-meeting PDFs and
    attachments), not for the HTML pages the walk depends on. A recent
    meeting's attachment can 404 because it was withdrawn or is not published
    yet; the rest of the meeting is still worth keeping. ``on_missing`` is
    told the ref and the HTTP status, so the caller can record the gap and
    fetch the meeting again on a later run.
    """
    try:
        return get(ref)
    except MissingDocument as exc:
        log.warning(
            "Skipped missing %s (%s): %s", ref.kind, exc.response.status_code, ref.source_url
        )
        if on_missing is not None:
            on_missing(ref, exc.response.status_code)
        return None
