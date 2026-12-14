"""Vote records shared by every source.

The shape follows Eduskunta's open data (one ``SaliDBAanestys`` row per vote,
one ``SaliDBAanestysEdustaja`` row per member) and the LLM output contract in
docs/stack.md section 5, so structured imports and LLM extraction write the
same ``vote`` rows and named ballots (packed into rosters, see
``pipeline/rosters.py``; read them through the ``ballot`` view).

Choices are normalised to 'yes' | 'no' | 'blank' | 'absent'.
"""

from __future__ import annotations

import datetime as dt
import json
import re
import uuid
from dataclasses import dataclass, field

from . import rosters
from .db import Connection

CHOICES = ("yes", "no", "blank", "absent")

# uuid5 namespace for vote ids. Never change it: the ids are the votes' public
# addresses (äänestykset.fi/aanestykset/<uuid>/), so they must outlive any change
# to the site, the database or how a vote is extracted.
NAMESPACE = uuid.uuid5(uuid.NAMESPACE_URL, "https://github.com/valuhaka/vahti/vote")
# The same value, written out in supabase/migrations/20261204120000_vote_uuid_required.sql.
assert str(NAMESPACE) == "8a1855d9-3ed2-522d-9944-48cc5af24f3d"


def vote_identity(
    external_id: str | None, meeting_url: str, section_no: str | None, seq: int
) -> str:
    """What a vote's uuid is made from: the source's own id when it has one
    (``eduskunta:55560``), else the meeting's address, the § and the vote's
    number within it, which stay the same when a vote is extracted again."""
    if external_id:
        return external_id
    return f"{meeting_url}#§{section_no or ''}/{seq}"


def vote_uuid(identity: str) -> str:
    return str(uuid.uuid5(NAMESPACE, identity))


def _uuid_for(db: Connection, agenda_item_id: int, vote: Vote) -> str:
    row = db.execute(
        "SELECT m.source_url, ai.section_no FROM agenda_item ai"
        " JOIN meeting m ON m.id = ai.meeting_id WHERE ai.id = ?",
        (agenda_item_id,),
    ).fetchone()
    return vote_uuid(vote_identity(vote.external_id, row[0], row[1], vote.seq))


def fill_uuids(db: Connection) -> int:
    """Give every vote stored before votes had a uuid its uuid. Does not commit."""
    rows = db.execute(
        "SELECT v.id, v.external_id, m.source_url, ai.section_no, v.seq FROM vote v"
        " JOIN agenda_item ai ON ai.id = v.agenda_item_id"
        " JOIN meeting m ON m.id = ai.meeting_id WHERE v.uuid IS NULL"
    ).fetchall()
    for vid, external_id, url, section_no, seq in rows:
        db.execute(
            "UPDATE vote SET uuid = ? WHERE id = ?",
            (vote_uuid(vote_identity(external_id, url, section_no, seq)), vid),
        )
    return len(rows)


# Finnish and Swedish spellings in minutes and in the Eduskunta API.
_CHOICE_WORDS = {
    "jaa": "yes",
    "ja": "yes",
    "kyllä": "yes",
    "ei": "no",
    "nej": "no",
    "tyhjää": "blank",
    "tyhjä": "blank",
    "tyhjiä": "blank",
    "blank": "blank",
    "blankt": "blank",
    "avstår": "blank",
    "poissa": "absent",
    "frånvarande": "absent",
    "borta": "absent",
}


def normalise_choice(value: str | None) -> str | None:
    """'Jaa ', 'Nej', 'Poissa' ... -> 'yes' | 'no' | 'blank' | 'absent', or None."""
    if not value:
        return None
    word = value.strip().lower()
    if word in CHOICES:
        return word
    return _CHOICE_WORDS.get(word)


# A role printed before a name in the minutes' list of voters: "puheenjohtaja
# Laiho", "2. varapuheenjohtaja Rehn-Kivi", "varajäsen Pulkkinen", or a list
# heading glued to the first name ("Varavaltuutetut Akinyemi"). The role
# is not part of the name; kept, it made a separate "person" of every chair.
_ROLE_PREFIX = re.compile(
    r"^(?:\d+\s*\.\s*)?(?:"
    r"(?:vara)?puheenjohtaja|(?:vara)?jäsen(?:et)?|(?:vara)?valtuutet(?:tu|ut)"
    r"|(?:första\s+|andra\s+|vice\s+)?ordförande|vice\s+ordförande|ersättare|ledamot"
    r"|fullmäktigeledamot|fullmäktigeledamöter|ledamöter|ersättare\s+för"
    r")\s+(?=\S)",
    re.IGNORECASE,
)


def is_name(text: str | None) -> bool:
    """Whether a printed voter is a name at all. CloudNC prints "-" under an
    empty choice group ("Tyhjä 0 kpl" / "-"); read as a voter it became a
    person called "-"."""
    return any(c.isalpha() for c in text or "")


def clean_ballot_name(name: str) -> str:
    """A voter's name as printed, without a leading role and extra spaces."""
    name = " ".join(name.split())
    while (m := _ROLE_PREFIX.match(name)) and len(name) > m.end():
        name = name[m.end() :]
    return name


@dataclass
class Ballot:
    name: str
    choice: str  # one of CHOICES
    party: str | None = None
    person_external_id: str | None = None
    # person.id, when vote extraction picked the voter from the body's
    # reference roster (pipeline/extract_votes.py); the roster member is then
    # linked from the start (match 'roster').
    person_id: int | None = None

    def __post_init__(self) -> None:
        self.name = clean_ballot_name(self.name)


