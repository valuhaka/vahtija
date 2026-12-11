"""A small local web app for labelling gym cases: ``just gym label``.

It serves one page (``gym_label.html``) and a JSON API over the case
directory, on 127.0.0.1 only. The page shows a case's source text next to
its expected votes, prefilled by ``just gym export``, and the person
accepts or corrects them with the keyboard. Saving writes ``case.json`` in
the gym's own format (see eval/gym/README.md), checked with ``load_case``
first, so a case the app writes is a case the gym reads.

When a database is there (``just pipeline``), each ballot is matched to a
person of the case's organisation by name, as the pipeline links ballots
(pipeline/people.py), and the person's ``uuid`` goes in the ballot's
``person``. Without a database the app works the same, with no people.

API (all JSON):

    GET  /api/cases               every case: id, title, kind, status, votes
    GET  /api/cases/<id>          the case, its document texts, checks and people
    PUT  /api/cases/<id>          save {"label": {...}, "expected": {"votes": [...]}}
    POST /api/cases/<id>/check    the checks for unsaved votes, nothing written
    POST /api/export              {"items": [...], "sample": N}: new draft cases
"""

from __future__ import annotations

import datetime as dt
import json
import logging
import threading
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, HTTPServer
from importlib import resources
from pathlib import Path
from typing import Any
from urllib.parse import unquote

from . import db as dbmod
from . import extract_votes, gym, people
from .vote_schema import check_vote

log = logging.getLogger(__name__)

DEFAULT_PORT = 8765


