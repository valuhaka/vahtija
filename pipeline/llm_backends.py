"""Pluggable backends for build step 3 (vote extraction).

A backend takes one ``LLMRequest`` (prompt, JSON schema, and the source text
for backends that read it directly) and returns the model's raw reply as a
string. Parsing and validation happen in the caller, so every backend is held
to the same contract.

Backends:

``codex``
    OpenAI Codex CLI in non-interactive mode (``codex exec``). It runs on
    whatever ``codex login`` stored; signed in with ChatGPT, calls use the
    plan's Codex usage rather than metered API billing. To keep it that way,
    ``OPENAI_API_KEY`` and ``CODEX_API_KEY`` are removed from the child's
    environment and ``check()`` refuses an API-key login, unless
    ``allow_api_key`` is set. The schema goes in with ``--output-schema`` and
    the final message is read back from ``--output-last-message``. The agent
    runs in an empty temporary directory with a read-only sandbox and no
    session files (``--ephemeral``).
``claude``
    Claude Code in print mode (``claude -p --output-format json
    --json-schema ...``), with tools disabled. ``ANTHROPIC_API_KEY`` is removed
    for the same reason as above.
``command``
    Any other CLI: a command template where ``{schema}`` is replaced by the
    schema file's path and ``{output}`` by a file to read the reply from. The
    prompt goes to stdin; without ``{output}`` the reply is read from stdout.
``rules``
    No model. A deterministic regex reader for the common Finnish and Swedish
    phrasings (``JAA 52, EI 27``, ``äänin 50-29``, ``med 50 röster mot 29``,
    tab-separated roll calls). Used by the tests and as a baseline to compare
    models against; it misses anything phrased differently.
"""

from __future__ import annotations

import json
import os
import re
import shlex
import shutil
import subprocess
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

from .vote_schema import model_schema_text


class BackendError(RuntimeError):
    """The backend could not produce a reply (not found, failed, timed out)."""


@dataclass
class LLMRequest:
    prompt: str
    source_text: str
    title: str = ""


@dataclass
class LLMReply:
    text: str
    duration_s: float


class Backend(Protocol):
    name: str
    model: str | None

    @property
    def cache_id(self) -> str:
        """Identifies the backend and model for the response cache."""
        ...

    def check(self) -> list[str]:
        """Problems that should stop a run before any call (e.g. not logged in)."""
        ...

    def complete(self, request: LLMRequest) -> LLMReply: ...


# --- agent CLIs -----------------------------------------------------------------

_STRIP_ENV = {
    "codex": ("OPENAI_API_KEY", "CODEX_API_KEY"),
    "claude": ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"),
}


