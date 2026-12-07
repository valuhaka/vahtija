"""Validation gym for build step 3: score vote extraction against human-read cases.

A *case* is one agenda item that a person has read, with the votes it really
records. The gym runs a backend over each case exactly as ``just votes
extract`` would (same cutting, same prompt, same checks) and compares what
comes back with the person's answer. It answers two questions:

* How good is a backend (Codex, Claude, the ``rules`` baseline, a local
  model)? Detection precision and recall, exact stated counts, ballots,
  what yes and no meant.
* Can the validation checks be trusted? A vote that passes every check is
  published, so the gym counts **wrong votes that passed validation**:
  those are the errors that reach the site.

Cases live in ``eval/gym/cases/<case id>/``::

    case.json        what the item is, who read it, and the expected votes
    item.txt         the agenda item text (as ``agenda_item.text``)
    att-1.txt ...    attachment texts that the prompt includes, if any

``case.json``::

    {
      "id": "pirha-2025-11-03-s104",
      "kind": "real",                 # or "synthetic" (made up to test a shape)
      "source": {"body": "Aluevaltuusto", "organisation": "...", "held_on": "2025-11-03",
                 "title": "§ 104 ...", "url": "https://...", "agenda_item_id": 1234},
      "documents": [{"file": "item.txt"},
                    {"file": "att-1.txt", "title": "Äänestysluettelo"}],
      "label": {"status": "verified", "by": "Initials", "on": "2026-11-22", "notes": ""},
      "expected": {"votes": [ ... same shape as the extraction output ... ]}
    }

``label.status`` is ``draft`` until a person has read the item against the
original document and corrected ``expected``; only ``verified`` cases are
scored unless ``--drafts`` is given. ``yes_means`` / ``no_means`` set to
null in ``expected`` are not scored; ``question`` is never scored (it is
free text).

``vahtija-gym export`` writes draft cases from the database, prefilled with
what the pipeline extracted, for a person to check. See eval/gym/README.md.
"""

from __future__ import annotations

import copy
import datetime as dt
import json
import random
import re
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from . import extract_votes as ev
from . import item_text
from .db import Connection
from .llm_backends import Backend, BackendError, LLMRequest, RulesBackend
from .vote_schema import CHOICES, OutputError, check_vote, parse_output, schema

DEFAULT_CASES = Path("eval/gym/cases")
DEFAULT_CACHE = Path("data/gym-cache")
LABEL_STATUSES = ("draft", "verified")
MATCH_THRESHOLD = 1.0  # minimum pair score for a predicted vote to count as the expected one


class CaseError(ValueError):
    """A case directory that cannot be read."""


# --- cases --------------------------------------------------------------------------


@dataclass
class Case:
    id: str
    path: Path
    kind: str
    source: dict[str, Any]
    documents: list[dict[str, Any]]
    label: dict[str, Any]
    expected: list[dict[str, Any]]  # as the extraction schema has it, for scoring
    labelled: list[dict[str, Any]] = field(default_factory=list)  # + each ballot's person

    @property
    def verified(self) -> bool:
        return self.label.get("status") == "verified"

    @property
    def title(self) -> str:
        return self.source.get("title") or self.id

    def item_text(self) -> str:
        return (self.path / self.documents[0]["file"]).read_text()

    def attachments(self) -> list[tuple[str, str]]:
        return [
            (d.get("title") or d["file"], (self.path / d["file"]).read_text())
            for d in self.documents[1:]
        ]