class Labeller:
    """The app's state: where the cases are, and a database if there is one."""

    def __init__(self, cases: Path, data_dir: Path, *, use_db: bool = True):
        self.cases = Path(cases)
        self.data_dir = Path(data_dir)
        self.use_db = use_db and dbmod.exists(self.data_dir)
        self.lock = threading.Lock()

    # --- database ------------------------------------------------------------------

    def _db(self):
        if not self.use_db:
            return None
        try:
            db = dbmod.connect(self.data_dir, migrate=False)
            extract_votes.ensure_schema(db)
            return db
        except Exception as e:  # a broken or locked database must not stop labelling
            log.warning("database not available: %s", e)
            return None

    def people(self, case: gym.Case, names: list[str] = ()) -> tuple[list[dict], dict[str, str]]:
        """The people of the case's organisation (who a ballot may name), and
        the uuid each of ``names`` matches by name, where one person fits."""
        item_id = case.source.get("agenda_item_id")
        db = self._db() if item_id is not None else None
        if db is None:
            return [], {}
        try:
            org = db.execute(
                "SELECT o.id, o.slug FROM agenda_item ai JOIN meeting m ON m.id = ai.meeting_id"
                " JOIN body b ON b.id = m.body_id JOIN organisation o ON o.id = b.organisation_id"
                " WHERE ai.id = ?",
                (item_id,),
            ).fetchone()
            if not org:
                return [], {}
            scope = people.load_scope(db, org[0], org[1])
            ids = sorted(scope.candidates)
            if not ids:
                return [], {}
            marks = ",".join("?" * len(ids))
            rows = db.execute(
                "SELECT p.id, p.uuid, p.display_name, pa.slug AS party FROM person p"
                " LEFT JOIN current_party c ON c.person_id = p.id"
                f" LEFT JOIN party pa ON pa.id = c.party_id WHERE p.id IN ({marks})"
                " ORDER BY p.sort_key",
                ids,
            ).fetchall()
        finally:
            db.close()
        uuid_of = {r["id"]: r["uuid"] for r in rows}
        matches = {}
        for name in names:
            found = scope.match(name)
            if found and found[0] in uuid_of:
                matches[name] = uuid_of[found[0]]
        found_people = [
            {"uuid": r["uuid"], "name": r["display_name"], "party": r["party"]} for r in rows
        ]
        return found_people, matches

    # --- cases ---------------------------------------------------------------------

    def list_cases(self) -> dict[str, Any]:
        cases, problems = gym.load_cases(self.cases, drafts=True)
        return {
            "cases": [
                {
                    "id": c.id,
                    "title": c.title,
                    "kind": c.kind,
                    "status": c.label.get("status"),
                    "by": c.label.get("by"),
                    "organisation": c.source.get("organisation"),
                    "body": c.source.get("body"),
                    "held_on": c.source.get("held_on"),
                    "votes": len(c.expected),
                }
                for c in cases
            ],
            "problems": problems,
            "database": self.use_db,
        }

    def _case(self, case_id: str) -> gym.Case:
        path = self.cases / case_id
        if "/" in case_id or case_id.startswith(".") or not path.is_dir():
            raise KeyError(case_id)
        return gym.load_case(path)

    def get_case(self, case_id: str) -> dict[str, Any]:
        case = self._case(case_id)
        docs = [{**d, "text": (case.path / d["file"]).read_text()} for d in case.documents]
        found, matches = self.people(case, _names(case.labelled))
        return {
            "case": gym.case_json(case),
            "documents": docs,
            "checks": gym.expected_problems(case),
            "people": found,
            "matches": matches,
        }

    def check(self, case_id: str, votes: list[dict[str, Any]]) -> dict[str, Any]:
        """The checks for unsaved votes, and person matches for their names."""
        case = self._case(case_id)
        text = "\n\n".join([case.item_text()] + [t for _, t in case.attachments()])
        out = []
        for v in votes:
            try:
                out.append(check_vote(v, text))
            except (KeyError, TypeError) as e:
                out.append([f"malformed: {e}"])
        _, matches = self.people(case, _names(votes))
        return {"checks": out, "matches": matches}

    def save(self, case_id: str, body: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            case = self._case(case_id)
            data = gym.case_json(case)
            label = {**case.label, **(body.get("label") or {})}
            if label.get("status") == "verified":
                if not (label.get("by") or "").strip():
                    raise gym.CaseError("verified needs your initials in label.by")
                label["on"] = label.get("on") or dt.date.today().isoformat()
            data["label"] = label
            if "expected" in body:
                data["expected"] = {"votes": [_clean_vote(v) for v in body["expected"]["votes"]]}
            saved = gym.write_case(case.path, data)
        return {"case": gym.case_json(saved), "checks": gym.expected_problems(saved)}

    def export(self, items: list[str], sample: int | None) -> dict[str, Any]:
        db = self._db()
        if db is None:
            raise gym.CaseError("no database: run `just pipeline` first")
        written, skipped = [], []
        try:
            ids = gym.resolve_items(db, items) if items else []
            if sample:
                have = {c.source.get("agenda_item_id") for c in gym.load_cases(
                    self.cases, drafts=True)[0]}  # fmt: skip
                pool = gym.sample_items(db, sample + len(have), seed=len(have))
                ids += [i for i in pool if i not in have and i not in ids][:sample]
            for item_id in ids:
                try:
                    written.append(gym.export_item(db, item_id, self.cases).name)
                except gym.CaseError as e:
                    skipped.append(str(e))
        finally:
            db.close()
        return {"written": written, "skipped": skipped}


def _names(votes: list[dict[str, Any]]) -> list[str]:
    return sorted({b.get("name") or "" for v in votes for b in v.get("ballots") or []} - {""})


def _clean_vote(v: dict[str, Any]) -> dict[str, Any]:
    """A vote from the page in the case format: known keys, trimmed text."""

    def text(x):
        return x.strip() if isinstance(x, str) else x

    def count(x):
        return None if x in (None, "") else int(x)

    return {
        "question": text(v.get("question")) or "",
        "yes_means": text(v.get("yes_means")) or None,
        "no_means": text(v.get("no_means")) or None,
        "stated_counts": {c: count((v.get("stated_counts") or {}).get(c))
                          for c in ("yes", "no", "blank", "absent")},
        "ballots": [
            {"name": text(b.get("name")) or "", "choice": b.get("choice"),
             "person": b.get("person") or None}
            for b in v.get("ballots") or []
        ],
        "source_quote": text(v.get("source_quote")) or "",
    }  # fmt: skip


# --- HTTP ---------------------------------------------------------------------------


def page() -> bytes:
    return resources.files("pipeline").joinpath("gym_label.html").read_bytes()


def make_handler(app: Labeller):
    class Handler(BaseHTTPRequestHandler):
        server_version = "vahti-gym-label"

        def log_message(self, fmt, *args):  # quieter than the default
            log.info("%s %s", self.address_string(), fmt % args)

        def _send(self, status: int, body: bytes, ctype: str) -> None:
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _json(self, status: int, data: Any) -> None:
            body = json.dumps(data, ensure_ascii=False).encode()
            self._send(status, body, "application/json; charset=utf-8")

        def _body(self) -> Any:
            n = int(self.headers.get("Content-Length") or 0)
            return json.loads(self.rfile.read(n) or b"{}")

        def _route(self, method: str) -> None:
            path = unquote(self.path.split("?", 1)[0]).rstrip("/") or "/"
            parts = path.strip("/").split("/")
            try:
                if method == "GET" and path == "/":
                    return self._send(200, page(), "text/html; charset=utf-8")
                if parts[:2] != ["api", "cases"] and path != "/api/export":
                    return self._json(404, {"error": "not found"})
                # Writes must come from the page itself, not another site.
                if method != "GET" and self.headers.get("X-Gym-Label") != "1":
                    return self._json(403, {"error": "missing X-Gym-Label header"})
                if path == "/api/export" and method == "POST":
                    b = self._body()
                    return self._json(200, app.export(b.get("items") or [], b.get("sample")))
                if len(parts) == 2 and method == "GET":
                    return self._json(200, app.list_cases())
                if len(parts) == 3 and method == "GET":
                    return self._json(200, app.get_case(parts[2]))
                if len(parts) == 3 and method == "PUT":
                    return self._json(200, app.save(parts[2], self._body()))
                if len(parts) == 4 and parts[3] == "check" and method == "POST":
                    return self._json(200, app.check(parts[2], self._body()["votes"]))
                return self._json(405, {"error": "method not allowed"})
            except KeyError as e:
                return self._json(404, {"error": f"no case {e}"})
            except (gym.CaseError, ValueError) as e:
                return self._json(HTTPStatus.UNPROCESSABLE_ENTITY, {"error": str(e)})

        def do_GET(self):
            self._route("GET")

        def do_PUT(self):
            self._route("PUT")

        def do_POST(self):
            self._route("POST")

    return Handler


def serve(
    cases: Path,
    data_dir: Path,
    *,
    host: str = "127.0.0.1",
    port: int = DEFAULT_PORT,
    open_browser: bool = True,
    use_db: bool = True,
) -> None:
    app = Labeller(cases, data_dir, use_db=use_db)
    server = HTTPServer((host, port), make_handler(app))
    url = f"http://{host}:{server.server_address[1]}/"
    where = dbmod.describe(data_dir) if app.use_db else "no database (people are not matched)"
    print(f"Gym labelling at {url}\n  cases: {cases}\n  people from: {where}\nCtrl-C stops it.")
    if open_browser:
        threading.Timer(0.3, webbrowser.open, (url,)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print()
    finally:
        server.server_close()