@dataclass
class CLIBackend:
    """Shared subprocess handling for the agent CLIs."""

    name: str = "command"
    model: str | None = None
    binary: str | None = None
    extra_args: list[str] = field(default_factory=list)
    timeout_s: float = 600
    allow_api_key: bool = False
    command: str | None = None  # 'command' backend only

    @property
    def cache_id(self) -> str:
        if self.name == "command":
            return f"command:{self.command}"
        return f"{self.name}:{self.model or 'default'}"

    def _binary(self) -> str:
        return self.binary or os.environ.get(f"VAHTI_{self.name.upper()}_BIN") or self.name

    def _env(self) -> dict[str, str]:
        env = dict(os.environ)
        if not self.allow_api_key:
            for key in _STRIP_ENV.get(self.name, ()):
                env.pop(key, None)
        return env

    def check(self) -> list[str]:
        if self.name == "command":
            if not self.command:
                return ["the command backend needs --command"]
            exe = shlex.split(self.command)[0]
        else:
            exe = self._binary()
        if shutil.which(exe) is None:
            return [f"{exe!r} not found on PATH"]
        if self.name == "codex" and not self.allow_api_key:
            return _codex_login_problems(self._binary(), self._env())
        return []

    def argv(self, schema_path: Path, output_path: Path, workdir: Path) -> list[str]:
        if self.name == "codex":
            argv = [
                self._binary(),
                "exec",
                "--ephemeral",
                "--skip-git-repo-check",
                "--sandbox",
                "read-only",
                "--color",
                "never",
                "--cd",
                str(workdir),
                "--output-schema",
                str(schema_path),
                "--output-last-message",
                str(output_path),
            ]
            if self.model:
                argv += ["--model", self.model]
            return [*argv, *self.extra_args, "-"]
        if self.name == "claude":
            argv = [
                self._binary(),
                "-p",
                "--output-format",
                "json",
                "--json-schema",
                model_schema_text(),
                "--tools",
                "",
                "--no-session-persistence",
            ]
            if self.model:
                argv += ["--model", self.model]
            return [*argv, *self.extra_args]
        assert self.command
        return [
            part.replace("{schema}", str(schema_path)).replace("{output}", str(output_path))
            for part in shlex.split(self.command)
        ]

    def complete(self, request: LLMRequest) -> LLMReply:
        with tempfile.TemporaryDirectory(prefix="vahti-llm-") as tmp:
            tmpdir = Path(tmp)
            workdir = tmpdir / "work"
            workdir.mkdir()
            schema_path = tmpdir / "schema.json"
            schema_path.write_text(model_schema_text())
            output_path = tmpdir / "reply.json"
            argv = self.argv(schema_path, output_path, workdir)
            started = time.monotonic()
            try:
                proc = subprocess.run(
                    argv,
                    input=request.prompt,
                    capture_output=True,
                    text=True,
                    timeout=self.timeout_s,
                    env=self._env(),
                    cwd=workdir,
                )
            except FileNotFoundError as e:
                raise BackendError(f"{argv[0]!r} not found") from e
            except subprocess.TimeoutExpired as e:
                raise BackendError(f"timed out after {self.timeout_s:.0f} s") from e
            duration = time.monotonic() - started
            if proc.returncode != 0:
                tail = (proc.stderr or proc.stdout).strip()[-600:]
                raise BackendError(f"exit {proc.returncode}: {tail}")
            if self.name == "claude":
                return LLMReply(_claude_result(proc.stdout), duration)
            if self.name == "codex" or (self.command and "{output}" in self.command):
                if not output_path.exists():
                    raise BackendError("no reply file written")
                return LLMReply(output_path.read_text(), duration)
            return LLMReply(proc.stdout, duration)


def _codex_login_problems(binary: str, env: dict[str, str]) -> list[str]:
    try:
        proc = subprocess.run(
            [binary, "login", "status"], capture_output=True, text=True, timeout=30, env=env
        )
    except (OSError, subprocess.TimeoutExpired) as e:
        return [f"`codex login status` failed: {e}"]
    status = (proc.stdout + proc.stderr).strip()
    low = status.lower()
    if proc.returncode != 0 or "not logged in" in low:
        return ["Codex is not logged in. Run `codex login` and choose Sign in with ChatGPT."]
    if "api key" in low:
        return [
            "Codex is logged in with an API key, which bills the API account rather than the"
            " ChatGPT plan. Run `codex logout` and `codex login` with ChatGPT, or pass"
            " --allow-api-key to use the key on purpose."
        ]
    return []


def _claude_result(stdout: str) -> str:
    try:
        envelope = json.loads(stdout)
    except json.JSONDecodeError as e:
        raise BackendError(f"claude printed non-JSON: {stdout[:200]!r}") from e
    if isinstance(envelope, list):  # some versions print the whole event list
        envelope = next((e for e in reversed(envelope) if e.get("type") == "result"), {})
    if envelope.get("is_error"):
        raise BackendError(f"claude: {envelope.get('result') or envelope.get('subtype')}")
    if envelope.get("structured_output") is not None:
        return json.dumps(envelope["structured_output"], ensure_ascii=False)
    return str(envelope.get("result", ""))


# --- rules: deterministic, no model ---------------------------------------------

