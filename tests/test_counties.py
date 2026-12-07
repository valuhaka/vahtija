"""The wellbeing-county registry (pipeline/config/sources.yaml), body lookup
by name on Dynasty and CloudNC, and the live smoke test (pipeline/smoke.py),
offline against fixtures."""

from pathlib import Path
from unittest import mock
from urllib.parse import unquote

import httpx
import pytest
from test_sources import FakeDynasty, client_for

from pipeline import smoke
from pipeline.adapters import ADAPTERS, CloudNCAdapter, DynastyAdapter
from pipeline.adapters.base import find_body
from pipeline.adapters.cloudnc import parse_body_list as cloudnc_bodies
from pipeline.adapters.dynasty import parse_body_list as dynasty_bodies
from pipeline.backfill import load_sources

FIX = Path(__file__).parent / "fixtures"

# The 21 wellbeing services counties (hyvinvointialueet). Helsinki organises
# these services itself and HUS's council is appointed, not elected, so
# neither is an aluevaltuusto.
COUNTIES = {
    "itauusimaa", "keusote", "luvn", "vakehyva", "varha", "satasote", "omahame", "pirha",
    "paijatha", "kymenhva", "eksote", "eloisa", "pshva", "siunsote", "hyvaks",
    "hyvaep", "pohjanmaa", "soite", "pohde", "kainuu", "lapha",
}  # fmt: skip


def test_registry_has_every_county_council():
    sources = load_sources()
    councils = {
        s.org: s for s in sources.values() if s.org_kind == "county" and s.body_kind == "council"
    }
    assert set(councils) == COUNTIES
    for org, s in councils.items():
        if s.enabled:
            assert s.platform in ADAPTERS, org
        else:
            assert s.note, f"{org}: a disabled source says why"
        # https everywhere: the cloud sandbox's proxy carries nothing else.
        assert s.base_url.startswith("https://"), org
        assert s.org_name_fi.endswith("hyvinvointialue"), org
        assert s.org_name_sv, org
        assert s.since is not None and s.since.isoformat() == "2022-03-01", org
    ids = list(sources)
    assert all(
        sid.endswith(("-aluevaltuusto", "-aluehallitus"))
        for sid in ids
        if sources[sid].org in COUNTIES
    )


def test_registry_has_every_county_board_beside_its_council():
    """Each county's board (aluehallitus) is on the council's site, collected
    from the same date, and off where the council is off, for the same reason."""
    sources = load_sources()
    for org in COUNTIES:
        council, board = sources[f"{org}-aluevaltuusto"], sources[f"{org}-aluehallitus"]
        assert board.body_kind == "board" and board.body_name_fi == "Aluehallitus", org
        assert board.body_name_sv == "Välfärdsområdesstyrelsen", org
        for field in ("org_name_fi", "org_name_sv", "org_kind", "platform", "base_url", "since"):
            assert getattr(board, field) == getattr(council, field), (org, field)
        assert board.enabled == council.enabled, org
        assert board.note == council.note, org
        if board.enabled:
            assert board.body_path and board.body_path != council.body_path, org


def test_disabled_sources_are_not_collected(capsys):
    from pipeline import backfill

    sources = load_sources()
    disabled = [sid for sid, s in sources.items() if not s.enabled]
    assert set(disabled) == {
        f"{org}-{body}"
        for org in ("eksote", "varha", "paijatha", "kymenhva", "hyvaep", "lapha")
        for body in ("aluevaltuusto", "aluehallitus")
    }
    with pytest.raises(SystemExit):
        backfill.main(["--contact", "bot@example.org", "eksote-aluevaltuusto"])
    assert "robots.txt" in capsys.readouterr().err
    with client_for(lambda r: httpx.Response(500)) as client:
        r = smoke.smoke_source("eksote-aluevaltuusto", sources["eksote-aluevaltuusto"], client)
    assert r.status == "todo" and "robots.txt" in r.detail


def test_find_body_by_name():
    html = (FIX / "dynasty" / "meeting_handlers.html").read_text("utf-8")
    base = "https://kpshp-hva.oncloudos.com/cgi/DREQUEST.PHP?page=meeting_handlers"
    bodies = dynasty_bodies(html, base)
    assert len(bodies) == 5
    # Exact match wins over a longer name.
    assert find_body(bodies, ["Aluevaltuusto"]).endswith("id=3")
    without_plain = [b for b in bodies if b[0] != "Aluevaltuusto"]
    # "Keski-Pohjanmaan aluevaltuusto" matches by its last word.
    assert find_body(without_plain, ["Aluevaltuusto"]).endswith("id=9314")
    assert find_body(bodies, ["Välfärdsområdesfullmäktige"]) is not None
    assert find_body(bodies, ["Kaupunginvaltuusto"]) is None


def test_dynasty_resolves_body_without_id():
    site = FakeDynasty()
    site.pages["/cgi/DREQUEST.PHP?page=meeting_handlers"] = (
        (FIX / "dynasty" / "meeting_handlers.html").read_bytes(),
        "text/html",
    )
    luvn = load_sources()["luvn-aluevaltuusto"]
    src = luvn.__class__(**{**luvn.__dict__, "body_path": "/cgi/DREQUEST.PHP"})
    with client_for(site.handler) as client:
        url = DynastyAdapter(client).body_url(src)
        assert url.endswith("/cgi/DREQUEST.PHP?page=meetings&id=3")
        meetings = list(DynastyAdapter(client).list_meetings(src))
    assert meetings and meetings[0].held_on.year == 2026


