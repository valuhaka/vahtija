"""Build step 3: vote extraction, offline.

The step 2 fixture store (test_step2.store) is processed first, so the
candidates are the same items step 2 flags: § 104 (``JAA 52, EI 27`` on the
item page), § 105 (a vote list attachment) and § 106 (``äänin 50-29`` in the
minutes PDF). Agent CLIs are replaced by small scripts on a temporary PATH.
"""

import json
import stat
import sys
import textwrap

import pytest
from test_step2 import store  # noqa: F401  (pytest fixture)

from pipeline import extract_votes, item_text, llm_backends
from pipeline.explain import explain
from pipeline.llm_backends import (
    BackendError,
    CLIBackend,
    LLMReply,
    LLMRequest,
    RulesBackend,
    _claude_result,
    make_backend,
)
from pipeline.process import main as process_main
from pipeline.status import summary
from pipeline.vote_schema import OutputError, check_vote, parse_output
from pipeline.votes_cli import main as votes_main


def vote(**kw):
    base = {
        "question": "Investointisuunnitelma",
        "yes_means": "pohjaehdotus",
        "no_means": "Virtasen ehdotus",
        "stated_counts": {"yes": 2, "no": 1, "blank": None, "absent": None},
        "ballots": [
            {"name": "Virtanen Matti", "choice": "yes"},
            {"name": "Korhonen Liisa", "choice": "yes"},
            {"name": "Nieminen Pekka", "choice": "no"},
        ],
        "source_quote": "JAA 2, EI 1.",
    }
    base.update(kw)
    return base


SOURCE = "Asiasta äänestettiin.\nJAA 2,  EI 1.\nVirtanen Matti\tJAA"


# --- contract and checks --------------------------------------------------------


def test_check_vote_passes_and_ignores_whitespace():
    assert check_vote(vote(), SOURCE) == []


def test_check_vote_rules():
    counts = {"yes": 3, "no": 1, "blank": 0, "absent": None}
    assert check_vote(vote(stated_counts=counts), SOURCE) == [
        "count_mismatch: yes stated 3, ballots tally 2"
    ]
    assert check_vote(vote(source_quote="JAA 3, EI 1."), SOURCE) == ["quote_not_found"]
    assert check_vote(vote(source_quote="  "), SOURCE) == ["quote_missing"]
    dup = vote(ballots=[{"name": "Virtanen  Matti", "choice": "yes"},
                        {"name": "virtanen matti", "choice": "yes"},
                        {"name": "Nieminen", "choice": "no"}])  # fmt: skip
    assert check_vote(dup, SOURCE) == ["duplicate_name: virtanen matti"]
    empty = vote(stated_counts=dict.fromkeys(("yes", "no", "blank", "absent")), ballots=[])
    assert check_vote(empty, SOURCE) == ["no_result: neither yes/no counts nor ballots"]
    # Counts without ballots are fine: nothing to tally against.
    assert check_vote(vote(ballots=[]), SOURCE) == []


def test_parse_output():
    good = json.dumps({"votes": [vote()]})
    assert parse_output(good)["votes"][0]["question"] == "Investointisuunnitelma"
    assert parse_output(f"```json\n{good}\n```")["votes"]
    assert parse_output('{"votes": []}') == {"votes": []}
    with pytest.raises(OutputError, match="not JSON"):
        parse_output("Here are the votes: none")
    with pytest.raises(OutputError, match="schema: votes/0/ballots/0/choice"):
        parse_output(json.dumps({"votes": [vote(ballots=[{"name": "A", "choice": "maybe"}])]}))
    with pytest.raises(OutputError, match="schema"):
        parse_output(json.dumps({"votes": [{**vote(), "extra": 1}]}))


# --- rules backend --------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "counts"),
    [
        ("Puheenjohtaja totesi. JAA 52, EI 27, tyhjiä 0, poissa 0.", (52, 27, 0, 0)),
        ("Aluevaltuusto hyväksyi ehdotuksen äänin 50-29.", (50, 29, None, None)),
        ("Fullmäktige godkände förslaget med 50 röster mot 29.", (50, 29, None, None)),
        ("Omröstning: JA 40, NEJ 30, blanka 2", (40, 30, 2, None)),
    ],
)
def test_rules_counts(text, counts):
    (v,) = RulesBackend().extract(text, "§ 1 Testi")["votes"]
    c = v["stated_counts"]
    assert (c["yes"], c["no"], c["blank"], c["absent"]) == counts
    assert v["source_quote"] in text and check_vote(v, text) == []


