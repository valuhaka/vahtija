"""`just doctor` checks, and what the justfile's recipes run."""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

from pipeline import doctor

ROOT = Path(__file__).resolve().parent.parent


def test_redact_hides_password():
    url = "postgresql://postgres.abc:s3cret@aws-0-eu.pooler.supabase.com:5432/postgres"
    assert doctor.redact(url) == "postgres.abc@aws-0-eu.pooler.supabase.com:5432/postgres"
    assert "s3cret" not in doctor.redact(url)


def test_is_local():
    assert doctor.is_local("postgresql://postgres:postgres@localhost:54322/postgres")
    assert not doctor.is_local("postgresql://u:p@db.example.supabase.co:5432/postgres")


def test_contact(monkeypatch):
    monkeypatch.delenv("VAHTI_CONTACT", raising=False)
    assert doctor.check_contact().status == doctor.FAIL
    monkeypatch.setenv("VAHTI_CONTACT", "me@example.org")
    assert doctor.check_contact().status == doctor.OK


def test_database_unset_is_a_warning(monkeypatch, tmp_path):
    monkeypatch.delenv("VAHTI_DATABASE_URL", raising=False)
    r = doctor.check_database(tmp_path)
    assert r.status == doctor.WARN
    assert "vahti.sqlite" in r.detail


def test_database_not_a_postgres_url_fails(monkeypatch, tmp_path):
    monkeypatch.setenv("VAHTI_DATABASE_URL", "db.example.org:5432")
    assert doctor.check_database(tmp_path).status == doctor.FAIL


def test_database_unreachable_local_suggests_db_up(monkeypatch, tmp_path):
    # Port 1 on localhost refuses at once; the hint is for the usual port only.
    monkeypatch.setenv("VAHTI_DATABASE_URL", "postgresql://postgres:postgres@localhost:1/postgres")
    r = doctor.check_database(tmp_path)
    assert r.status == doctor.FAIL
    assert "not reachable" in r.detail


def test_docker_missing(monkeypatch):
    monkeypatch.setattr(doctor.shutil, "which", lambda _name: None)
    assert doctor.check_docker(needed=False).status == doctor.WARN
    assert doctor.check_docker(needed=True).status == doctor.FAIL


def test_rules_backend_needs_nothing():
    assert doctor.check_backend("rules").status == doctor.OK


needs_just = pytest.mark.skipif(shutil.which("just") is None, reason="just not installed")


def _dry_run(*words: str) -> str:
    """What `just -n <words>` would run, with DATA_DIR and BACKEND at their defaults."""
    env = {k: v for k, v in os.environ.items() if k not in ("DATA_DIR", "BACKEND", "MODEL")}
    env["VAHTI_CONTACT"] = "test@example.org"
    proc = subprocess.run(
        ["just", "-n", *words], cwd=ROOT, capture_output=True, text=True, check=True, env=env
    )
    return proc.stderr


@needs_just
@pytest.mark.parametrize(
    ("words", "command"),
    [
        (("collect",), 'vahtija-backfill --data-dir "data" "$@"'),
        (("smoke",), "vahtija-smoke --kind all"),
        (("smoke", "run", "varha-aluevaltuusto"), 'vahtija-smoke  "$@"'),
        (("votes", "extract", "--limit", "5"), 'extract --backend codex "$@"'),
        (("gym",), "run --backend rules"),
        (("db", "up-native"), "scripts/local-db.sh native-up"),
        (("site", "dev"), "npm run dev"),
    ],
)
def test_just_recipes(words, command):
    assert command in _dry_run(*words)


@needs_just
def test_prod_runs_just_through_prod_sh():
    assert "bash scripts/prod.sh" in _dry_run("prod", "db", "push")