_SEP = r"\s*[,;]?\s*"
_COUNT_RES = [
    re.compile(
        r"\bJAA\s+(?P<yes>\d+)" + _SEP + r"EI\s+(?P<no>\d+)"
        r"(?:" + _SEP + r"(?:tyhjiä|TYHJÄ|tyhjää)\s+(?P<blank>\d+))?"
        r"(?:" + _SEP + r"(?:poissa|POISSA)\s+(?P<absent>\d+))?"
    ),
    re.compile(r"\bäänin\s+(?P<yes>\d+)\s*[-–]\s*(?P<no>\d+)", re.I),
    re.compile(r"\bmed\s+(?P<yes>\d+)\s+röster\s+mot\s+(?P<no>\d+)", re.I),
    re.compile(
        r"\bJA\s+(?P<yes>\d+)" + _SEP + r"NEJ\s+(?P<no>\d+)"
        r"(?:" + _SEP + r"(?:blanka|BLANK)\s+(?P<blank>\d+))?"
        r"(?:" + _SEP + r"(?:frånvarande|FRÅNVARANDE)\s+(?P<absent>\d+))?"
    ),
]
_BALLOT_RE = re.compile(
    r"^(?P<name>[A-ZÅÄÖ][^\t\n]*?)[ \t]+"
    r"(?P<choice>JAA|EI|TYHJÄ|POISSA|JA|NEJ|BLANK|FRÅNVARANDE)[ \t]*$",
    re.M,
)
_CHOICE = {
    "JAA": "yes",
    "JA": "yes",
    "EI": "no",
    "NEJ": "no",
    "TYHJÄ": "blank",
    "BLANK": "blank",
    "POISSA": "absent",
    "FRÅNVARANDE": "absent",
}


def _line_at(text: str, pos: int) -> str:
    start = text.rfind("\n", 0, pos) + 1
    end = text.find("\n", pos)
    return text[start : end if end != -1 else len(text)].strip()


# CloudNC minutes: "Äänestyksessä annettiin 26 JAA-ääntä, 52 EI-ääntä ja
# 1 TYHJÄ-ääni." followed by an "Äänestystulokset" block that lists the names
# under "Kyllä 26 kpl 33%", "Ei 52 kpl 66%", "Tyhjä 1 kpl 1%", "Poissa ...".
_CLOUDNC_COUNTS = re.compile(
    r"(?:annett?i{1,2}n|äänestyksen\s+tulos):?\s*(?P<yes>\d+)\s+JAA-ään\w*"
    r"(?:\s*,?\s*(?:ja\s+)?(?P<no>\d+)\s+EI-ään\w*)?"
    r"(?:\s*,?\s*(?:ja\s+)?(?P<blank>\d+)\s+TYHJ\w*-ään\w*)?"
    r"(?:\s*,?\s*(?:ja\s+)?(?P<absent>\d+)\s+POISSA\w*)?",
    re.I,
)
_CLOUDNC_GROUP = re.compile(
    r"^(?P<label>Kyllä|Ei|Tyhjä|Poissa|Ja|Nej|Blank|Frånvarande)\s+(?P<n>\d+)\s+kpl\b.*$",
    re.M | re.I,
)
_GROUP_CHOICE = {
    "kyllä": "yes", "ja": "yes", "ei": "no", "nej": "no",
    "tyhjä": "blank", "blank": "blank", "poissa": "absent", "frånvarande": "absent",
}  # fmt: skip
# A line that ends a name list: a heading, or a line without commas that
# looks like the next vote's title ("Pohjaehdotus JAA, Muutosehdotus EI").
_NOT_NAMES = re.compile(
    r"\b(?:JAA|EI)\b|^(?:Liitteet|Muutoksenhaku|Perustelut|Päätös|Äänest)", re.M
)


def _has_letter(text: str) -> bool:
    """A name, not a placeholder: CloudNC prints "-" under an empty group."""
    return any(c.isalpha() for c in text)


def _cloudnc_results(text: str) -> list[dict[str, Any]]:
    """Result sets from "Äänestystulokset" blocks, in order.

    Each set is {"counts": {choice: n}, "ballots": [...]}. A new set starts
    when a label (Kyllä, Ei, ...) repeats, since one block can hold several
    votes one after another.
    """
    sets: list[dict[str, Any]] = []
    groups = list(_CLOUDNC_GROUP.finditer(text))
    for i, g in enumerate(groups):
        choice = _GROUP_CHOICE[g.group("label").lower()]
        if not sets or choice in sets[-1]["counts"]:
            sets.append({"counts": {}, "ballots": []})
        sets[-1]["counts"][choice] = int(g.group("n"))
        end = groups[i + 1].start() if i + 1 < len(groups) else len(text)
        names: list[str] = []
        for line in text[g.end() : end].strip().split("\n"):
            if not line.strip() or _NOT_NAMES.search(line):
                break
            names += [" ".join(n.split()) for n in line.split(",") if _has_letter(n)]
        sets[-1]["ballots"] += [{"name": n, "choice": choice} for n in names]
    return sets