def test_rules_roll_call_and_none():
    text = "Äänestysluettelo\nNimi\tÄäni\nVirtanen Matti\tJAA\nKorhonen Liisa\tEI\nJAA 1, EI 1"
    (v,) = RulesBackend().extract(text)["votes"]
    assert v["ballots"] == [
        {"name": "Virtanen Matti", "choice": "yes"},
        {"name": "Korhonen Liisa", "choice": "no"},
    ]
    assert check_vote(v, text) == []
    assert RulesBackend().extract("Hyväksyttiin yksimielisesti.") == {"votes": []}


# --- the step on a store --------------------------------------------------------


@pytest.fixture
def processed(store):  # noqa: F811
    tmp_path, index = store
    assert process_main(["--data-dir", str(tmp_path), "all"]) == 0
    extract_votes.ensure_schema(index.db)
    return tmp_path, index


class Scripted:
    """A backend that returns canned replies and counts calls."""

    name = "scripted"
    model = "m1"

    def __init__(self, reply):
        self.reply = reply
        self.calls = []

    @property
    def cache_id(self):
        return f"scripted:{self.model}"

    def check(self):
        return []

    def complete(self, request):
        self.calls.append(request)
        if isinstance(self.reply, Exception):
            raise self.reply
        out = self.reply(request) if callable(self.reply) else self.reply
        return LLMReply(out, 0.01)


def statuses(db):
    return dict(
        db.execute(
            "SELECT ai.section_no, ve.status FROM vote_extraction ve"
            " JOIN agenda_item ai ON ai.id = ve.agenda_item_id"
        ).fetchall()
    )


def test_rules_run_records_votes_with_provenance(processed):
    _, index = processed
    db = index.db
    stats = extract_votes.run(db, RulesBackend())
    assert stats.queued == 3 and stats.calls == 3
    assert statuses(db) == {"104": "ok", "105": "ok", "106": "ok"}
    rows = db.execute(
        "SELECT ai.section_no, v.stated_yes, v.stated_no, v.stated_blank, v.source_quote,"
        " v.status, v.extracted_by, ve.prompt_version"
        " FROM vote v JOIN agenda_item ai ON ai.id = v.agenda_item_id"
        " JOIN vote_extraction ve ON ve.agenda_item_id = ai.id"
        " ORDER BY CAST(ai.section_no AS INTEGER)"
    ).fetchall()
    assert [tuple(r) for r in rows] == [
        ("104", 52, 27, 0, "Puheenjohtaja totesi, että asiasta on äänestettävä. JAA 52, EI 27,"
         " tyhjiä 0, poissa 0.", "valid", "rules", "votes-v4"),
        ("105", None, None, None, "Virtanen JAA", "valid", "rules", "votes-v4"),
        ("106", 50, 29, None, "Aluevaltuusto hyväksyi ehdotuksen äänin 50-29.", "valid", "rules",
         "votes-v4"),
    ]  # fmt: skip
    # § 105's input includes its vote-list attachment, and records which documents went in.
    ve = db.execute(
        "SELECT ve.input_document_ids, ve.input_chars FROM vote_extraction ve"
        " JOIN agenda_item ai ON ai.id = ve.agenda_item_id WHERE ai.section_no = '105'"
    ).fetchone()
    assert len(json.loads(ve[0])) == 2 and ve[1] > 0

    # Re-running finds nothing to do; --force answers from the cache.
    assert extract_votes.run(db, RulesBackend()).queued == 0
    again = extract_votes.run(db, RulesBackend(), force=True)
    assert again.queued == 3 and again.calls == 0 and again.cached == 3
    assert statuses(db) == {"104": "ok", "105": "ok", "106": "ok"}
    assert "Vote extraction" in summary(processed[0] / "vahti.sqlite")


def test_validation_failures_go_to_review(processed):
    db = processed[1].db

    def reply(req):
        if "JAA 52" not in req.source_text:
            return '{"votes": []}'
        bad = vote(source_quote="JAA 52, EI 27, tyhjiä 0, poissa 0.",
                   stated_counts={"yes": 52, "no": 27, "blank": 0, "absent": 0})  # fmt: skip
        return json.dumps({"votes": [bad]})

    backend = Scripted(reply)
    extract_votes.run(db, backend)
    assert statuses(db)["104"] == "needs_review"
    status, problems, n = db.execute(
        "SELECT v.status, v.problems, (SELECT count(*) FROM ballot b WHERE b.vote_id = v.id)"
        " FROM vote v"
    ).fetchone()
    assert status == "needs_review" and n == 3
    assert "count_mismatch: yes stated 52, ballots tally 2" in json.loads(problems)
    assert db.execute("SELECT count(*) FROM ballot").fetchone()[0] == 3
    assert extract_votes.list_votes(db, "needs_review")[0].startswith("2025-11-03 § 104")