@dataclass
class Vote:
    seq: int
    question: str
    yes_means: str | None = None
    no_means: str | None = None
    stated_yes: int | None = None
    stated_no: int | None = None
    stated_blank: int | None = None
    stated_absent: int | None = None
    stated_total: int | None = None
    ballots: list[Ballot] = field(default_factory=list)
    source_url: str | None = None
    source_page: int | None = None
    source_quote: str | None = None
    external_id: str | None = None

    def tally(self) -> dict[str, int]:
        out = dict.fromkeys(CHOICES, 0)
        for b in self.ballots:
            out[b.choice] += 1
        return out


def _person(b: Ballot) -> str:
    """Who cast a ballot: the source's person id when it gives one (two
    members can share a name), else the name."""
    if b.person_external_id:
        return f"id:{b.person_external_id}"
    return f"person:{b.person_id}" if b.person_id is not None else b.name


def check(vote: Vote) -> list[str]:
    """Problems that keep a vote from being published (rule 1 of stack doc
    section 5, plus basic sanity). Empty list = fine."""
    problems: list[str] = []
    bad = [b.name for b in vote.ballots if b.choice not in CHOICES]
    if bad:
        problems.append(f"unknown choice for {', '.join(bad[:5])}")
    people = [_person(b) for b in vote.ballots]
    if len(people) != len(set(people)):
        problems.append("duplicate names in ballots")
    if vote.ballots:
        tally = vote.tally()
        for choice in CHOICES:
            stated = getattr(vote, f"stated_{choice}")
            if stated is not None and stated != tally[choice]:
                problems.append(f"{choice}: stated {stated}, ballots {tally[choice]}")
        if vote.stated_total is not None and vote.stated_total != len(vote.ballots):
            problems.append(f"total: stated {vote.stated_total}, ballots {len(vote.ballots)}")
    return problems


def _now() -> str:
    return dt.datetime.now(dt.UTC).isoformat(timespec="seconds")


def save_vote(
    db: Connection,
    agenda_item_id: int,
    vote: Vote,
    *,
    extracted_by: str,
    status: str | None = None,
    problems: list[str] | None = None,
) -> tuple[int, str]:
    """Insert or replace one vote (keyed by item and ``seq``) and its ballots.
    A roster the vote no longer uses is left for ``rosters.prune``.

    ``problems`` defaults to what ``check`` finds, and ``status`` to 'valid'
    when there are none, else 'needs_review'. Returns (vote id, status).
    Does not commit.
    """
    if problems is None:
        problems = check(vote)
    if status is None:
        status = "needs_review" if problems else "valid"
    now = _now()
    vote_id = db.execute(
        "INSERT INTO vote (agenda_item_id, seq, question, yes_means, no_means, stated_yes,"
        " stated_no, stated_blank, stated_absent, stated_total, status, problems, extracted_by,"
        " source_url, source_page, source_quote, external_id, created_at, updated_at, uuid)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        " ON CONFLICT(agenda_item_id, seq) DO UPDATE SET question=excluded.question,"
        " yes_means=excluded.yes_means, no_means=excluded.no_means,"
        " stated_yes=excluded.stated_yes, stated_no=excluded.stated_no,"
        " stated_blank=excluded.stated_blank, stated_absent=excluded.stated_absent,"
        " stated_total=excluded.stated_total, status=excluded.status, problems=excluded.problems,"
        " extracted_by=excluded.extracted_by, source_url=excluded.source_url,"
        " source_page=excluded.source_page, source_quote=excluded.source_quote,"
        " external_id=excluded.external_id, updated_at=excluded.updated_at,"
        # A vote keeps the uuid it was first given: it is its public address.
        " uuid=COALESCE(vote.uuid, excluded.uuid)"
        " RETURNING id",
        (
            agenda_item_id,
            vote.seq,
            vote.question,
            vote.yes_means,
            vote.no_means,
            vote.stated_yes,
            vote.stated_no,
            vote.stated_blank,
            vote.stated_absent,
            vote.stated_total,
            status,
            json.dumps(problems, ensure_ascii=False),
            extracted_by,
            vote.source_url,
            vote.source_page,
            vote.source_quote,
            vote.external_id,
            now,
            now,
            _uuid_for(db, agenda_item_id, vote),
        ),
    ).fetchone()[0]
    seen: set[str] = set()
    ballots = []
    for b in vote.ballots:
        if _person(b) in seen:  # already flagged by check(); keep the first
            continue
        seen.add(_person(b))
        ballots.append((b.name, b.party, b.person_external_id, b.choice, b.person_id))
    rosters.save_ballots(db, vote_id, ballots)
    return vote_id, status


def save_votes(
    db: Connection,
    agenda_item_id: int,
    votes: list[Vote],
    *,
    extracted_by: str,
    status: str | None = None,
) -> list[tuple[int, str]]:
    """Replace all votes of an agenda item with ``votes``. Does not commit."""
    keep = [v.seq for v in votes]
    marks = ",".join("?" * len(keep)) or "NULL"
    db.execute(
        f"DELETE FROM vote WHERE agenda_item_id = ? AND seq NOT IN ({marks})",
        (agenda_item_id, *keep),
    )
    saved = [
        save_vote(db, agenda_item_id, v, extracted_by=extracted_by, status=status) for v in votes
    ]
    rosters.prune(db)
    return saved