def load_case(path: Path) -> Case:
    f = path / "case.json"
    try:
        data = json.loads(f.read_text())
    except FileNotFoundError as e:
        raise CaseError(f"{path}: no case.json") from e
    except json.JSONDecodeError as e:
        raise CaseError(f"{f}: not JSON: {e}") from e
    for key in ("id", "documents", "label", "expected"):
        if key not in data:
            raise CaseError(f"{f}: missing {key!r}")
    if data["id"] != path.name:
        raise CaseError(f"{f}: id {data['id']!r} differs from the directory name")
    docs = data["documents"]
    if not docs:
        raise CaseError(f"{f}: documents is empty; the first one is the item text")
    for d in docs:
        if not (path / d.get("file", "")).is_file():
            raise CaseError(f"{f}: document file {d.get('file')!r} not found")
    status = data["label"].get("status")
    if status not in LABEL_STATUSES:
        raise CaseError(f"{f}: label.status must be one of {LABEL_STATUSES}, not {status!r}")
    try:
        expected = parse_output(json.dumps(_for_schema(data["expected"])))["votes"]
    except OutputError as e:
        raise CaseError(f"{f}: expected: {e}") from e
    # The votes as labelled: each ballot with its person (uuid or null), which
    # ``expected`` has only once the extraction schema has the field.
    labelled = copy.deepcopy(expected)
    for vote, raw in zip(labelled, data["expected"]["votes"], strict=True):
        for ballot, raw_ballot in zip(vote["ballots"], raw["ballots"], strict=True):
            person = raw_ballot.get("person")
            if person is not None and not isinstance(person, str):
                raise CaseError(f"{f}: expected: ballot person must be a uuid string or null")
            ballot["person"] = person or None
    return Case(
        id=data["id"],
        path=path,
        kind=data.get("kind", "real"),
        source=data.get("source", {}),
        documents=docs,
        label=data["label"],
        expected=expected,
        labelled=labelled,
    )


def _ballot_keys() -> set[str]:
    votes = schema()["properties"]["votes"]["items"]["properties"]
    return set(votes["ballots"]["items"]["properties"])


def _for_schema(expected: Any) -> Any:
    """``expected`` as the extraction schema accepts it. A case's ballots may
    name the person (``"person": "<person.uuid>"`` or null) whether or not
    the extraction output has that field yet: a missing one is null when the
    schema has it, and it is left out when the schema does not."""
    if not isinstance(expected, dict) or not isinstance(expected.get("votes"), list):
        return expected
    keys = _ballot_keys()
    out = copy.deepcopy(expected)
    for vote in out["votes"]:
        if not isinstance(vote, dict) or not isinstance(vote.get("ballots"), list):
            continue
        for b in vote["ballots"]:
            if not isinstance(b, dict):
                continue
            if "person" in keys:
                b.setdefault("person", None)
            else:
                b.pop("person", None)
    return out


def case_json(case: Case) -> dict[str, Any]:
    """The case as written to case.json."""
    return {
        "id": case.id,
        "kind": case.kind,
        "source": case.source,
        "documents": case.documents,
        "label": case.label,
        "expected": {"votes": case.labelled or case.expected},
    }


def write_case(path: Path, data: dict[str, Any]) -> Case:
    """Write ``data`` as ``path``/case.json after checking that it loads; the
    file is replaced only when it does (else ``CaseError``)."""
    tmp = path / ".case.json.tmp"
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    staged = path / "case.json"
    backup = staged.read_bytes() if staged.exists() else None
    tmp.replace(staged)
    try:
        return load_case(path)
    except CaseError:
        if backup is None:
            staged.unlink()
        else:
            staged.write_bytes(backup)
        raise


def load_cases(
    root: Path, *, drafts: bool = False, only: list[str] | None = None
) -> tuple[list[Case], list[str]]:
    """Cases under ``root`` (sorted by id), and the problems with the rest."""
    cases: list[Case] = []
    problems: list[str] = []
    if not root.is_dir():
        return [], [f"{root}: no such directory"]
    for path in sorted(p for p in root.iterdir() if p.is_dir()):
        if only and not any(o == path.name or o in path.name for o in only):
            continue
        try:
            case = load_case(path)
        except CaseError as e:
            problems.append(str(e))
            continue
        if case.verified or drafts:
            cases.append(case)
    return cases, problems