def test_dynasty_missing_body_names_the_bodies():
    site = FakeDynasty()
    site.pages["/cgi/DREQUEST.PHP?page=meeting_handlers"] = (
        b'<a href="DREQUEST.PHP?page=meetings&amp;id=2">Aluehallitus</a>',
        "text/html",
    )
    luvn = load_sources()["luvn-aluevaltuusto"]
    src = luvn.__class__(**{**luvn.__dict__, "body_path": ""})
    with client_for(site.handler) as client, pytest.raises(LookupError, match="Aluehallitus"):
        DynastyAdapter(client).body_url(src)


def test_cloudnc_resolves_body_without_path():
    listing = (
        '<ul><li><a href="/fi-FI/Toimielimet/Aluehallitus">Aluehallitus</a></li>'
        '<li><a href="/fi-FI/Toimielimet/Aluevaltuusto_1">Aluevaltuusto</a></li></ul>'
    )
    assert cloudnc_bodies(listing, "https://x.cloudnc.fi/fi-FI/Toimielimet")[1] == (
        "Aluevaltuusto",
        "https://x.cloudnc.fi/fi-FI/Toimielimet/Aluevaltuusto_1",
    )

    def handler(request):
        path = unquote(request.url.raw_path.decode())
        if path == "/robots.txt":
            return httpx.Response(404)
        if path == "/fi-FI/Toimielimet":
            return httpx.Response(200, text=listing, headers={"content-type": "text/html"})
        return httpx.Response(404)

    pirha = load_sources()["pirha-aluevaltuusto"]
    src = pirha.__class__(**{**pirha.__dict__, "body_path": ""})
    with client_for(handler) as client:
        assert CloudNCAdapter(client).body_url(src).endswith("/Aluevaltuusto_1")


def test_smoke_reports_ok_and_failures():
    site = FakeDynasty()
    sources = load_sources()
    luvn = sources["luvn-aluevaltuusto"]
    broken = luvn.__class__(
        **{**luvn.__dict__, "body_path": "/cgi/DREQUEST.PHP?page=meetings&id=99"}
    )
    sources = {"luvn-aluevaltuusto": luvn, "broken-aluevaltuusto": broken,
               "eduskunta-taysistunto": sources["eduskunta-taysistunto"]}  # fmt: skip
    with client_for(site.handler) as client:
        results = smoke.run(list(sources), sources, client, max_documents=2)
    by_id = {r.source_id: r for r in results}
    ok = by_id["luvn-aluevaltuusto"]
    assert ok.status == "ok", ok.detail
    assert ok.meetings >= 3 and ok.newest.startswith("2026-")
    assert ok.documents == 2  # the newest meeting's page and its PDF
    assert by_id["broken-aluevaltuusto"].status == "fail"
    assert "404" in by_id["broken-aluevaltuusto"].detail
    assert by_id["eduskunta-taysistunto"].status == "skipped"
    table = smoke.format_table(results)
    assert "FAIL" in table and "OK" in table


def test_smoke_selects_counties_by_default():
    sources = load_sources()
    ids = smoke.select(sources, [], "county")
    assert "eduskunta-taysistunto" not in ids
    assert len(ids) == 2 * len(COUNTIES)  # each county's council and board


def test_smoke_main_exit_status(capsys):
    fake = [smoke.SmokeResult("a", "dynasty", "ok"), smoke.SmokeResult("b", "cloudnc", "fail")]
    with mock.patch.object(smoke, "run", return_value=fake):
        code = smoke.main(["--contact", "bot@example.org", "luvn-aluevaltuusto"])
    assert code == 1
    assert "Failed: b" in capsys.readouterr().out


def _robots_blocked(request):
    if request.url.path == "/robots.txt":
        return httpx.Response(200, text="User-agent: *\nDisallow: /\n")
    raise AssertionError(f"fetched a disallowed page: {request.url}")


def test_tweb_robots_disallow_is_one_short_reason():
    # Päijät-Häme's Tweb host has 'Disallow: /' (November 2026): every list
    # page is refused, so the adapter says that once, not four times.
    from pipeline.http import RobotsDisallowed

    paijatha = load_sources()["paijatha-aluevaltuusto"]
    with client_for(_robots_blocked) as client, pytest.raises(RobotsDisallowed) as err:
        ADAPTERS["tweb"](client).body_urls(paijatha)
    assert err.value.rule == "Disallow: /"


def test_backfill_logs_robots_disallow_as_a_short_warning(tmp_path, caplog):
    from pipeline import backfill

    cfg = tmp_path / "sources.yaml"
    cfg.write_text(
        "sources:\n  - id: blocked\n    org: blocked\n    org_name_fi: X\n"
        "    org_kind: county\n    platform: tweb\n    base_url: https://tweb.example.org\n"
        "    body_name_fi: Aluevaltuusto\n    body_kind: council\n",
        "utf-8",
    )
    real = backfill.PoliteClient
    transport = httpx.MockTransport(_robots_blocked)
    with mock.patch.object(
        backfill,
        "PoliteClient",
        lambda contact, **kw: real(contact, transport=transport, sleep=lambda s: None),
    ):
        code = backfill.main(
            ["--contact", "bot@example.org", "--data-dir", str(tmp_path), "--config", str(cfg)]
        )
    assert code == 1
    [rec] = [r for r in caplog.records if r.name == "vahtija.backfill" and r.levelname != "INFO"]
    assert rec.levelname == "WARNING"
    assert rec.getMessage() == (
        "blocked: skipped, robots.txt on tweb.example.org disallows VahtijaBot (Disallow: /)"
    )


def test_took_reads_as_minutes_and_hours():
    from pipeline import backfill

    assert backfill._took(42.4) == "42 s"
    assert backfill._took(125) == "2 min 5 s"
    assert backfill._took(3 * 3600 + 61) == "3 h 1 min"