def test_legacy_extracted_vote_tables_move_into_vote(processed):
    """Databases from the first version of step 3 had their own vote tables."""
    db = processed[1].db
    item = db.execute("SELECT id FROM agenda_item WHERE section_no = '104'").fetchone()[0]
    db.executescript(
        "CREATE TABLE extracted_vote (id INTEGER PRIMARY KEY, agenda_item_id INTEGER,"
        " seq INTEGER, question TEXT, yes_means TEXT, no_means TEXT, stated_yes INTEGER,"
        " stated_no INTEGER, stated_blank INTEGER, stated_absent INTEGER,"
        " ballot_count INTEGER, source_quote TEXT, status TEXT, problems TEXT,"
        " backend TEXT, model TEXT, prompt_version TEXT, cache_key TEXT, extracted_at TEXT);"
        " CREATE TABLE extracted_ballot (vote_id INTEGER, ordinal INTEGER, name TEXT,"
        " choice TEXT);"
    )
    db.execute(
        "INSERT INTO extracted_vote VALUES (7, ?, 1, 'Q', 'A', 'B', 2, 1, NULL, NULL, 3,"
        " 'JAA 2, EI 1.', 'needs_review', '[\"quote_not_found\"]', 'codex', NULL,"
        " 'votes-v3', 'k', 'now')",
        (item,),
    )
    db.executemany(
        "INSERT INTO extracted_ballot VALUES (7, ?, ?, ?)",
        [(1, "Virtanen Matti", "yes"), (2, "Korhonen Liisa", "yes"), (3, "Nieminen", "no")],
    )
    db.commit()
    extract_votes.ensure_schema(db)
    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    assert "extracted_vote" not in tables and "extracted_ballot" not in tables
    row = db.execute(
        "SELECT question, stated_yes, status, problems, extracted_by FROM vote"
        " WHERE agenda_item_id = ?",
        (item,),
    ).fetchone()
    assert tuple(row) == ("Q", 2, "needs_review", '["quote_not_found"]', "codex")
    # Rosters keep voters sorted by name (pipeline/rosters.py), not in source order.
    names = [r[0] for r in db.execute("SELECT name FROM ballot ORDER BY position")]
    assert names == ["Korhonen Liisa", "Nieminen", "Virtanen Matti"]
    assert extract_votes.list_votes(db)[0].startswith("2025-11-03 § 104")


def test_bad_output_and_errors_are_not_cached_and_can_be_redone(processed):
    db = processed[1].db
    garbage = Scripted("I could not find any votes.")
    extract_votes.run(db, garbage)
    assert set(statuses(db).values()) == {"invalid_output"}
    assert db.execute("SELECT count(*) FROM llm_cache").fetchone()[0] == 0

    failing = Scripted(BackendError("exit 1: rate limited"))
    assert extract_votes.run(db, failing).queued == 0  # nothing new without --redo
    extract_votes.run(db, failing, redo=["invalid_output"])
    assert len(failing.calls) == 3 and set(statuses(db).values()) == {"error"}

    good = Scripted('{"votes": []}')
    extract_votes.run(db, good, redo=["error"])
    assert len(good.calls) == 3 and set(statuses(db).values()) == {"no_votes"}


def test_cache_is_per_backend_and_model(processed):
    db = processed[1].db
    a = Scripted('{"votes": []}')
    extract_votes.run(db, a)
    extract_votes.run(db, a, force=True)
    assert len(a.calls) == 3  # second run was all cache
    b = Scripted('{"votes": []}')
    b.model = "m2"
    extract_votes.run(db, b, force=True)
    assert len(b.calls) == 3


def test_changed_input_is_requeued(processed):
    db = processed[1].db
    extract_votes.run(db, RulesBackend())
    row = db.execute("SELECT text, text_z FROM agenda_item WHERE section_no = '106'").fetchone()
    db.execute(
        "UPDATE agenda_item SET text = ?, text_z = ? WHERE section_no = '106'",
        item_text.columns(item_text.of(row) + " Lisäys."),
    )
    db.commit()
    items = extract_votes.queue(db)
    assert [i.section_no for i in items] == ["106"]


def test_dry_run_writes_nothing(processed, tmp_path):
    db = processed[1].db
    backend = Scripted('{"votes": []}')
    stats = extract_votes.run(db, backend, dry_run=True, dump_prompts=tmp_path / "prompts")
    assert stats.calls == 3 and stats.chars_to_send > 0 and backend.calls == []
    assert db.execute("SELECT count(*) FROM vote_extraction").fetchone()[0] == 0
    prompts = sorted((tmp_path / "prompts").iterdir())
    assert len(prompts) == 3 and "<<<TEXT" in prompts[0].read_text()

    extract_votes.run(db, backend)
    dry = extract_votes.run(db, backend, dry_run=True, force=True)
    assert dry.calls == 0 and dry.cached == 3