def expected_problems(case: Case) -> list[list[str]]:
    """``check_vote`` on each expected vote, against the full case text."""
    text = "\n\n".join([case.item_text()] + [t for _, t in case.attachments()])
    return [check_vote(v, text) for v in case.expected]


# --- running a backend ---------------------------------------------------------------


@dataclass
class Prediction:
    status: str  # ok | needs_review | no_votes | invalid_output | error
    votes: list[dict[str, Any]] = field(default_factory=list)
    problems: list[list[str]] = field(default_factory=list)  # per vote, from check_vote
    error: str | None = None
    calls: int = 0
    cached: int = 0
    seconds: float = 0.0


class ReplyCache:
    """Replies on disk, keyed like ``llm_cache``, so a second gym run with the
    same backend and prompt costs nothing."""

    def __init__(self, root: Path | None):
        self.root = root

    def get(self, key: str) -> str | None:
        if not self.root:
            return None
        f = self.root / f"{key}.json"
        return f.read_text() if f.exists() else None

    def put(self, key: str, raw: str) -> None:
        if self.root:
            self.root.mkdir(parents=True, exist_ok=True)
            (self.root / f"{key}.json").write_text(raw)


def case_prompts(case: Case, max_chars: int = ev.DEFAULT_MAX_CHARS) -> tuple[list[str], list[str]]:
    """(chunks, prompts) for a case, cut exactly as step 3 cuts an item."""
    src = case.source
    return ev.make_prompts(
        ev.segments(case.item_text(), case.attachments()),
        title=case.title,
        body=src.get("body") or "",
        held_on=src.get("held_on") or "",
        max_chars=max_chars,
    )


def predict(
    case: Case, backend: Backend, cache: ReplyCache, max_chars: int = ev.DEFAULT_MAX_CHARS
) -> Prediction:
    chunks, prompts = case_prompts(case, max_chars)
    pred = Prediction(status="no_votes")
    found: list[tuple[dict, str]] = []
    use_cache = not isinstance(backend, RulesBackend)
    for chunk, prompt in zip(chunks, prompts, strict=True):
        key = ev.cache_key(backend, prompt)
        raw = cache.get(key) if use_cache else None
        fresh = raw is None
        if raw is not None:
            pred.cached += 1
        else:
            started = time.monotonic()
            try:
                raw = backend.complete(LLMRequest(prompt, chunk, case.title)).text
            except BackendError as e:
                pred.calls += 1
                return Prediction(status="error", error=str(e), calls=pred.calls)
            pred.calls += 1
            pred.seconds += time.monotonic() - started
        try:
            data = parse_output(raw)
        except OutputError as e:
            return Prediction(
                status="invalid_output", error=f"{e}; reply: {raw[:300]}", calls=pred.calls
            )
        if fresh and use_cache:
            cache.put(key, raw)
        found += [(v, key) for v in data["votes"]]
    checked = ev.combine(found, "\n\n".join(chunks))
    pred.status = ev.item_status(checked)
    pred.votes = [v for v, _, _ in checked]
    pred.problems = [p for _, p, _ in checked]
    return pred


def stored_prediction(db: Connection, case: Case) -> Prediction:
    """What the pipeline already stored for the case's agenda item (no calls)."""
    item_id = case.source.get("agenda_item_id")
    if item_id is None:
        return Prediction(status="error", error="case has no source.agenda_item_id")
    ve = db.execute(
        "SELECT status, error FROM vote_extraction WHERE agenda_item_id = ?", (item_id,)
    ).fetchone()
    if not ve:
        return Prediction(status="error", error=f"agenda_item {item_id} was never extracted")
    votes = [_stored_vote(db, r) for r in db.execute(
        "SELECT * FROM vote WHERE agenda_item_id = ? AND extracted_by <> 'source' ORDER BY seq",
        (item_id,),
    ).fetchall()]  # fmt: skip
    text = "\n\n".join([case.item_text()] + [t for _, t in case.attachments()])
    return Prediction(
        status=ve["status"],
        votes=votes,
        problems=[check_vote(v, text) for v in votes],
        error=ve["error"],
    )