# Counts in a sentence: "25 jaa-ääntä, 10 ei-ääntä ja 2 tyhjää",
# "41 ja-röster, 32 nej-röster och 6 blanka röster".
_SENTENCE_COUNTS = [
    re.compile(
        r"\b(?P<yes>\d+)\s+jaa-ään\w*\s*,?\s*(?:ja\s+)?(?P<no>\d+)\s+ei-ään\w*"
        r"(?:\s*,?\s*(?:ja\s+)?(?P<blank>\d+)\s+tyhj\w*)?"
        r"(?:\s*,?\s*(?:ja\s+)?(?P<absent>\d+)\s+(?:oli\s+)?poissa)?",
        re.I,
    ),
    re.compile(
        r"\b(?P<yes>\d+)\s+ja-röst\w*\s*,?\s*(?:och\s+)?(?P<no>\d+)\s+nej-röst\w*"
        r"(?:\s*,?\s*(?:och\s+)?(?P<blank>\d+)\s+blank\w*(?:\s+röst\w*)?)?"
        r"(?:\.?\s*(?P<absent>\d+)\s+(?:ledamöter\s+)?(?:var\s+)?frånvarande)?",
        re.I,
    ),
]

# Helsinki's decision pages and many Dynasty minutes list each choice under a
# label with its count, then the names: "Jaa-äänet: 41" and on the next
# line(s) "Nita Austero, ...". Swedish: "Ja-röster: 41", "Nej-röster",
# "Blanka", "Frånvarande".
_LABEL_LINE = re.compile(
    r"^[ \t]*(?P<label>Jaa-äänet|Jaa|Ei-äänet|Ei|Tyhjät|Tyhjiä|Tyhjää|Tyhjä|Poissa"
    r"|Ja-röster|Ja|Nej-röster|Nej|Blanka(?:\s+röster)?|Blankt|Blank|Frånvarande)"
    r"[ \t]*(?::[ \t]*|[ \t]+)(?P<n>\d+)\b[ \t]*(?:kpl)?[ \t]*[:.]?[ \t]*(?P<rest>[^\n]*)$",
    re.M | re.I,
)
_LABEL_CHOICE = {
    "jaa-äänet": "yes", "jaa": "yes", "ja-röster": "yes", "ja": "yes",
    "ei-äänet": "no", "ei": "no", "nej-röster": "no", "nej": "no",
    "tyhjät": "blank", "tyhjiä": "blank", "tyhjää": "blank", "tyhjä": "blank",
    "blanka": "blank", "blanka röster": "blank", "blankt": "blank", "blank": "blank",
    "poissa": "absent", "frånvarande": "absent",
}  # fmt: skip


def _names(line: str) -> list[str]:
    line = line.strip().strip("()").strip()
    return [" ".join(n.split()) for n in re.split(r"[,;]", line) if _has_letter(n)]


def _label_results(text: str) -> list[dict[str, Any]]:
    """Result sets from labelled count lines, in order. A set starts again
    when a choice repeats. Names are read until the count is reached, from
    the rest of the label line and the lines after it."""
    sets: list[dict[str, Any]] = []
    labels = list(_LABEL_LINE.finditer(text))
    for i, m in enumerate(labels):
        choice = _LABEL_CHOICE[" ".join(m.group("label").lower().split())]
        if not sets or choice in sets[-1]["counts"]:
            sets.append({"counts": {}, "ballots": [], "start": m.start()})
        n = int(m.group("n"))
        sets[-1]["counts"][choice] = n
        end = labels[i + 1].start() if i + 1 < len(labels) else len(text)
        rest = m.group("rest")
        names = _names(rest) if n and not re.search(r"\d", rest) else []
        for line in text[m.end() : end].split("\n"):
            if len(names) >= n:
                break
            if not line.strip():
                continue
            if _NOT_NAMES.search(line) or (len(line.split()) > 6 and "," not in line):
                break
            names += _names(line)
        sets[-1]["ballots"] += [{"name": x, "choice": choice} for x in names[:n]]
    # A set needs a yes and a no count to be a vote, not a stray "Ei 2".
    return [s for s in sets if "yes" in s["counts"] and "no" in s["counts"]]