RULES_TEXT = "Hallintosääntö\n" + "\n".join(
    f"{n} § Puheenjohtajan on tehtävä äänestysesitys. Äänestys toimitetaan avoimesti."
    for n in range(1, 4000)
)
VOTE_PARA = (
    "Kokouskäsittely\nVirtanen ehdotti muutosta. Puheenjohtaja totesi, että on äänestettävä.\n"
    "Suoritetussa äänestyksessä annettiin 50 jaa-ääntä ja 29 ei-ääntä. JAA 50, EI 29.\n"
)


def test_excerpt_keeps_head_and_vote_and_drops_the_rest():
    text = RULES_TEXT[:150_000] + "\n" + VOTE_PARA + RULES_TEXT[150_000:]
    pieces = extract_votes.excerpt(text)
    joined = "\n".join(pieces)
    assert len(text) > 250_000 and len(joined) < 12_000
    assert pieces[0].startswith("Hallintosääntö")
    assert "JAA 50, EI 29." in joined and "Virtanen ehdotti" in joined
    assert extract_votes.excerpt("lyhyt teksti") == ["lyhyt teksti"]
    # No vote wording at all (flagged through an attachment): head and tail.
    plain = extract_votes.excerpt(RULES_TEXT)
    assert len(plain) == 2 and plain[1].endswith("avoimesti.")


def test_long_item_is_cut_and_split_not_skipped(processed):
    db = processed[1].db
    long_text = (
        RULES_TEXT[:150_000]
        + "\n"
        + VOTE_PARA
        + RULES_TEXT[150_000:]
        + "\n"
        + (
            "Toinen äänestys: aluevaltuusto hyväksyi ehdotuksen äänin 40-39.\n"
            + RULES_TEXT[:60_000]
        )
    )
    db.execute(
        "UPDATE agenda_item SET text = ?, text_z = ? WHERE section_no = '104'",
        item_text.columns(long_text),
    )
    db.commit()
    (inp,) = [i for i in extract_votes.queue(db, max_chars=6_000) if i.section_no == "104"]
    assert len(inp.prompts) > 1 and all(len(c) <= 6_000 for c in inp.chunks)
    assert "part 1" in inp.prompts[0] and "JAA 50, EI 29." in inp.text

    backend = RulesBackend()
    stats = extract_votes.run(db, backend, max_chars=6_000, item_ids=[inp.item_id])
    assert stats.calls == len(inp.prompts)
    rows = db.execute(
        "SELECT v.stated_yes, v.stated_no, v.status FROM vote v"
        " WHERE v.agenda_item_id = ? ORDER BY v.seq",
        (inp.item_id,),
    ).fetchall()
    assert [tuple(r) for r in rows] == [(50, 29, "valid"), (40, 39, "valid")]
    keys = json.loads(
        db.execute(
            "SELECT cache_key FROM vote_extraction WHERE agenda_item_id = ?", (inp.item_id,)
        ).fetchone()[0]
    )
    assert len(keys) == len(inp.prompts)


def test_old_too_long_and_no_votes_rows_are_requeued(processed):
    db = processed[1].db
    extract_votes.run(db, RulesBackend())
    db.execute("UPDATE vote_extraction SET status = 'too_long', prompt_version = 'votes-v1'")
    db.commit()
    assert len(extract_votes.queue(db)) == 3  # older prompt version: all queued again
    extract_votes.run(db, RulesBackend())
    assert extract_votes.queue(db) == []
    assert len(extract_votes.queue(db, redo=["no_votes", "ok"])) == 3
    assert len(extract_votes.queue(db, redo=["all"])) == 3


def test_duplicate_votes_across_parts_count_once(processed):
    db = processed[1].db
    v = vote(source_quote="JAA 52, EI 27, tyhjiä 0, poissa 0.", ballots=[],
             stated_counts={"yes": 52, "no": 27, "blank": 0, "absent": 0})  # fmt: skip
    backend = Scripted(json.dumps({"votes": [v, v]}))
    extract_votes.run(db, backend)
    assert statuses(db)["104"] == "ok"
    n = db.execute(
        "SELECT count(*) FROM vote v JOIN agenda_item ai ON ai.id = v.agenda_item_id"
        " WHERE ai.section_no = '104'"
    ).fetchone()[0]
    assert n == 1


def test_cli(processed, capsys):
    tmp_path, _ = processed
    args = ["--data-dir", str(tmp_path)]
    assert votes_main([*args, "extract", "--backend", "rules", "--dry-run"]) == 0
    assert "3 would call the backend" in capsys.readouterr().out
    assert votes_main([*args, "extract", "--backend", "rules", "-q"]) == 0
    assert "3 backend calls" in capsys.readouterr().out
    assert votes_main([*args, "list"]) == 0
    out = capsys.readouterr().out
    assert "§ 104" in out and "52/27/0/0" in out and "50/29/–/–" in out