def _stored_vote(db: Connection, r) -> dict[str, Any]:
    ballots = db.execute(
        "SELECT b.name, b.choice, p.uuid FROM ballot b LEFT JOIN person p ON p.id = b.person_id"
        " WHERE b.vote_id = ? ORDER BY b.position",
        (r["id"],),
    ).fetchall()
    return {
        "question": r["question"],
        "yes_means": r["yes_means"],
        "no_means": r["no_means"],
        "stated_counts": {
            "yes": r["stated_yes"],
            "no": r["stated_no"],
            "blank": r["stated_blank"],
            "absent": r["stated_absent"],
        },
        "ballots": [
            {"name": b["name"], "choice": b["choice"], "person": b["uuid"]} for b in ballots
        ],
        "source_quote": r["source_quote"] or "",
    }


# --- scoring ---------------------------------------------------------------------------

_WORD = re.compile(r"\w+")


def _words(text: str | None) -> set[str]:
    return {w.casefold() for w in _WORD.findall(text or "")}


def name_key(name: str) -> str:
    """Order- and case-insensitive: 'Virtanen Matti' == 'matti  VIRTANEN'."""
    return " ".join(sorted(_words(name)))


def _jaccard(a: set, b: set) -> float:
    return len(a & b) / len(a | b) if a or b else 0.0


def ballot_set(vote: dict[str, Any]) -> dict[str, str]:
    return {name_key(b["name"]): b["choice"] for b in vote["ballots"]}


def pair_score(expected: dict[str, Any], predicted: dict[str, Any]) -> float:
    """How likely two votes are the same vote: counts, quote and ballots agree."""
    score = 0.0
    ec, pc = expected["stated_counts"], predicted["stated_counts"]
    for c in ("yes", "no"):
        if ec[c] is not None and ec[c] == pc[c]:
            score += 1
    score += 2 * _jaccard(_words(expected["source_quote"]), _words(predicted["source_quote"]))
    eb, pb = ballot_set(expected), ballot_set(predicted)
    if eb and pb:
        score += 2 * _jaccard(set(eb.items()), set(pb.items()))
    return score


def match_votes(
    expected: list[dict[str, Any]], predicted: list[dict[str, Any]]
) -> list[tuple[int, int]]:
    """Pairs (expected index, predicted index), best pairs first, each vote once."""
    pairs = sorted(
        ((pair_score(e, p), i, j) for i, e in enumerate(expected) for j, p in enumerate(predicted)),
        key=lambda t: (-t[0], t[1], t[2]),
    )
    used_e: set[int] = set()
    used_p: set[int] = set()
    out = []
    for score, i, j in pairs:
        if score < MATCH_THRESHOLD or i in used_e or j in used_p:
            continue
        used_e.add(i)
        used_p.add(j)
        out.append((i, j))
    return sorted(out)


def meaning_matches(expected: str | None, predicted: str | None) -> bool | None:
    """None when not scored (the expected value is null). Otherwise most of the
    expected words must appear in the prediction: "Virtasen muutosehdotus"
    matches "Matti Virtasen muutosehdotus"."""
    if expected is None:
        return None
    want = _words(expected)
    if not want:
        return None
    return len(want & _words(predicted)) / len(want) >= 0.6


@dataclass
class VoteScore:
    expected: int | None  # index into case.expected, None for a spurious vote
    predicted: int | None  # index into prediction.votes, None for a missed vote
    counts_exact: bool = False
    counts_wrong: list[str] = field(default_factory=list)
    ballots_tp: int = 0
    ballots_fp: int = 0
    ballots_fn: int = 0
    wrong_choice: list[str] = field(default_factory=list)
    yes_means_ok: bool | None = None
    no_means_ok: bool | None = None
    meaning_note: str | None = None  # 'missing' when the prediction left it null
    passed_checks: bool | None = None  # the prediction's validation result
    problems: list[str] = field(default_factory=list)

    @property
    def ballots_exact(self) -> bool:
        return self.ballots_fp == 0 and self.ballots_fn == 0

    @property
    def correct(self) -> bool:
        return (
            self.expected is not None
            and self.predicted is not None
            and self.counts_exact
            and self.ballots_exact
        )