def ballot_lists(text: str) -> list[dict[str, Any]]:
    """Every named-ballot list the rules can read in ``text``, in text order:
    {"counts": {choice: n}, "ballots": [{"name", "choice"}]}. Step 3 uses them
    to complete a model's vote whose ballots do not add up (``extract_votes``)."""
    sets = _cloudnc_results(text) + _label_results(text)
    return [{"counts": s["counts"], "ballots": s["ballots"]} for s in sets]


@dataclass
class RulesBackend:
    """Regex baseline: CloudNC vote blocks (several per item), otherwise at most
    one vote per item from the common phrasings."""

    name: str = "rules"
    model: str | None = None

    @property
    def cache_id(self) -> str:
        return "rules:v3"

    def check(self) -> list[str]:
        return []

    def extract(self, text: str, title: str = "") -> dict[str, Any]:
        question = title or next(
            (ln.strip() for ln in text.splitlines() if ln.strip().startswith("§")), ""
        )
        found = list(_CLOUDNC_COUNTS.finditer(text))
        if found:
            results = _cloudnc_results(text)
            votes = []
            for m in found:
                counts = {k: int(v) if v is not None else None for k, v in m.groupdict().items()}
                # Pair with the first unused result set whose yes/no totals agree.
                match = next(
                    (
                        r
                        for r in results
                        if r["counts"].get("yes") == counts["yes"]
                        and r["counts"].get("no", 0) == (counts["no"] or 0)
                    ),
                    None,
                )
                if match:
                    results.remove(match)
                votes.append(
                    {
                        "question": question,
                        "yes_means": None,
                        "no_means": None,
                        "stated_counts": counts,
                        "ballots": match["ballots"] if match else [],
                        "source_quote": _line_at(text, m.start()),
                    }
                )
            return {"votes": votes}
        labelled = _label_results(text)
        if labelled:
            votes = []
            for r in labelled:
                counts = {c: r["counts"].get(c) for c in ("yes", "no", "blank", "absent")}
                votes.append(
                    {
                        "question": question,
                        "yes_means": None,
                        "no_means": None,
                        "stated_counts": counts,
                        "ballots": r["ballots"],
                        "source_quote": _line_at(text, r["start"]),
                    }
                )
            return {"votes": votes}
        counts: dict[str, int | None] = {c: None for c in ("yes", "no", "blank", "absent")}
        quote = ""
        for rx in [*_COUNT_RES, *_SENTENCE_COUNTS]:
            if m := rx.search(text):
                for k, v in m.groupdict().items():
                    counts[k] = int(v) if v is not None else None
                quote = _line_at(text, m.start())
                break
        ballots = [
            {"name": " ".join(m.group("name").split()), "choice": _CHOICE[m.group("choice")]}
            for m in _BALLOT_RE.finditer(text)
        ]
        if ballots and not quote:
            first = _BALLOT_RE.search(text)
            assert first
            quote = _line_at(text, first.start())
        if not quote:
            return {"votes": []}
        return {
            "votes": [
                {
                    "question": question,
                    "yes_means": None,
                    "no_means": None,
                    "stated_counts": counts,
                    "ballots": ballots,
                    "source_quote": quote,
                }
            ]
        }

    def complete(self, request: LLMRequest) -> LLMReply:
        out = self.extract(request.source_text, request.title)
        return LLMReply(json.dumps(out, ensure_ascii=False), 0.0)


BACKENDS = ("codex", "claude", "command", "rules")


def make_backend(
    name: str,
    *,
    model: str | None = None,
    command: str | None = None,
    extra_args: list[str] | None = None,
    timeout_s: float = 600,
    allow_api_key: bool = False,
) -> Backend:
    if name == "rules":
        return RulesBackend()
    if name not in BACKENDS:
        raise ValueError(f"unknown backend {name!r}; choose from {', '.join(BACKENDS)}")
    return CLIBackend(
        name=name,
        model=model,
        command=command,
        extra_args=list(extra_args or ()),
        timeout_s=timeout_s,
        allow_api_key=allow_api_key,
    )