# --- agent CLI backends, with stand-in executables --------------------------------


def install(bin_dir, name, body):
    bin_dir.mkdir(exist_ok=True)
    path = bin_dir / name
    path.write_text(f"#!{sys.executable}\n" + textwrap.dedent(body))
    path.chmod(path.stat().st_mode | stat.S_IEXEC)
    return path


FAKE_CODEX = """
    import json, os, sys
    args = sys.argv[1:]
    if args[:2] == ["login", "status"]:
        print(os.environ.get("FAKE_LOGIN", "Logged in using ChatGPT"))
        sys.exit(0)
    assert args[0] == "exec" and args[-1] == "-", args
    prompt = sys.stdin.read()
    out = args[args.index("--output-last-message") + 1]
    schema = json.load(open(args[args.index("--output-schema") + 1]))
    log = {"argv": args, "api_key": "OPENAI_API_KEY" in os.environ,
           "schema_keys": sorted(schema), "has_text": "<<<TEXT" in prompt,
           "cwd_empty": os.listdir(".") == []}
    open(os.environ["FAKE_LOG"], "w").write(json.dumps(log))
    open(out, "w").write(json.dumps({"votes": []}))
"""


@pytest.fixture
def fake_codex(tmp_path, monkeypatch):
    path = install(tmp_path / "bin", "codex", FAKE_CODEX)
    monkeypatch.setenv("VAHTI_CODEX_BIN", str(path))
    monkeypatch.setenv("FAKE_LOG", str(tmp_path / "codex.json"))
    monkeypatch.setenv("OPENAI_API_KEY", "sk-should-not-be-passed")
    return tmp_path / "codex.json"


def test_codex_backend(fake_codex):
    backend = make_backend("codex", model="gpt-test", extra_args=["-c", "x=1"])
    assert backend.check() == []
    reply = backend.complete(LLMRequest("prompt <<<TEXT x TEXT>>>", "x"))
    assert json.loads(reply.text) == {"votes": []}
    log = json.loads(fake_codex.read_text())
    argv = log["argv"]
    for flag in ("--ephemeral", "--skip-git-repo-check", "--output-schema"):
        assert flag in argv
    assert argv[argv.index("--sandbox") + 1] == "read-only"
    assert argv[argv.index("--model") + 1] == "gpt-test"
    assert argv[-3:] == ["-c", "x=1", "-"]
    assert log["api_key"] is False  # stripped: runs on the ChatGPT login
    assert log["schema_keys"] == [
        "additionalProperties",
        "description",
        "properties",
        "required",
        "type",
    ]
    assert log["has_text"] and log["cwd_empty"]
    assert backend.cache_id == "codex:gpt-test"


def test_codex_api_key_login_is_refused(fake_codex, monkeypatch):
    monkeypatch.setenv("FAKE_LOGIN", "Logged in using an API key - sk-proj-***")
    (problem,) = make_backend("codex").check()
    assert "API key" in problem
    assert make_backend("codex", allow_api_key=True).check() == []
    monkeypatch.setenv("FAKE_LOGIN", "Not logged in")
    assert "codex login" in make_backend("codex").check()[0]


def test_codex_via_cli_and_failures(processed, fake_codex, tmp_path, capsys):
    data = processed[0]
    assert votes_main(["--data-dir", str(data), "check"]) == 0
    assert votes_main(["--data-dir", str(data), "extract", "-q"]) == 0
    assert "3 backend calls" in capsys.readouterr().out

    install(tmp_path / "bin", "codex", "import sys; sys.stderr.write('boom'); sys.exit(2)")
    with pytest.raises(BackendError, match="exit 2: boom"):
        make_backend("codex").complete(LLMRequest("p", "t"))
    slow = install(tmp_path / "bin", "slow", "import time; time.sleep(5)")
    with pytest.raises(BackendError, match="timed out"):
        CLIBackend(name="command", command=str(slow), timeout_s=0.2).complete(LLMRequest("p", "t"))


def test_command_backend_stdout_and_file(tmp_path):
    echo = install(tmp_path / "bin", "echo-votes", """
        import sys
        sys.stdin.read()
        print('{"votes": []}')
    """)  # fmt: skip
    b = make_backend("command", command=f"{echo} --schema {{schema}}")
    assert b.check() == []
    assert json.loads(b.complete(LLMRequest("p", "t")).text) == {"votes": []}
    to_file = install(tmp_path / "bin", "file-votes", """
        import sys
        open(sys.argv[1], "w").write('{"votes": []}')
    """)  # fmt: skip
    b = make_backend("command", command=f"{to_file} {{output}}")
    assert json.loads(b.complete(LLMRequest("p", "t")).text) == {"votes": []}
    assert make_backend("command").check() == ["the command backend needs --command"]


