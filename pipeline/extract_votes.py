"""Build step 3: structured vote records from vote-candidate agenda items.

For each item the step 2 filter flagged (``agenda_item.vote_candidate = 1``)
the item text and the text of its matching attachments are put into a
prompt, sent to a backend (``pipeline/llm_backends.py``), and the reply is
checked against the output contract and the validation rules
(``pipeline/vote_schema.py``).

CloudNC item pages of a council start with the earlier handling of the
matter ("Aikaisempi käsittely": usually the board, with its own votes)
before this body's own handling. ``current_handling`` drops that part, so a
board vote is never recorded as a council vote.

Long items are cut down before sending. A document up to ``WHOLE_CHARS`` goes
in whole; a longer one is reduced to its opening lines plus a window around
each place the step 2 filter found vote wording (``filter_votes.vote_spans``),
with ``[…]`` where text was left out. Budgets and rules of procedure run to
hundreds of pages, but the vote is recorded in a few paragraphs. If the result
is still over ``max_chars`` it is split into several prompts, and the votes
from all of them are combined (the same ``source_quote`` twice counts once).

Each prompt also lists the body's members on the meeting day with their
person ids (``people.reference_roster``: councillors from the county
election results and anyone seen voting in the body before), and the model
names the person behind each ballot (``person``). A picked person is stored
on the roster member (match ``roster``); an id that was not on the list is
dropped and the vote flagged ``unknown_person``. Ballots left without a
person are linked by name afterwards (``people.update``), as before.

Results go to the same SQLite file:

``vote_extraction``
    One row per agenda item: status, the hash of the input, backend, model,
    prompt version and cache key. This is the provenance record and the queue.
``vote`` / ``ballot``
    The shared vote tables (``raw_store.SCHEMA``, written through
    ``votes.save_vote``) that structured sources such as Eduskunta also fill.
    Each vote found gets ``extracted_by`` = the backend name, its own
    ``status`` (``valid`` or ``needs_review``) and the list of failed checks
    in ``problems``; each named ballot one ``ballot`` row.
``llm_cache``
    Every reply that parsed, keyed by backend, model, prompt version, schema
    and the full prompt. A repeat run with the same input never calls the
    backend again, so nothing is billed twice.

Databases written before the shared tables existed have ``extracted_vote``
and ``extracted_ballot``; ``ensure_schema`` copies those into ``vote`` and
``ballot`` and drops them.

An item is skipped when its last extraction used the same input and prompt
version, unless its status is listed in ``redo`` or ``force`` is set. Even
then, the cache answers if backend and model are unchanged.

Changing the prompt or the way input is cut changes ``PROMPT_VERSION`` or the
input hash, so every item is queued again on the next run.

Item statuses: ``ok`` (every vote passed, so each is ``valid``),
``needs_review`` (at least one vote failed a check), ``no_votes`` (the model
found none), ``invalid_output`` (a reply was not valid JSON for the contract),
``error`` (the backend failed). Earlier versions also wrote ``too_long``.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import logging
import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from pathlib import Path

from . import db as dbmod
from . import item_text, people, rosters, text_store
from .db import Connection, Row
from .filter_votes import vote_spans
from .llm_backends import Backend, BackendError, LLMReply, LLMRequest, ballot_lists
from .raw_store import SCHEMA as RAW_SCHEMA
from .raw_store import migrate
from .vote_schema import OutputError, check_vote, parse_output, schema_sha
from .votes import Ballot, Vote, clean_ballot_name, is_name, save_vote

log = logging.getLogger(__name__)

# v2: long documents are cut to the parts around vote wording, and split.
# v3: earlier handling by other bodies is left out; body and date in prompt.
# v4: the body's members with their ids; each ballot names its person.
PROMPT_VERSION = "votes-v4"
DEFAULT_MAX_CHARS = 40_000  # per prompt; longer input is split into several
WHOLE_CHARS = 8_000  # a document up to this length is sent whole
HEAD_CHARS = 1_500  # opening lines kept from a longer one (heading, title)
BEFORE_CHARS = 2_500  # context kept before each vote match
AFTER_CHARS = 3_000  # and after it
GAP = "[…]"

SCHEMA = """
CREATE TABLE IF NOT EXISTS llm_cache (
  key TEXT PRIMARY KEY,
  backend TEXT NOT NULL,          -- cache id, e.g. 'codex:default', 'rules:v1'
  prompt_version TEXT NOT NULL,
  prompt_sha256 TEXT NOT NULL,
  response TEXT NOT NULL,
  duration_s REAL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS vote_extraction (
  agenda_item_id INTEGER PRIMARY KEY REFERENCES agenda_item(id),
  -- 'ok' | 'needs_review' | 'no_votes' | 'invalid_output' | 'error'
  status TEXT NOT NULL,
  votes INTEGER NOT NULL DEFAULT 0,
  input_sha256 TEXT NOT NULL,
  input_document_ids TEXT NOT NULL,   -- JSON list: the item's document, then attachments
  input_chars INTEGER NOT NULL,       -- after cutting, summed over prompts
  backend TEXT NOT NULL,
  model TEXT,
  prompt_version TEXT NOT NULL,
  cache_key TEXT,                     -- one key, or a JSON list when split
  from_cache INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  extracted_at TEXT NOT NULL
);
"""

PROMPT = """\
You read the minutes of a Finnish public body (a municipal or wellbeing-county
council or board). The text below is one agenda item (§), followed by the text
of any attachments that look like vote lists. It is in Finnish or Swedish.
Long documents have been cut to the parts around vote wording; […] marks
where text was left out.{part}

Find every vote (äänestys / omröstning) recorded in it and return them as JSON
matching the given schema. Do not run commands or read files; everything you
need is below.

Rules:
- Only votes taken by this body at this meeting. One entry in "votes" per vote
  actually held. A proposal that is only mentioned, or a decision made without
  a vote (yksimielisesti, ilman äänestystä, enhälligt), is not a vote. If there
  is none, return {{"votes": []}}.
- "question": what was voted on, briefly, in the language of the text.
- "yes_means" / "no_means": the proposal a JAA (ja) or EI (nej) vote supported,
  as the text states it (e.g. "pohjaehdotus", "Virtasen muutosehdotus"), or null.
- "stated_counts": the totals as written. JAA = yes, EI = no, TYHJÄ/tyhjiä =
  blank, POISSA/poissa = absent. Use null for any total the text does not give.
  Do not compute totals from the ballots.
- "ballots": every named vote if the text lists them, with the name as written.
  Lists look like "Virtanen Matti JAA", or a heading "Kyllä 26 kpl" (yes),
  "Ei 52 kpl" (no), "Tyhjä 1 kpl" (blank) or "Poissa 2 kpl" (absent) followed by
  the names separated by commas; under "Äänestystulokset" the votes come in
  the same order as the results above. Otherwise an empty list.
- "source_quote": one sentence or line copied exactly, character for character,
  from the text, that states the result of this vote. Never include […].
- "person" in each ballot: {person_rule}

Body and meeting: {body}, {held_on}
Agenda item: {title}
{members}
<<<TEXT
{text}
TEXT>>>
"""


def ensure_schema(db: Connection) -> None:
    """Step 3 tables, on top of ``raw_store.SCHEMA`` (which has ``vote``).
    On Postgres they come with the migrations, so there is nothing to do."""
    if db.dialect != "sqlite":
        return
    db.executescript(RAW_SCHEMA)
    migrate(db)
    db.executescript(SCHEMA)
    db.execute("PRAGMA foreign_keys = ON")
    _move_legacy_votes(db)


def _move_legacy_votes(db: Connection) -> None:
    """Copy ``extracted_vote``/``extracted_ballot`` (written by the first
    version of this step) into ``vote``/``ballot``, then drop them."""
    tables = dbmod.tables(db)
    if "extracted_vote" not in tables:
        return
    old = db.execute(
        "SELECT id, agenda_item_id, seq, question, yes_means, no_means, stated_yes, stated_no,"
        " stated_blank, stated_absent, source_quote, status, problems, backend, extracted_at"
        " FROM extracted_vote ORDER BY agenda_item_id, seq"
    ).fetchall()
    moved = 0
    for r in old:
        held = db.execute(
            "SELECT 1 FROM vote WHERE agenda_item_id = ? AND seq = ?", (r[1], r[2])
        ).fetchone()
        if held:
            continue
        ballots = []
        if "extracted_ballot" in tables:
            ballots = [
                Ballot(name=name, choice=choice)
                for name, choice in db.execute(
                    "SELECT name, choice FROM extracted_ballot WHERE vote_id = ? ORDER BY ordinal",
                    (r[0],),
                )
            ]
        v = Vote(
            seq=r[2],
            question=r[3],
            yes_means=r[4],
            no_means=r[5],
            stated_yes=r[6],
            stated_no=r[7],
            stated_blank=r[8],
            stated_absent=r[9],
            source_quote=r[10],
            ballots=ballots,
        )
        save_vote(db, r[1], v, extracted_by=r[13], status=r[11], problems=json.loads(r[12]))
        moved += 1
    db.execute("DROP TABLE IF EXISTS extracted_ballot")
    db.execute("DROP TABLE extracted_vote")
    db.commit()
    log.info("moved %d of %d votes from extracted_vote into vote", moved, len(old))


def _now() -> str:
    return dt.datetime.now(dt.UTC).isoformat(timespec="seconds")


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


@dataclass
class ItemInput:
    item_id: int
    title: str
    held_on: str
    section_no: str
    chunks: list[str]
    document_ids: list[int]
    prompts: list[str]
    # uuid -> person.id of the members list sent with the prompts.
    members: dict[str, int] = field(default_factory=dict)

    @property
    def text(self) -> str:
        return "\n\n".join(self.chunks)

    @property
    def sha(self) -> str:
        return _sha(self.text)


def _line_start(text: str, pos: int) -> int:
    return 0 if pos <= 0 else text.rfind("\n", 0, pos) + 1


def _line_end(text: str, pos: int) -> int:
    if pos >= len(text):
        return len(text)
    end = text.find("\n", pos)
    return len(text) if end == -1 else end


_EARLIER = re.compile(r"^[ \t]*Aikaisempi käsittely[ \t]*$|^[ \t]*Tidigare behandling[ \t]*$", re.M)
# "Aluehallitus, 16.2.2026": the heading of one earlier handling.
_EARLIER_BODY = re.compile(
    r"^[ \t]*[A-ZÅÄÖ][^\n,]{2,80},[ \t]*\d{1,2}\.\d{1,2}\.\d{4}[ \t]*$", re.M
)
_DECISION = re.compile(r"^[ \t]*(?:Päätös|Beslut)[ \t]*$", re.M)
_GROUNDS = re.compile(r"^[ \t]*(?:Perustelut|Motivering)[ \t]*$", re.M)


def current_handling(text: str) -> str:
    """The item text without its earlier handling by other bodies.

    The earlier handling runs from "Aikaisempi käsittely" through one block
    per earlier meeting ("Aluehallitus, 16.2.2026" ... "Päätös" ...). This
    body's own part starts at the first "Perustelut" after the last of those
    decisions. When that structure is not found the text is returned whole.
    """
    start = _EARLIER.search(text)
    if not start:
        return text
    heads = list(_EARLIER_BODY.finditer(text, start.end()))
    if not heads:
        return text
    decision = _DECISION.search(text, heads[-1].end())
    grounds = _GROUNDS.search(text, decision.end()) if decision else None
    if not grounds:
        return text
    return (text[: start.start()].rstrip() + "\n" + text[grounds.start() :]).strip()


def excerpt(text: str) -> list[str]:
    """Pieces of ``text`` worth sending, in order; whole when it is short.

    Each piece starts and ends on a line boundary. Without any vote wording,
    the opening and closing lines are kept: the decision closes the §.
    """
    text = text.strip()
    if len(text) <= WHOLE_CHARS:
        return [text]
    windows = [(0, _line_end(text, HEAD_CHARS))]
    spans = vote_spans(text)
    if spans:
        windows += [
            (_line_start(text, s - BEFORE_CHARS), _line_end(text, e + AFTER_CHARS))
            for s, e, _ in spans
        ]
    else:
        windows.append((_line_start(text, len(text) - WHOLE_CHARS // 2), len(text)))
    merged: list[list[int]] = []
    for s, e in sorted(windows):
        if merged and s <= merged[-1][1] + 1:
            merged[-1][1] = max(merged[-1][1], e)
        else:
            merged.append([s, e])
    return [text[s:e].strip() for s, e in merged]


def _pack(segments: list[tuple[str, list[str]]], max_chars: int) -> list[str]:
    """Join (header, pieces) segments into chunks of at most ``max_chars``."""
    chunks: list[str] = []
    current = ""

    def add(block: str) -> None:
        nonlocal current
        if current and len(current) + len(block) + 2 > max_chars:
            chunks.append(current)
            current = ""
        while len(block) > max_chars:  # one piece over the limit: cut on lines
            cut = block.rfind("\n", 0, max_chars)
            cut = cut if cut > 0 else max_chars
            chunks.append(block[:cut].strip())
            block = block[cut:].strip()
        current = f"{current}\n\n{block}" if current else block

    for header, pieces in segments:
        for i, piece in enumerate(pieces):
            block = piece
            if i > 0:
                block = f"{GAP}\n{block}"
            if header and (i == 0 or not current):
                block = f"{header}\n{block}"
            add(block)
    if current:
        chunks.append(current)
    return chunks


def segments(item_text: str, attachments: Iterable[tuple[str, str]]) -> list[tuple[str, list[str]]]:
    """The pieces of an item and its attachments worth sending, as (header,
    pieces) segments for ``_pack``. ``attachments`` is (title, text) pairs."""
    out: list[tuple[str, list[str]]] = [("", excerpt(current_handling(item_text)))]
    for name, text in attachments:
        out.append((f"--- Liite / Bilaga: {name} ---", excerpt(text)))
    return out


PERSON_RULE = """the id of the voter in the members list below (the first
  column, copied exactly). Minutes write names in either order, often the
  family name alone or with one given name; a deputy (varajäsen,
  varavaltuutettu) is listed under their own name. Use null when no member
  fits the name, or when more than one could (two members with that family
  name and nothing in the text to tell them apart). Never guess."""
NO_MEMBERS_RULE = "always null (no members list is available for this body)."
MEMBERS = """
Members of this body on that date, one per line as id | name | party | role
(role: member, deputy, chair or vice_chair). Party is for telling people with
the same name apart; the minutes may not print it.
<<<MEMBERS
{lines}
MEMBERS>>>
"""


def members_block(roster: Iterable[people.RosterEntry]) -> str:
    lines = [r.line() for r in roster]
    return MEMBERS.format(lines="\n".join(lines)) if lines else ""


def make_prompts(
    segs: list[tuple[str, list[str]]],
    *,
    title: str,
    body: str,
    held_on: str,
    max_chars: int = DEFAULT_MAX_CHARS,
    roster: Iterable[people.RosterEntry] = (),
) -> tuple[list[str], list[str]]:
    """(chunks, prompts): the text cut to ``max_chars`` and one prompt per chunk.
    ``roster`` is the body's members on the day (``people.reference_roster``)."""
    chunks = _pack(segs, max_chars)
    n = len(chunks)
    members = members_block(roster)
    prompts = [
        PROMPT.format(
            title=title,
            body=body,
            held_on=held_on,
            members=members,
            person_rule=PERSON_RULE if members else NO_MEMBERS_RULE,
            text=chunk,
            part=(
                f"\nThe item is split into {n} parts; this is part {i}. Report only the"
                " votes recorded in this part."
                if n > 1
                else ""
            ),
        )
        for i, chunk in enumerate(chunks, 1)
    ]
    return chunks, prompts


def item_title(section_no: str, title: str | None) -> str:
    if title and title.lstrip().startswith("§"):
        return title.strip()
    return f"§ {section_no} {title or ''}".strip()


def attachment_texts(db: Connection, item: Row) -> list[tuple[int, str, str]]:
    """(document id, title, text) of the item's vote-list attachments that have text."""
    out = []
    for att_id in json.loads(item["vote_attachment_ids"] or "[]"):
        doc = db.execute("SELECT title FROM document WHERE id = ?", (att_id,)).fetchone()
        pages = text_store.pages(db, att_id)
        if not pages:
            continue
        name = (doc["title"] if doc else None) or f"liite {att_id}"
        out.append((att_id, name, "\n".join(pages)))
    return out


def build_input(db: Connection, item: Row, max_chars: int = DEFAULT_MAX_CHARS) -> ItemInput:
    atts = attachment_texts(db, item)
    title = item_title(item["section_no"], item["title"])
    roster = people.reference_roster(db, item["body_id"], item["held_on"])
    chunks, prompts = make_prompts(
        segments(item_text.of(item), [(name, text) for _, name, text in atts]),
        title=title,
        body=item["body_name"],
        held_on=item["held_on"],
        max_chars=max_chars,
        roster=roster,
    )
    return ItemInput(
        item_id=item["id"],
        title=title,
        held_on=item["held_on"],
        section_no=item["section_no"],
        chunks=chunks,
        document_ids=[item["document_id"], *(i for i, _, _ in atts)],
        prompts=prompts,
        members={r.uuid: r.person_id for r in roster},
    )


def combine(
    found: Iterable[tuple[dict, str]], text: str, members: Iterable[str] = ()
) -> list[tuple[dict, list[str], str]]:
    """Votes from all parts of an item, each once (by ``source_quote``), with the
    problems ``check_vote`` finds against ``text``: (vote, problems, cache key).
    A ballot's ``person`` that is not one of ``members`` (the ids sent) is
    dropped and flagged as ``unknown_person``."""
    allowed = set(members)
    seen: set[str] = set()
    out = []
    lists = ballot_lists(text)
    for v, key in found:
        quote = " ".join(v["source_quote"].split())
        if quote and quote in seen:
            continue
        seen.add(quote)
        # A "-" or other placeholder is not a voter (a model copies one
        # from an empty CloudNC group); left in, it became a person "-".
        v["ballots"] = [b for b in v["ballots"] if is_name(b["name"])]
        # Names without a printed role ("puheenjohtaja Laiho"), before the
        # duplicate-name check sees them.
        complete_ballots(v, lists)
        unknown = []
        for b in v["ballots"]:
            b["name"] = clean_ballot_name(b["name"])
            if b.get("person") is not None and b["person"] not in allowed:
                unknown.append(f"unknown_person: {b['name']}")
                b["person"] = None
        out.append((v, unknown + check_vote(v, text), key))
    return out


_TALLIED = ("yes", "no", "blank")


def _tally(ballots: list[dict]) -> dict[str, int]:
    out = dict.fromkeys(_TALLIED, 0)
    for b in ballots:
        if b["choice"] in out:
            out[b["choice"]] += 1
    return out


def _fits(counts: dict, ballots: list[dict]) -> bool:
    tally = _tally(ballots)
    return all(counts.get(c) is None or counts[c] == tally[c] for c in _TALLIED)


def complete_ballots(vote: dict, lists: list[dict]) -> bool:
    """Replace a vote's ballots with a list read by rules from the same text
    when the model's ballots do not add up to its stated counts and the list
    does. Models list hundreds of names reliably but sometimes leave out a
    whole group (every EI voter) or put a name under two choices; the lists
    ("Jaa 35 kpl" / "Ei 34 kpl" with names) are regular enough to read
    without one. A list is used once (it is taken out of ``lists``), the
    first that fits, and the model's ``person`` ids carry over by name.
    Returns whether the ballots were replaced."""
    counts = vote["stated_counts"]
    if counts.get("yes") is None or counts.get("no") is None:
        return False
    ballots = vote["ballots"]
    names = [people.name_key(b["name"]) for b in ballots]
    if _fits(counts, ballots) and len(set(names)) == len(names):
        return False
    for found in lists:
        if not all(found["counts"].get(c) == counts[c] for c in ("yes", "no")):
            continue
        keys = [people.name_key(b["name"]) for b in found["ballots"]]
        if not _fits(counts, found["ballots"]) or len(set(keys)) != len(keys):
            continue
        person = {people.name_key(b["name"]): b.get("person") for b in ballots}
        vote["ballots"] = [
            {"name": b["name"], "choice": b["choice"], "person": person.get(k)}
            for b, k in zip(found["ballots"], keys, strict=True)
        ]
        lists.remove(found)
        return True
    return False


def item_status(checked: list[tuple[dict, list[str], str]]) -> str:
    if not checked:
        return "no_votes"
    return "needs_review" if any(problems for _, problems, _ in checked) else "ok"


def cache_key(backend: Backend, prompt: str) -> str:
    return _sha(
        json.dumps(
            [backend.cache_id, PROMPT_VERSION, schema_sha(), _sha(prompt)], ensure_ascii=False
        )
    )


@dataclass
class VoteStats:
    queued: int = 0
    calls: int = 0
    cached: int = 0
    by_status: dict[str, int] = field(default_factory=dict)
    votes: int = 0
    chars_to_send: int = 0
    seconds: float = 0.0

    def count(self, status: str) -> None:
        self.by_status[status] = self.by_status.get(status, 0) + 1


def queue(
    db: Connection,
    *,
    redo: Iterable[str] = (),
    force: bool = False,
    item_ids: Iterable[int] = (),
    limit: int | None = None,
    max_chars: int = DEFAULT_MAX_CHARS,
) -> list[ItemInput]:
    """Candidate items that need (re-)extraction, oldest meeting first."""
    ensure_schema(db)
    redo = set(redo)
    wanted = set(item_ids)
    rows = db.execute(
        "SELECT ai.*, m.held_on, m.body_id, b.name_fi AS body_name, ve.status AS ve_status,"
        " ve.input_sha256 AS ve_sha, ve.prompt_version AS ve_prompt"
        " FROM agenda_item ai JOIN meeting m ON m.id = ai.meeting_id"
        " JOIN body b ON b.id = m.body_id"
        " LEFT JOIN vote_extraction ve ON ve.agenda_item_id = ai.id"
        " WHERE ai.vote_candidate = 1"
        f" ORDER BY m.held_on, {dbmod.section_number(db, 'ai.section_no')}, ai.id"
    ).fetchall()
    out: list[ItemInput] = []
    for row in rows:
        if wanted and row["id"] not in wanted:
            continue
        inp = build_input(db, row, max_chars)
        done = (
            row["ve_status"] is not None
            and row["ve_sha"] == inp.sha
            and row["ve_prompt"] == PROMPT_VERSION
        )
        retry = "all" in redo or row["ve_status"] in redo
        if done and not force and not retry and not wanted:
            continue
        out.append(inp)
        if limit and len(out) >= limit:
            break
    return out


def skipped_report(db: Connection, max_chars: int = DEFAULT_MAX_CHARS) -> str:
    """Why candidates were not queued: one line for an empty run."""
    ensure_schema(db)
    n_items, n_cand = db.execute(
        "SELECT count(*), coalesce(sum(CASE WHEN vote_candidate = 1 THEN 1 ELSE 0 END), 0)"
        " FROM agenda_item"
    ).fetchone()
    if not n_items:
        return "no agenda items: run `just process` first"
    if not n_cand:
        return f"none of {n_items} agenda items is a vote candidate (see `just votes candidates`)"
    done = db.execute(
        "SELECT ve.status, count(*) FROM agenda_item ai"
        " JOIN vote_extraction ve ON ve.agenda_item_id = ai.id"
        " WHERE ai.vote_candidate = 1 AND ve.prompt_version = ?"
        " GROUP BY ve.status ORDER BY ve.status",
        (PROMPT_VERSION,),
    ).fetchall()
    by_status = ", ".join(f"{s} {n}" for s, n in done) or "none"
    return (
        f"all {n_cand} candidates were already extracted with prompt {PROMPT_VERSION} and"
        f" unchanged text ({by_status}); `--force` or `--redo STATUS` runs"
        " them again"
    )


def _cached(db: Connection, key: str) -> str | None:
    row = db.execute("SELECT response FROM llm_cache WHERE key = ?", (key,)).fetchone()
    return row[0] if row else None


def _record(
    db: Connection,
    inp: ItemInput,
    backend: Backend,
    status: str,
    *,
    keys: list[str],
    from_cache: bool = False,
    votes: list[tuple[dict, list[str], str]] = (),  # type: ignore[assignment]
    error: str | None = None,
) -> None:
    now = _now()
    # Votes this step wrote for the item before; structured imports are kept.
    db.execute(
        "DELETE FROM vote WHERE agenda_item_id = ? AND extracted_by <> 'source'", (inp.item_id,)
    )
    db.execute(
        "INSERT INTO vote_extraction (agenda_item_id, status, votes, input_sha256,"
        " input_document_ids, input_chars, backend, model, prompt_version, cache_key,"
        " from_cache, error, extracted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        " ON CONFLICT(agenda_item_id) DO UPDATE SET status=excluded.status,"
        " votes=excluded.votes, input_sha256=excluded.input_sha256,"
        " input_document_ids=excluded.input_document_ids, input_chars=excluded.input_chars,"
        " backend=excluded.backend, model=excluded.model,"
        " prompt_version=excluded.prompt_version, cache_key=excluded.cache_key,"
        " from_cache=excluded.from_cache, error=excluded.error,"
        " extracted_at=excluded.extracted_at",
        (
            inp.item_id,
            status,
            len(votes),
            inp.sha,
            json.dumps(inp.document_ids),
            len(inp.text),
            backend.name,
            backend.model,
            PROMPT_VERSION,
            (keys[0] if len(keys) == 1 else json.dumps(keys)) if keys else None,
            int(from_cache),
            error,
            now,
        ),
    )
    for seq, (vote, problems, _key) in enumerate(votes, start=1):
        c = vote["stated_counts"]
        record = Vote(
            seq=seq,
            question=vote["question"],
            yes_means=vote["yes_means"],
            no_means=vote["no_means"],
            stated_yes=c["yes"],
            stated_no=c["no"],
            stated_blank=c["blank"],
            stated_absent=c["absent"],
            source_quote=vote["source_quote"],
            ballots=[
                Ballot(
                    name=b["name"],
                    choice=b["choice"],
                    person_id=inp.members.get(b.get("person") or ""),
                )
                for b in vote["ballots"]
            ],
        )
        save_vote(
            db,
            inp.item_id,
            record,
            extracted_by=backend.name,
            status="needs_review" if problems else "valid",
            problems=problems,
        )
    rosters.prune(db)
    db.commit()


def _store_reply(db, backend: Backend, key: str, prompt: str, raw: str, seconds: float) -> None:
    db.execute(
        "INSERT INTO llm_cache (key, backend, prompt_version, prompt_sha256,"
        " response, duration_s, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
        " ON CONFLICT(key) DO UPDATE SET backend=excluded.backend,"
        " prompt_version=excluded.prompt_version, prompt_sha256=excluded.prompt_sha256,"
        " response=excluded.response, duration_s=excluded.duration_s,"
        " created_at=excluded.created_at",
        (key, backend.cache_id, PROMPT_VERSION, _sha(prompt), raw, seconds, _now()),
    )
    db.commit()


def run(
    db: Connection,
    backend: Backend,
    *,
    redo: Iterable[str] = (),
    force: bool = False,
    item_ids: Iterable[int] = (),
    limit: int | None = None,
    max_chars: int = DEFAULT_MAX_CHARS,
    dry_run: bool = False,
    dump_prompts: Path | None = None,
    progress: Callable[[str], None] | None = None,
) -> VoteStats:
    stats = VoteStats()
    items = queue(db, redo=redo, force=force, item_ids=item_ids, limit=limit, max_chars=max_chars)
    stats.queued = len(items)
    if dump_prompts:
        dump_prompts.mkdir(parents=True, exist_ok=True)
    for n, inp in enumerate(items, 1):
        keys = [cache_key(backend, prompt) for prompt in inp.prompts]
        parts = f", {len(keys)} parts" if len(keys) > 1 else ""
        label = (
            f"[{n}/{len(items)}] {inp.held_on} {inp.title[:60]} ({len(inp.text):,} chars{parts})"
        )
        if dump_prompts:
            for i, prompt in enumerate(inp.prompts, 1):
                suffix = f"-{i}" if len(inp.prompts) > 1 else ""
                (dump_prompts / f"item-{inp.item_id}{suffix}.txt").write_text(prompt)
        if dry_run:
            to_send = 0
            for key, prompt in zip(keys, inp.prompts, strict=True):
                if _cached(db, key) is not None:
                    stats.cached += 1
                else:
                    to_send += 1
                    stats.chars_to_send += len(prompt)
            stats.calls += to_send
            stats.count("would_call" if to_send else "cached")
            if progress:
                progress(f"{label}: would send")
            continue

        found: list[tuple[dict, str]] = []
        failure: tuple[str, str] | None = None
        all_cached = True
        for key, prompt, chunk in zip(keys, inp.prompts, inp.chunks, strict=True):
            raw = _cached(db, key)
            fresh: LLMReply | None = None
            if raw is not None:
                stats.cached += 1
            else:
                all_cached = False
                try:
                    reply = backend.complete(LLMRequest(prompt, chunk, inp.title))
                except BackendError as e:
                    stats.calls += 1
                    failure = ("error", str(e))
                    break
                stats.calls += 1
                stats.chars_to_send += len(prompt)
                stats.seconds += reply.duration_s
                raw = reply.text
                fresh = reply
            try:
                data = parse_output(raw)
            except OutputError as e:
                failure = ("invalid_output", f"{e}; reply: {raw[:300]}")
                break
            if fresh is not None:
                # Kept at once: a run that stops later does not pay for this call again.
                dbmod.retry_lost(db, _store_reply, db, backend, key, prompt, raw, fresh.duration_s)
            found += [(v, key) for v in data["votes"]]
        if failure:
            status, error = failure
            stats.count(status)
            dbmod.retry_lost(db, _record, db, inp, backend, status, keys=keys, error=error)
            if progress:
                progress(f"{label}: {status}: {error[:200]}")
            continue

        checked = combine(found, inp.text, inp.members)
        status = item_status(checked)
        dbmod.retry_lost(
            db, _record, db, inp, backend, status, keys=keys, from_cache=all_cached, votes=checked
        )
        stats.count(status)
        stats.votes += len(checked)
        if progress:
            src = " (cached)" if all_cached else ""
            progress(f"{label}: {status}, {len(checked)} vote(s){src}")
    return stats


def list_votes(db: Connection, status: str | None = None, limit: int | None = None):
    ensure_schema(db)
    sql = (
        "SELECT m.held_on, ai.section_no, v.seq, v.question, v.stated_yes, v.stated_no,"
        " v.stated_blank, v.stated_absent,"
        " (SELECT count(*) FROM ballot b WHERE b.vote_id = v.id), v.status,"
        " coalesce(v.problems, '[]'), v.extracted_by, d.source_url"
        " FROM vote v JOIN agenda_item ai ON ai.id = v.agenda_item_id"
        " JOIN meeting m ON m.id = ai.meeting_id JOIN document d ON d.id = ai.document_id"
        " WHERE v.extracted_by <> 'source'"
    )
    params: list = []
    if status:
        sql += " AND v.status = ?"
        params.append(status)
    sql += f" ORDER BY m.held_on DESC, {dbmod.section_number(db, 'ai.section_no')}, v.seq"
    if limit:
        sql += f" LIMIT {int(limit)}"
    out = []
    for r in db.execute(sql, params):
        counts = "/".join("–" if r[i] is None else str(r[i]) for i in (4, 5, 6, 7))
        line = (
            f"{r[0]} § {r[1]:<5} #{r[2]} {r[3][:60]:<60} yes/no/blank/absent {counts}"
            f" ballots {r[8]} [{r[9]}, {r[11]}]"
        )
        problems = json.loads(r[10])
        if problems:
            line += "\n    " + "; ".join(problems)
        out.append(line + f"\n    {r[12]}")
    return out