@dataclass
class CaseScore:
    case_id: str
    kind: str
    status: str
    error: str | None
    n_expected: int
    n_predicted: int
    votes: list[VoteScore]
    calls: int = 0
    cached: int = 0
    seconds: float = 0.0

    @property
    def matched(self) -> int:
        return sum(1 for v in self.votes if v.expected is not None and v.predicted is not None)

    @property
    def correct(self) -> bool:
        if self.status in ("error", "invalid_output"):
            return False
        return all(v.correct for v in self.votes)

    def reasons(self) -> list[str]:
        out: list[str] = []
        if self.error:
            out.append(f"{self.status}: {self.error[:120]}")
        for v in self.votes:
            n = f"vote {v.expected + 1}" if v.expected is not None else "extra vote"
            if v.predicted is None:
                out.append(f"{n}: missed")
                continue
            if v.expected is None:
                out.append(f"extra vote (prediction {v.predicted + 1})")
                continue
            if v.counts_wrong:
                out.append(f"{n}: counts " + ", ".join(v.counts_wrong))
            if not v.ballots_exact:
                bits = [f"{v.ballots_fn} ballots missed", f"{v.ballots_fp} extra"]
                if v.wrong_choice:
                    bits.append(f"wrong choice for {', '.join(v.wrong_choice[:3])}")
                out.append(f"{n}: " + ", ".join(bits))
            if v.yes_means_ok is False or v.no_means_ok is False:
                out.append(f"{n}: yes/no meaning {v.meaning_note or 'wrong'}")
        return out


def score_case(case: Case, pred: Prediction) -> CaseScore:
    pairs = match_votes(case.expected, pred.votes)
    matched_e = {i for i, _ in pairs}
    matched_p = {j for _, j in pairs}
    scores: list[VoteScore] = []
    for i, j in pairs:
        e, p = case.expected[i], pred.votes[j]
        vs = VoteScore(expected=i, predicted=j)
        vs.counts_wrong = [
            f"{c} {p['stated_counts'][c]} (expected {e['stated_counts'][c]})"
            for c in CHOICES
            if e["stated_counts"][c] != p["stated_counts"][c]
        ]
        vs.counts_exact = not vs.counts_wrong
        eb, pb = ballot_set(e), ballot_set(p)
        same = {n for n in eb.keys() & pb.keys() if eb[n] == pb[n]}
        vs.ballots_tp = len(same)
        vs.ballots_fp = len(pb) - len(same)
        vs.ballots_fn = len(eb) - len(same)
        vs.wrong_choice = sorted(n for n in eb.keys() & pb.keys() if eb[n] != pb[n])
        vs.yes_means_ok = meaning_matches(e["yes_means"], p["yes_means"])
        vs.no_means_ok = meaning_matches(e["no_means"], p["no_means"])
        if p["yes_means"] is None and p["no_means"] is None:
            vs.meaning_note = "missing"
        vs.problems = pred.problems[j] if j < len(pred.problems) else []
        vs.passed_checks = not vs.problems
        scores.append(vs)
    for i in range(len(case.expected)):
        if i not in matched_e:
            scores.append(VoteScore(expected=i, predicted=None))
    for j in range(len(pred.votes)):
        if j not in matched_p:
            problems = pred.problems[j] if j < len(pred.problems) else []
            scores.append(
                VoteScore(expected=None, predicted=j, passed_checks=not problems, problems=problems)
            )
    return CaseScore(
        case_id=case.id,
        kind=case.kind,
        status=pred.status,
        error=pred.error,
        n_expected=len(case.expected),
        n_predicted=len(pred.votes),
        votes=scores,
        calls=pred.calls,
        cached=pred.cached,
        seconds=pred.seconds,
    )