def test_claude_backend_parsing(tmp_path, monkeypatch):
    assert _claude_result(json.dumps({"structured_output": {"votes": []}, "result": ""})) == (
        '{"votes": []}'
    )
    assert _claude_result(json.dumps({"result": '{"votes": []}'})) == '{"votes": []}'
    with pytest.raises(BackendError, match="claude: overloaded"):
        _claude_result(json.dumps({"is_error": True, "result": "overloaded"}))
    fake = install(tmp_path / "bin", "claude", """
        import json, os, sys
        sys.stdin.read()
        a = sys.argv[1:]
        assert a[0] == "-p" and a[a.index("--tools") + 1] == ""
        json.loads(a[a.index("--json-schema") + 1])
        assert "ANTHROPIC_API_KEY" not in os.environ
        print(json.dumps({"type": "result", "structured_output": {"votes": []}}))
    """)  # fmt: skip
    monkeypatch.setenv("VAHTI_CLAUDE_BIN", str(fake))
    monkeypatch.setenv("ANTHROPIC_API_KEY", "x")
    assert make_backend("claude").complete(LLMRequest("p", "t")).text == '{"votes": []}'


def test_unknown_backend():
    with pytest.raises(ValueError, match="unknown backend"):
        make_backend("gpt")


# --- diagnostics ------------------------------------------------------------------


def test_empty_run_says_why(processed, capsys):
    tmp_path, index = processed
    args = ["--data-dir", str(tmp_path), "extract", "--backend", "rules", "-q"]
    assert votes_main(args) == 0
    assert "filter: 3 of 5 items may contain a vote" in capsys.readouterr().out
    assert votes_main(args) == 0
    out = capsys.readouterr().out
    assert "0 items" in out and "[prompt votes-v4]" in out
    assert "nothing queued: all 3 candidates were already extracted" in out
    assert "ok 3" in out


def test_extract_reruns_a_stale_filter(processed, capsys):
    tmp_path, index = processed
    index.db.execute("UPDATE agenda_item SET vote_candidate = 0")
    index.db.commit()
    assert extract_votes.skipped_report(index.db).startswith("none of 5 agenda items")
    assert votes_main(["--data-dir", str(tmp_path), "extract", "--backend", "rules", "-q"]) == 0
    assert "3 backend calls" in capsys.readouterr().out


def test_explain(processed, capsys):
    tmp_path, index = processed
    url = "https://pirha.cloudnc.fi/fi-FI/Toimielimet/Aluevaltuusto/Kokous_3112025/Otsikko(39450)"
    assert votes_main(["--data-dir", str(tmp_path), "explain", url]) == 0
    out = capsys.readouterr().out
    assert "/fi-FI/content/39450/14583" in out
    assert "§ 104" in out and "vote_candidate = 1" in out
    assert "| Puheenjohtaja totesi, että asiasta on äänestettävä. JAA 52" in out
    assert "raw HTML" in out and "dropped" not in out
    assert "vote_extraction: not run for this item" in out

    report = explain(index.db, tmp_path, "39451")  # § 105: the vote list is an attachment
    assert "Äänestys.docx" in report and "jaa/ei-luettelo" in report
    assert "Skannattu" not in report  # that attachment belongs to § 104
    assert "stale" not in report

    index.db.execute("UPDATE agenda_item SET vote_candidate = 0 WHERE section_no = '104'")
    index.db.commit()
    assert "stale: run `just process filter`" in explain(index.db, tmp_path, "39450")
    assert explain(index.db, tmp_path, "99999").startswith("Nothing stored")


# --- real CloudNC phrasing (from the Pirha council, shortened) ----------------------

