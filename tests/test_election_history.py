"""Seats per party in every election (pipeline/election_history.py)."""

from collections import defaultdict

from pipeline import election_history as eh
from pipeline.raw_store import Index

META = {
    "title": "14z7",
    "variables": [
        {
            "code": "Vuosi",
            "text": "Year",
            "values": ["1976", "2025"],
            "valueTexts": ["1976", "2025"],
        },
        {
            "code": "Alue",
            "text": "Area",
            "values": ["SSS", "KU091", "KU049"],
            "valueTexts": ["Mainland Finland", "091 Helsinki", "049 Espoo"],
        },
        {
            "code": "Puolue",
            "text": "Party",
            "values": ["00", "01", "02", "30"],
            "valueTexts": ["Total", "KESK (**LKP-84)", "Femin.p.", "SKP"],
        },
        {
            "code": "Tiedot",
            "text": "Information",
            "values": ["aanet", "aanet_muutos", "valitut", "valitut_osuus"],
            "valueTexts": [
                "Number of votes cast, total",
                "Votes cast, change from the previous Municipal elections (number)",
                "Number of elected councillors",
                "Proportion of elected councillors",
            ],
        },
    ],
}


def jsonstat(dims: dict[str, list[str]], value: list):
    return {
        "id": list(dims),
        "size": [len(v) for v in dims.values()],
        "dimension": {
            d: {"category": {"index": {c: i for i, c in enumerate(v)}}} for d, v in dims.items()
        },
        "value": value,
    }


def test_decode_jsonstat_is_row_major():
    cells = eh.decode_jsonstat(jsonstat({"a": ["x", "y"], "b": ["1", "2", "3"]}, list(range(6))))
    assert cells[0] == {"a": "x", "b": "1", "value": 0}
    assert cells[4] == {"a": "y", "b": "2", "value": 4}


def test_query_picks_the_cities_and_the_counts():
    query, names = eh.municipal_query(META, ["091", "049"])
    by = {q["code"]: q["selection"]["values"] for q in query["query"]}
    assert by["Alue"] == ["KU091", "KU049"]
    assert by["Puolue"] == ["01", "02", "30"]
    assert by["Tiedot"] == ["aanet", "valitut"]
    assert names["info"][1] == {"aanet": "votes", "valitut": "seats"}


def test_results_keep_parties_with_seats():
    query, names = eh.municipal_query(META, ["091"])
    dims = {q["code"]: q["selection"]["values"] for q in query["query"]}
    # Year x area x party x info: 2 x 1 x 3 x 2.
    values = [
        1000, 10,  50, 0,  20, 1,   # 1976: KESK, Femin.p., SKP
        800, 2,  3000, 1,  None, None,  # 2025
    ]  # fmt: skip
    rows = eh.municipal_results(jsonstat(dims, values), names, {"091": "helsinki"})
    got = {(r.date, r.party): (r.party_slug, r.seats, r.votes, r.name_en) for r in rows}
    assert got == {
        ("1976-10-17", "KESK"): ("kesk", 10, 1000, ""),
        ("1976-10-17", "SKP"): ("", 1, 20, "Communist Party"),
        ("2025-04-13", "KESK"): ("kesk", 2, 800, ""),
        ("2025-04-13", "FEMIN.P."): ("", 1, 3000, "Feminist Party"),
    }


def test_eduskunta_has_200_seats_in_every_election():
    seats = defaultdict(int)
    for r in eh.read_csv():
        if r.organisation == "eduskunta":
            seats[r.date] += r.seats
    assert len(seats) == 39
    assert min(seats) == "1907-03-15" and max(seats) == "2023-04-02"
    assert set(seats.values()) == {200}


def test_import_replaces_a_councils_rows(tmp_path):
    index = Index.open(tmp_path)
    try:
        db = index.db
        rows = eh.read_csv()
        stats = eh.import_results(db, rows)
        assert stats["elections"] >= 39
        n = db.execute("SELECT COUNT(*) FROM election_result").fetchone()[0]
        assert n == len(rows)
        eh.import_results(db, [r for r in rows if r.date == "2023-04-02"])
        assert db.execute("SELECT COUNT(DISTINCT held_on) FROM election_result").fetchone()[0] == 1
    finally:
        index.close()


def test_csv_round_trips(tmp_path):
    path = tmp_path / "seats.csv"
    rows = eh.read_csv()
    eh.write_csv(rows, path)
    assert eh.read_csv(path) == sorted(
        rows,
        key=lambda r: (r.organisation != "eduskunta", r.organisation, r.date, -r.seats, r.party),
    )