def _ratio(n: int, d: int) -> float | None:
    return n / d if d else None


def _f1(p: float | None, r: float | None) -> float | None:
    if p is None or r is None:
        return None
    return 2 * p * r / (p + r) if p + r else 0.0


@dataclass
class Report:
    backend: str
    cases: list[CaseScore]
    when: str = field(default_factory=lambda: dt.datetime.now(dt.UTC).isoformat(timespec="seconds"))

    def summary(self) -> dict[str, Any]:
        cs = self.cases
        votes = [v for c in cs for v in c.votes]
        matched = [v for v in votes if v.expected is not None and v.predicted is not None]
        n_exp = sum(c.n_expected for c in cs)
        n_pred = sum(c.n_predicted for c in cs)
        precision = _ratio(len(matched), n_pred)
        recall = _ratio(len(matched), n_exp)
        b_tp = sum(v.ballots_tp for v in matched)
        b_fp = sum(v.ballots_fp for v in matched)
        b_fn = sum(v.ballots_fn for v in matched)
        b_prec = _ratio(b_tp, b_tp + b_fp)
        b_rec = _ratio(b_tp, b_tp + b_fn)
        meanings = [ok for v in matched for ok in (v.yes_means_ok, v.no_means_ok) if ok is not None]
        predicted = [v for v in votes if v.predicted is not None]
        passed = [v for v in predicted if v.passed_checks]
        # Published but wrong: passed every check, yet spurious or not exactly right.
        false_valid = [v for v in passed if not v.correct]
        # Held back although right.
        false_alarm = [v for v in predicted if v.passed_checks is False and v.correct]
        statuses: dict[str, int] = {}
        for c in cs:
            statuses[c.status] = statuses.get(c.status, 0) + 1
        return {
            "cases": len(cs),
            "cases_correct": sum(1 for c in cs if c.correct),
            "case_accuracy": _ratio(sum(1 for c in cs if c.correct), len(cs)),
            "statuses": statuses,
            "votes_expected": n_exp,
            "votes_predicted": n_pred,
            "votes_matched": len(matched),
            "vote_precision": precision,
            "vote_recall": recall,
            "vote_f1": _f1(precision, recall),
            "counts_exact": _ratio(sum(1 for v in matched if v.counts_exact), len(matched)),
            "ballot_precision": b_prec,
            "ballot_recall": b_rec,
            "ballot_f1": _f1(b_prec, b_rec),
            "meaning_accuracy": _ratio(sum(meanings), len(meanings)),
            "passed_checks": len(passed),
            "pass_rate": _ratio(len(passed), len(predicted)),
            "false_valid": len(false_valid),
            "false_alarm": len(false_alarm),
            "calls": sum(c.calls for c in cs),
            "cached": sum(c.cached for c in cs),
            "seconds": round(sum(c.seconds for c in cs), 1),
        }

    def to_json(self) -> dict[str, Any]:
        return {
            "backend": self.backend,
            "prompt_version": ev.PROMPT_VERSION,
            "when": self.when,
            "summary": self.summary(),
            "cases": [
                {**asdict(c), "correct": c.correct, "reasons": c.reasons()} for c in self.cases
            ],
        }


def _pct(x: float | None) -> str:
    return "–" if x is None else f"{100 * x:.0f}%"