COUNCIL_ITEM = """§ 33 Vastaus valtuustoaloitteeseen - kansainvälisen rekrytoinnin vastuullisuuden
404/2025
Aikaisempi käsittely
Aluehallitus, 16.2.2026
Valmistelija
Maria Tamminen
Perustelut
Aloite jätettiin 15.9.2025.
Päätös
Päätösehdotus hyväksyttiin.
Kokouskäsittely
Puheenjohtajan äänestysesitys: Hanhelan palautusehdotus JAA, asian käsittelyn jatkaminen EI.
Äänestyksessä annettiin: 3 JAA-ääntä ja 10 EI-ääntä. Asian käsittelyä jatkettiin.
Äänestystulokset
Hanhelan palautusehdotusJAA, asian käsittelyn jatkaminen EI
Kyllä 3 kpl 23%
Milka Hanhela, Hanna Sareila, Petra Schulze-Steinen
Ei 10 kpl 77%
A1, A2, A3, A4, A5, A6, A7, A8, A9, A10
Perustelut
Asian esittelyteksti on aluehallituksen käsittelyssä 16.2.2026 § 67.
Päätös
Aluevaltuusto päätti palauttaa asian valmisteluun.
Kokouskäsittely
Puheenjohtajan äänestysesitys: Asian käsittelyn jatkaminen JAA, palauttaminen valmisteluun EI.
Äänestyksessä annettin 2 JAA-ääntä, 3 EI-ääntä ja 1 TYHJÄ-ääni. Asia palautettiin valmisteluun.
Puheenjohtajan äänestysesitys: Ponsi hyväksytään JAA, hylätään EI.
Äänestyksen tulos: 1 JAA-ääntä, 4 EI-ääntä ja 1 TYHJÄÄ-ääntä. Ponsi hylättiin.
Äänestystulokset
Asian käsittelyn jatkaminen JAA, palautetaan valmisteluun EI
Kyllä 2 kpl 33%
Sami Kymäläinen, Veijo Niemi
Ei 3 kpl 50%
Aino Halinen, Anna Moilanen, Milka Hanhela
Tyhjä 1 kpl 17%
Lassi Kaleva
Ponsi hyväksytään JAA, hylätään EI
Kyllä 1 kpl 17%
Veijo Niemi
Ei 4 kpl 67%
Aino Halinen, Anna Moilanen, Milka Hanhela, Sami Kymäläinen
Tyhjä 1 kpl 17%
Lassi Kaleva
Liitteet
Vastaus.pdf"""


def test_current_handling_drops_the_boards_earlier_vote():
    own = extract_votes.current_handling(COUNCIL_ITEM)
    assert own.startswith("§ 33 Vastaus")
    assert "3 JAA-ääntä" not in own and "Maria Tamminen" not in own
    assert own.split("\n")[1:3] == ["404/2025", "Perustelut"]
    assert "annettin 2 JAA-ääntä" in own
    plain = "§ 1 Otsikko\nPäätös\nHyväksyttiin."
    assert extract_votes.current_handling(plain) == plain


def test_rules_reads_cloudnc_votes_and_ballots():
    text = extract_votes.current_handling(COUNCIL_ITEM)
    votes = RulesBackend().extract(text, "§ 33")["votes"]
    got = [(v["stated_counts"]["yes"], v["stated_counts"]["no"], v["stated_counts"]["blank"],
            len(v["ballots"])) for v in votes]  # fmt: skip
    assert got == [(2, 3, 1, 6), (1, 4, 1, 6)]
    assert votes[0]["ballots"][0] == {"name": "Sami Kymäläinen", "choice": "yes"}
    assert {"name": "Lassi Kaleva", "choice": "blank"} in votes[1]["ballots"]
    assert all(check_vote(v, text) == [] for v in votes)


def test_filter_terms_for_cloudnc_phrasing():
    from pipeline.filter_votes import vote_terms

    terms = vote_terms(COUNCIL_ITEM)
    assert "äänestystulokset" in terms and "äänestyksen tulos: N" in terms
    assert vote_terms("Aluevaltuutettu (ei-äänivaltuutettu) ilmoitti sidonnaisuudet.") == []
    assert vote_terms("TALOUS JA 2026") == []


def test_ballot_names_lose_printed_roles():
    from pipeline.votes import Ballot, clean_ballot_name

    assert clean_ballot_name("puheenjohtaja Laiho") == "Laiho"
    assert clean_ballot_name("2. varapuheenjohtaja  Rehn-Kivi") == "Rehn-Kivi"
    assert clean_ballot_name("varajäsen Pulkkinen") == "Pulkkinen"
    assert clean_ballot_name("vice ordförande Ek") == "Ek"
    # A list heading read as part of the first name under it.
    assert clean_ballot_name("Varavaltuutetut Akinyemi") == "Akinyemi"
    assert clean_ballot_name("Valtuutetut Skaffari") == "Skaffari"
    assert clean_ballot_name("Jäsenet Laine") == "Laine"
    assert clean_ballot_name("Ledamöter Ek") == "Ek"
    # Names that only look like roles stay.
    assert clean_ballot_name("af Hällström") == "af Hällström"
    assert clean_ballot_name("Jäsenmaa") == "Jäsenmaa"
    assert clean_ballot_name("Puheenjohtaja") == "Puheenjohtaja"
    assert Ballot(name="valtuutettu Petri Siuro", choice="no").name == "Petri Siuro"


def test_combine_cleans_names_before_the_duplicate_check():
    vote = {
        "question": "q",
        "yes_means": None,
        "no_means": None,
        "stated_counts": {"yes": 2, "no": None, "blank": None, "absent": None},
        "source_quote": "2 JAA-ääntä",
        "ballots": [
            {"name": "puheenjohtaja Laiho", "choice": "yes"},
            {"name": "Laiho", "choice": "yes"},
        ],
    }
    [(v, problems, _)] = extract_votes.combine([(vote, "k")], "tulos 2 JAA-ääntä")
    assert v["ballots"][0]["name"] == "Laiho"
    assert "duplicate_name: Laiho" in problems


