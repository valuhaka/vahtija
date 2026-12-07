"""Explain what the pipeline holds for one agenda item, to debug a missed vote.

    vahtija-votes explain <page URL, content id, or agenda_item id>

CloudNC links an item both as ``.../Kokous_2332026/Otsikko(42836)`` and as
``/fi-FI/content/42836/<meeting>``; either form, or the bare number, finds the
documents. For each step it prints what was stored, so the output shows where
a vote was lost: not collected, dropped by text extraction (the raw HTML has
vote wording but the text does not), in an attachment that needs OCR, not
matched by the filter, or not yet sent to the backend.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from . import db as dbmod
from . import item_text, text_store
from .db import Connection, Row
from .filter_votes import vote_spans

_LOOSE = re.compile(r"(?i:äänest\w*|omröst\w*)|\bJAA\b|\bEI\b|\bTYHJÄ\b|\bPOISSA\b")


def _content_id(ref: str) -> str | None:
    for rx in (r"/content/(\d+)", r"\((\d+)\)\s*$", r"^(\d+)$"):
        if m := re.search(rx, ref.strip()):
            return m.group(1)
    return None


def _lines_matching(text: str, rx: re.Pattern, limit: int = 15) -> list[str]:
    out = [ln.strip()[:160] for ln in text.splitlines() if rx.search(ln)]
    more = f"  … and {len(out) - limit} more" if len(out) > limit else None
    return out[:limit] + ([more] if more else [])


def _text(db: Connection, doc_id: int) -> str:
    return text_store.text(db, doc_id)


def _doc_lines(db: Connection, data_dir: Path, doc: Row) -> list[str]:
    ex = db.execute("SELECT * FROM extraction WHERE document_id = ?", (doc["id"],)).fetchone()
    status = f"{ex['status']}, {ex['pages']} pages, {ex['chars']} chars" if ex else "not extracted"
    out = [
        f"  document {doc['id']} [{doc['kind']}] § {doc['section_no'] or '-'}"
        f" {(doc['title'] or '')[:70]}",
        f"    {doc['source_url']}",
        f"    raw file: {data_dir / doc['r2_key']}  fetched {doc['fetched_at']}",
        f"    text: {status}",
    ]
    if ex and ex["error"]:
        out.append(f"    extraction error: {ex['error'][:200]}")
    text = _text(db, doc["id"])
    terms = sorted({t for _, _, t in vote_spans(text)})
    out.append(f"    filter terms in text: {terms or 'none'}")
    loose = _lines_matching(text, _LOOSE)
    if loose:
        out.append("    lines in the text with äänest/JAA/EI:")
        out += [f"      | {ln}" for ln in loose]
    raw_path = data_dir / doc["r2_key"]
    if doc["r2_key"].endswith((".html", ".htm")) and raw_path.exists():
        raw = raw_path.read_text(errors="replace")
        n_raw = len(_LOOSE.findall(re.sub(r"<[^>]+>", " ", raw)))
        n_text = len(_LOOSE.findall(text))
        out.append(f"    äänest/JAA/EI occurrences: raw HTML {n_raw}, extracted text {n_text}")
        if n_raw > n_text:
            out.append("    !! the raw HTML has vote wording that text extraction dropped")
    return out


def explain(db: Connection, data_dir: Path, ref: str) -> str:
    out: list[str] = []
    content_id = _content_id(ref)
    docs: list[Row] = []
    if content_id:
        docs = db.execute(
            "SELECT * FROM document WHERE source_url LIKE ? OR source_url LIKE ? ORDER BY id",
            (f"%/content/{content_id}/%", f"%({content_id})%"),
        ).fetchall()
    items: list[Row] = []
    if docs:
        keys = {(d["meeting_id"], (d["section_no"] or "").lower()) for d in docs}
        ids = [d["id"] for d in docs]
        items = db.execute(
            f"SELECT * FROM agenda_item WHERE document_id IN ({','.join('?' * len(ids))})",
            ids,
        ).fetchall()
        for meeting_id, no in keys:
            if no and not any(i["meeting_id"] == meeting_id for i in items):
                items += db.execute(
                    "SELECT * FROM agenda_item WHERE meeting_id = ? AND lower(section_no) = ?",
                    (meeting_id, no),
                ).fetchall()
    elif content_id:
        items = db.execute("SELECT * FROM agenda_item WHERE id = ?", (content_id,)).fetchall()
    if not docs and not items:
        return (
            f"Nothing stored for {ref!r} (content id {content_id}). The page was not"
            " collected: run `just collect`, or check that its meeting is in"
            " `just status`."
        )

    out.append("Collected documents for this page:" if docs else "No document matches the URL.")
    for d in docs:
        out += _doc_lines(db, data_dir, d)

    for item in items:
        meeting = db.execute("SELECT * FROM meeting WHERE id = ?", (item["meeting_id"],)).fetchone()
        out.append("")
        out.append(
            f"agenda_item {item['id']}: meeting {meeting['held_on']} § {item['section_no']}"
            f" {(item['title'] or '')[:70]}"
        )
        out.append(
            f"  text from document {item['document_id']} ({item['source']}),"
            f" {len(item_text.of(item))} chars"
        )
        out.append(
            f"  vote_candidate = {item['vote_candidate']}, stored terms {item['vote_terms']},"
            f" attachments {item['vote_attachment_ids']}"
        )
        atts = db.execute(
            "SELECT * FROM document WHERE meeting_id = ? AND kind = 'attachment'"
            " AND lower(section_no) = lower(?) ORDER BY id",
            (item["meeting_id"], item["section_no"]),
        ).fetchall()
        texts = [item_text.of(item)] + [_text(db, a["id"]) for a in atts]
        now = sorted({t for text in texts for _, _, t in vote_spans(text)})
        out.append(f"  filter terms with the current filter (item + attachments): {now or 'none'}")
        stored = json.loads(item["vote_terms"] or "[]")
        if bool(now) != bool(item["vote_candidate"]) or set(now) != set(stored):
            out.append("  !! stored filter result is stale: run `just process filter`")
        loose = _lines_matching(item_text.of(item), _LOOSE)
        if loose:
            out.append("  lines in the item text with äänest/JAA/EI:")
            out += [f"    | {ln}" for ln in loose]
        out.append(f"  attachments of this §: {len(atts)}")
        for a in atts:
            out += ["  " + ln for ln in _doc_lines(db, data_dir, a)]
        tables = dbmod.tables(db)
        if "vote_extraction" in tables:
            ve = db.execute(
                "SELECT * FROM vote_extraction WHERE agenda_item_id = ?", (item["id"],)
            ).fetchone()
            if ve:
                out.append(
                    f"  vote_extraction: {ve['status']}, {ve['votes']} votes, prompt"
                    f" {ve['prompt_version']}, {ve['backend']}, {ve['extracted_at']}"
                )
                if ve["error"]:
                    out.append(f"    error: {ve['error'][:300]}")
            else:
                out.append("  vote_extraction: not run for this item")
    return "\n".join(out)