def format_report(report: Report) -> str:
    lines = [f"Vote extraction gym: {report.backend}, prompt {ev.PROMPT_VERSION}", ""]
    width = max([len(c.case_id) for c in report.cases] + [4])
    lines.append(f"  {'case':<{width}}  status        exp pred  ok")
    for c in report.cases:
        mark = "✓" if c.correct else "✗"
        lines.append(
            f"  {c.case_id:<{width}}  {c.status:<12}  {c.n_expected:>3} {c.n_predicted:>4}  {mark}"
        )
        for r in c.reasons():
            lines.append(f"  {'':<{width}}    - {r}")
    s = report.summary()
    lines += [
        "",
        f"Cases fully right:   {s['cases_correct']}/{s['cases']} ({_pct(s['case_accuracy'])})",
        f"Votes found:         {s['votes_matched']} of {s['votes_expected']} expected,"
        f" {s['votes_predicted']} predicted: precision {_pct(s['vote_precision'])},"
        f" recall {_pct(s['vote_recall'])}, F1 {_pct(s['vote_f1'])}",
        f"Stated counts exact: {_pct(s['counts_exact'])} of matched votes",
        f"Ballots (name+vote): precision {_pct(s['ballot_precision'])},"
        f" recall {_pct(s['ballot_recall'])}, F1 {_pct(s['ballot_f1'])}",
        f"Yes/no meaning:      {_pct(s['meaning_accuracy'])} where labelled",
        f"Validation:          {s['passed_checks']} of {s['votes_predicted']} predicted votes"
        f" pass the checks ({_pct(s['pass_rate'])})",
        f"  wrong but passed:  {s['false_valid']}  (these would be published)",
        f"  right but flagged: {s['false_alarm']}  (these would wait for review)",
        f"Backend calls:       {s['calls']} ({s['cached']} from cache, {s['seconds']} s)",
    ]
    return "\n".join(lines)


def run(
    cases: list[Case],
    backend: Backend,
    *,
    cache: ReplyCache | None = None,
    max_chars: int = ev.DEFAULT_MAX_CHARS,
    progress=None,
) -> Report:
    cache = cache or ReplyCache(None)
    scores = []
    for n, case in enumerate(cases, 1):
        pred = predict(case, backend, cache, max_chars)
        scores.append(score_case(case, pred))
        if progress:
            progress(f"[{n}/{len(cases)}] {case.id}: {pred.status}, {len(pred.votes)} vote(s)")
    return Report(backend=backend.cache_id, cases=scores)


def run_stored(db: Connection, cases: list[Case]) -> Report:
    scores = []
    for case in cases:
        scores.append(score_case(case, stored_prediction(db, case)))
    return Report(backend="stored (database)", cases=scores)


# --- export: draft cases from the database --------------------------------------------


def _slug(text: str) -> str:
    text = text.casefold()
    for a, b in (("ä", "a"), ("ö", "o"), ("å", "a")):
        text = text.replace(a, b)
    return re.sub(r"[^a-z0-9]+", "-", text).strip("-")


def resolve_items(db: Connection, refs: list[str]) -> list[int]:
    """agenda_item ids for ids, item page URLs or CloudNC content ids."""
    out: list[int] = []
    for ref in refs:
        ref = ref.strip()
        rows = db.execute(
            "SELECT ai.id FROM agenda_item ai JOIN document d ON d.id = ai.document_id"
            " WHERE d.source_url = ? OR d.source_url LIKE ? OR d.source_url LIKE ?",
            (ref, f"%/content/{ref}/%", f"%({ref})%"),
        ).fetchall()
        if not rows and ref.isdigit():
            rows = db.execute("SELECT id FROM agenda_item WHERE id = ?", (int(ref),)).fetchall()
        if not rows:
            raise CaseError(f"no agenda item found for {ref!r}")
        out += [r[0] for r in rows]
    return out