RESULT_LISTS = """Äänestys 1
Äänestyksen tulos: 3 JAA-ääntä, 2 EI-ääntä, 1 TYHJÄÄ
Äänestys 2
Äänestyksen tulos: 4 JAA-ääntä, 2 EI-ääntä
Äänestystulokset
Äänestys:Äänestys 1
JAA = pohjaehdotus
EI = Virtasen muutosehdotus
Jaa 3 kpl 50%
Aino Aalto, Eero Eskola, Iida Ilola
Ei 2 kpl 33%
Olli Ojala, Ulla Uusi
Tyhjä 1 kpl 17%
Matti Virtanen
Äänestys:Äänestys 2
Jaa 4 kpl 67%
Aino Aalto, Eero Eskola, Iida Ilola, Matti Virtanen
Ei 2 kpl 33%
Olli Ojala, Ulla Uusi
"""


def _model_vote(yes, no, blank, ballots):
    return {
        "question": "q", "yes_means": None, "no_means": None,
        "stated_counts": {"yes": yes, "no": no, "blank": blank, "absent": None},
        "source_quote": f"Äänestyksen tulos: {yes} JAA-ääntä",
        "ballots": [{"name": n, "choice": c, "person": p} for n, c, p in ballots],
    }  # fmt: skip


def test_combine_completes_ballots_the_model_left_out():
    # The model listed only the JAA voters of vote 1, and put a name under two
    # choices in vote 2; the lists in the text add up, so they are used.
    first = _model_vote(3, 2, 1, [("Aino Aalto", "yes", "p-aino"), ("Eero Eskola", "yes", None),
                                  ("Iida Ilola", "yes", None)])  # fmt: skip
    second = _model_vote(4, 2, None, [("Aino Aalto", "yes", None), ("Aino Aalto", "no", None)])
    second["source_quote"] = "Äänestyksen tulos: 4 JAA-ääntä, 2 EI-ääntä"
    first["source_quote"] = "Äänestyksen tulos: 3 JAA-ääntä, 2 EI-ääntä, 1 TYHJÄÄ"
    checked = extract_votes.combine([(first, "k"), (second, "k")], RESULT_LISTS, ["p-aino"])
    (v1, p1, _), (v2, p2, _) = checked
    assert p1 == [] and p2 == []
    assert [(b["name"], b["choice"]) for b in v1["ballots"]][3:] == [
        ("Olli Ojala", "no"), ("Ulla Uusi", "no"), ("Matti Virtanen", "blank"),
    ]  # fmt: skip
    assert v1["ballots"][0]["person"] == "p-aino"
    assert extract_votes._tally(v2["ballots"]) == {"yes": 4, "no": 2, "blank": 0}


def test_ballots_that_add_up_are_left_as_the_model_gave_them():
    vote = _model_vote(4, 2, None, [
        ("Aalto", "yes", None), ("Eskola", "yes", None), ("Ilola", "yes", None),
        ("Virtanen", "yes", None), ("Ojala", "no", None), ("Uusi", "no", None),
    ])  # fmt: skip
    assert not extract_votes.complete_ballots(vote, llm_backends.ballot_lists(RESULT_LISTS))
    assert vote["ballots"][0]["name"] == "Aalto"


def test_a_dash_under_an_empty_group_is_not_a_voter():
    text = (
        "Äänestyksessä annettiin 2 JAA-ääntä, 1 EI-ääntä ja 0 TYHJÄ-ääntä.\n"
        "Äänestystulokset\n"
        "Kyllä 2 kpl 67%\nAnna Moilanen, Veijo Niemi\n"
        "Ei 1 kpl 33%\nLassi Kaleva\n"
        "Tyhjä 0 kpl 0%\n-\n"
        "Poissa 0 kpl\n-\n"
    )
    votes = RulesBackend().extract(text, "§ 29")["votes"]
    assert [b["name"] for b in votes[0]["ballots"]] == [
        "Anna Moilanen",
        "Veijo Niemi",
        "Lassi Kaleva",
    ]
    model = {
        "question": "§ 29",
        "yes_means": None,
        "no_means": None,
        "stated_counts": {"yes": 2, "no": 1, "blank": 0, "absent": None},
        "ballots": [
            {"name": "Anna Moilanen", "choice": "yes"},
            {"name": "Veijo Niemi", "choice": "yes"},
            {"name": "Lassi Kaleva", "choice": "no"},
            {"name": "-", "choice": "blank"},
        ],
        "source_quote": text.split("\n")[0],
    }
    [(vote, problems, _)] = extract_votes.combine([(model, "k")], text)
    assert "-" not in [b["name"] for b in vote["ballots"]]
    assert problems == []