def sample_items(db: Connection, n: int, seed: int = 0) -> list[int]:
    """``n`` vote-candidate items, spread over organisations, reproducibly."""
    rows = db.execute(
        "SELECT ai.id, o.slug FROM agenda_item ai JOIN meeting m ON m.id = ai.meeting_id"
        " JOIN body b ON b.id = m.body_id JOIN organisation o ON o.id = b.organisation_id"
        " WHERE ai.vote_candidate = 1 AND ai.source <> 'api' ORDER BY ai.id"
    ).fetchall()
    by_org: dict[str, list[int]] = {}
    for item_id, org in rows:
        by_org.setdefault(org, []).append(item_id)
    rng = random.Random(seed)
    for ids in by_org.values():
        rng.shuffle(ids)
    picked: list[int] = []
    while len(picked) < n and any(by_org.values()):
        for org in sorted(by_org):
            if by_org[org] and len(picked) < n:
                picked.append(by_org[org].pop())
    return picked


def export_item(
    db: Connection,
    item_id: int,
    out_root: Path,
    *,
    prefill: Backend | None = None,
    overwrite: bool = False,
) -> Path:
    """Write a draft case for one agenda item. ``expected`` is prefilled with the
    votes stored for the item, or with ``prefill``'s output when none are
    stored, so the reader corrects rather than types."""
    item = db.execute(
        "SELECT ai.*, m.held_on, b.name_fi AS body_name, o.slug AS org_slug,"
        " o.name_fi AS org_name, d.source_url"
        " FROM agenda_item ai JOIN meeting m ON m.id = ai.meeting_id"
        " JOIN body b ON b.id = m.body_id JOIN organisation o ON o.id = b.organisation_id"
        " JOIN document d ON d.id = ai.document_id WHERE ai.id = ?",
        (item_id,),
    ).fetchone()
    if not item:
        raise CaseError(f"no agenda_item {item_id}")
    case_id = _slug(f"{item['org_slug']}-{item['held_on']}-s{item['section_no']}")
    path = out_root / case_id
    if (path / "case.json").exists() and not overwrite:
        raise CaseError(f"{path} exists; pass --overwrite to replace it")
    path.mkdir(parents=True, exist_ok=True)
    (path / "item.txt").write_text(item_text.of(item))
    documents: list[dict[str, Any]] = [{"file": "item.txt", "url": item["source_url"]}]
    for n, (att_id, name, text) in enumerate(ev.attachment_texts(db, item), 1):
        url = db.execute("SELECT source_url FROM document WHERE id = ?", (att_id,)).fetchone()
        (path / f"att-{n}.txt").write_text(text)
        documents.append({"file": f"att-{n}.txt", "title": name, "url": url[0] if url else None})

    title = ev.item_title(item["section_no"], item["title"])
    stored = db.execute(
        "SELECT * FROM vote WHERE agenda_item_id = ? AND extracted_by <> 'source' ORDER BY seq",
        (item_id,),
    ).fetchall()
    if stored:
        votes = [_stored_vote(db, r) for r in stored]
        prefilled = f"database ({stored[0]['extracted_by']})"
    else:
        backend = prefill or RulesBackend()
        chunks, prompts = ev.make_prompts(
            ev.segments(item["text"], [(d.get("title", ""), (path / d["file"]).read_text())
                                       for d in documents[1:]]),
            title=title, body=item["body_name"], held_on=item["held_on"],
        )  # fmt: skip
        votes = []
        for chunk, prompt in zip(chunks, prompts, strict=True):
            try:
                reply = backend.complete(LLMRequest(prompt, chunk, title))
                votes += parse_output(reply.text)["votes"]
            except (BackendError, OutputError):
                continue
        prefilled = backend.cache_id
    case = {
        "id": case_id,
        "kind": "real",
        "source": {
            "organisation": item["org_name"],
            "body": item["body_name"],
            "held_on": item["held_on"],
            "title": title,
            "url": item["source_url"],
            "agenda_item_id": item_id,
        },
        "documents": documents,
        "label": {
            "status": "draft",
            "by": None,
            "on": None,
            "prefilled_from": prefilled,
            "notes": "Read the original document at source.url and correct expected.votes;"
            " then set status to verified, by and on.",
        },
        "expected": {"votes": votes},
    }
    (path / "case.json").write_text(json.dumps(case, ensure_ascii=False, indent=2) + "\n")
    return path
