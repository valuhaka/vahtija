"""Read-only integrity checks over the Postgres database.

    just db check            # the local database
    just prod db check       # Supabase

Every check is one SELECT that returns the offending rows; the report
prints how many there are and the first few. The whole run is one
READ ONLY transaction, so it cannot change anything, whatever the login.

Checks are graded:

  error   the data is wrong or will break a page (orphans, counts that
          disagree with the ballots, packed ballots that do not fit their
          roster)
  warn    probably wrong, worth a look (duplicates, impossible dates,
          unlinked people)
  info    counts worth knowing (step 3 failures, documents never
          extracted)

The exit status is 1 when an error-level check finds rows, so CI can run it.
"""

from __future__ import annotations

from dataclasses import dataclass

from pipeline import db as dbmod


@dataclass(frozen=True)
class Check:
    name: str
    level: str  # 'error' | 'warn' | 'info'
    what: str
    sql: str


# The organisations a person is tied to: seats, ballot names, linked ballots.
_PERSON_ORGS = """po AS (
    SELECT m.person_id, o.slug AS org FROM membership m
      JOIN organisation o ON o.id = m.organisation_id
    UNION SELECT person_id, substr(scheme, 8) FROM person_identifier WHERE scheme LIKE 'ballot:%'
    UNION SELECT rm.person_id, o.slug FROM roster_member rm
      JOIN roster r ON r.id = rm.roster_id JOIN body b ON b.id = r.body_id
      JOIN organisation o ON o.id = b.organisation_id
     WHERE rm.person_id IS NOT NULL)"""

CHECKS: list[Check] = [
    # --- Packed ballots (pipeline/rosters.py): a vote's choices are 2 bits per roster member.
    Check(
        "vote-roster-pair",
        "error",
        "votes with a roster but no choices, or choices but no roster",
        """SELECT id, roster_id, choices IS NOT NULL AS has_choices FROM vote
            WHERE (roster_id IS NULL) <> (choices IS NULL) ORDER BY id""",
    ),
    Check(
        "choices-length",
        "error",
        "votes whose packed choices are not ceil(roster size / 4) bytes",
        """SELECT v.id, r.size, length(v.choices) AS bytes
             FROM vote v JOIN roster r ON r.id = v.roster_id
            WHERE length(v.choices) <> (r.size + 3) / 4 ORDER BY v.id""",
    ),
    Check(
        "roster-size",
        "error",
        "rosters whose size is not their number of members, or whose positions are not 0..size-1",
        """SELECT r.id, r.size, count(m.position) AS members, min(m.position) AS first,
                  max(m.position) AS last
             FROM roster r LEFT JOIN roster_member m ON m.roster_id = r.id
            GROUP BY r.id, r.size
           HAVING count(m.position) <> r.size OR min(m.position) <> 0
               OR max(m.position) <> r.size - 1
            ORDER BY r.id""",
    ),
    Check(
        "roster-orphan",
        "warn",
        "rosters no vote uses (left behind when a vote was re-extracted)",
        """SELECT r.id, r.body_id, r.size FROM roster r
            WHERE NOT EXISTS (SELECT 1 FROM vote v WHERE v.roster_id = r.id) ORDER BY r.id""",
    ),
    Check(
        "roster-body",
        "error",
        "votes whose roster belongs to another body than the vote's meeting",
        """SELECT v.id, r.body_id AS roster_body, m.body_id AS meeting_body
             FROM vote v JOIN roster r ON r.id = v.roster_id
             JOIN agenda_item ai ON ai.id = v.agenda_item_id JOIN meeting m ON m.id = ai.meeting_id
            WHERE r.body_id <> m.body_id ORDER BY v.id""",
    ),
    # --- Counts against the ballots.
    Check(
        "stated-total",
        "warn",
        "votes whose stated yes + no + blank + absent is not the stated total",
        """SELECT id, stated_yes, stated_no, stated_blank, stated_absent, stated_total FROM vote
            WHERE stated_total IS NOT NULL AND stated_yes IS NOT NULL AND stated_no IS NOT NULL
              AND coalesce(stated_yes, 0) + coalesce(stated_no, 0) + coalesce(stated_blank, 0)
                  + coalesce(stated_absent, 0) <> stated_total
            ORDER BY id""",
    ),
    Check(
        "ballots-vs-stated",
        "error",
        "votes whose named ballots do not add up to the stated yes / no / blank",
        """SELECT v.id, v.status, v.stated_yes, b.yes, v.stated_no, b.no, v.stated_blank, b.blank
             FROM vote v JOIN (
                  SELECT vote_id, count(*) FILTER (WHERE choice = 'yes') AS yes,
                         count(*) FILTER (WHERE choice = 'no') AS no,
                         count(*) FILTER (WHERE choice = 'blank') AS blank
                    FROM ballot GROUP BY vote_id) b ON b.vote_id = v.id
            WHERE v.status <> 'rejected'
              AND ((v.stated_yes IS NOT NULL AND v.stated_yes <> b.yes)
                OR (v.stated_no IS NOT NULL AND v.stated_no <> b.no)
                OR (v.stated_blank IS NOT NULL AND v.stated_blank <> b.blank))
            ORDER BY v.id""",
    ),
    Check(
        "mostly-absent",
        "warn",
        "votes with named ballots where over half are absent (a misread list?)",
        """SELECT vote_id, count(*) AS ballots, count(*) FILTER (WHERE choice = 'absent') AS absent
             FROM ballot GROUP BY vote_id
           HAVING count(*) FILTER (WHERE choice = 'absent') * 2 > count(*) ORDER BY vote_id""",
    ),
    Check(
        "same-person-twice",
        "error",
        "rosters that list the same linked person twice",
        """SELECT roster_id, person_id, count(*) AS times FROM roster_member
            WHERE person_id IS NOT NULL GROUP BY roster_id, person_id HAVING count(*) > 1
            ORDER BY roster_id""",
    ),
    Check(
        "same-name-twice",
        "warn",
        "rosters that list the same name twice",
        """SELECT roster_id, name, count(*) AS times FROM roster_member
            GROUP BY roster_id, name HAVING count(*) > 1 ORDER BY roster_id""",
    ),
    # --- Orphans where there is no foreign key.
    Check(
        "ballot-person-orphan",
        "error",
        "roster members linked to a person that does not exist",
        """SELECT m.roster_id, m.position, m.name, m.person_id FROM roster_member m
            WHERE m.person_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM person p WHERE p.id = m.person_id)
            ORDER BY m.roster_id, m.position""",
    ),
    Check(
        "item-document-meeting",
        "error",
        "agenda items whose document belongs to another meeting",
        """SELECT ai.id, ai.meeting_id, d.meeting_id AS document_meeting FROM agenda_item ai
             JOIN document d ON d.id = ai.document_id WHERE d.meeting_id <> ai.meeting_id
           UNION ALL
           SELECT ai.id, ai.meeting_id, d.meeting_id FROM agenda_item ai
             JOIN document d ON d.id = ai.minutes_document_id WHERE d.meeting_id <> ai.meeting_id
           ORDER BY 1""",
    ),
    Check(
        "person-unused",
        "info",
        "people with no ballots, seats or party history (made by a link that later moved?)",
        """SELECT p.id, p.slug, p.source FROM person p
            WHERE NOT EXISTS (SELECT 1 FROM roster_member m WHERE m.person_id = p.id)
              AND NOT EXISTS (SELECT 1 FROM membership s WHERE s.person_id = p.id)
              AND NOT EXISTS (SELECT 1 FROM party_membership s WHERE s.person_id = p.id)
            ORDER BY p.id""",
    ),
    Check(
        "external-id-mismatch",
        "error",
        "Eduskunta ballots linked to a person who does not have that MP id",
        """SELECT m.roster_id, m.position, m.name, m.person_external_id, m.person_id
             FROM roster_member m
            WHERE m.person_external_id IS NOT NULL AND m.person_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM person_identifier i
                           WHERE i.person_id = m.person_id AND i.scheme = 'eduskunta')
              AND NOT EXISTS (SELECT 1 FROM person_identifier i
                               WHERE i.person_id = m.person_id AND i.scheme = 'eduskunta'
                                 AND i.value = m.person_external_id)
            ORDER BY m.roster_id, m.position""",
    ),
    # --- Duplicates.
    Check(
        "person-split",
        "warn",
        "people with the same name in the same organisation (one person split in two?)",
        f"""WITH {_PERSON_ORGS}
           SELECT lower(a.display_name) AS name, string_agg(DISTINCT x.org, ' ') AS shared_in,
                  a.slug, a.source, b.slug AS also, b.source AS also_source
             FROM person a
             JOIN person b ON lower(b.display_name) = lower(a.display_name) AND b.id > a.id
             JOIN po x ON x.person_id = a.id
             JOIN po y ON y.person_id = b.id AND y.org = x.org
            GROUP BY a.id, b.id ORDER BY 1, a.id""",
    ),
    Check(
        "person-name-suspect",
        "warn",
        "people made from minutes whose name looks misread: one word, all capitals, initials,"
        " digits or punctuation, a role or a party (likely: same family name in the same place)",
        rf"""WITH {_PERSON_ORGS},
              odd AS (
                SELECT p.id, p.slug, p.source, p.display_name, p.family_name,
                       CASE WHEN p.display_name !~ '\s' THEN 'one word'
                            WHEN p.display_name = upper(p.display_name) THEN 'capitals'
                            WHEN p.display_name ~ '[0-9/()§:;,]' THEN 'characters'
                            WHEN p.display_name ~* ('\m(pj|vpj|puheenjohtaja|varapuheenjohtaja'
                                 || '|jäsen|varajäsen|sihteeri|esittelijä|kok|sd|sdp|ps|kesk'
                                 || '|vihr|vas|rkp|kd|liik)\M') THEN 'role or party'
                            WHEN p.display_name ~ '(^|\s)\w\.?(\s|$)' THEN 'initial' END AS why
                  FROM person p
                 -- Names from the election files and the Eduskunta roster are
                 -- official ('Antti J. Mäkelä', 'Petri (Pete) Suhonen').
                 WHERE p.source = 'ballot')
           SELECT o.why, o.slug, o.source,
                  (SELECT count(*) FROM roster_member rm WHERE rm.person_id = o.id) AS ballots,
                  (SELECT string_agg(DISTINCT org, ' ') FROM po WHERE po.person_id = o.id) AS orgs,
                  (SELECT string_agg(DISTINCT q.slug, ' ') FROM person q
                     JOIN po a ON a.person_id = q.id
                     JOIN po b ON b.person_id = o.id AND b.org = a.org
                    WHERE q.id <> o.id AND lower(q.family_name) = lower(o.family_name)
                      AND q.display_name ~ '\s') AS likely
             FROM odd o WHERE o.why IS NOT NULL ORDER BY o.why, o.slug""",
    ),
    Check(
        "person-spelling-twin",
        "warn",
        "people in the same organisation whose names differ only in -nen/-inen or ä/a"
        " ('Thure-Toivanen', 'Thure-Toivainen'): a misprint, or two real names?",
        rf"""WITH {_PERSON_ORGS},
              k AS (SELECT id, slug, source, display_name,
                           regexp_replace(translate(lower(display_name), 'äöå', 'aoa'),
                                          'i?nen\M', 'nen', 'g') AS key
                      FROM person)
           SELECT a.display_name AS name, b.display_name AS other,
                  string_agg(DISTINCT x.org, ' ') AS shared_in, a.slug, a.source,
                  b.slug AS also, b.source AS also_source
             FROM k a
             JOIN k b ON b.key = a.key AND b.id > a.id
                     AND lower(b.display_name) <> lower(a.display_name)
             JOIN po x ON x.person_id = a.id
             JOIN po y ON y.person_id = b.id AND y.org = x.org
            GROUP BY a.id, a.display_name, a.slug, a.source,
                     b.id, b.display_name, b.slug, b.source
            ORDER BY 1, a.id""",
    ),
    Check(
        "person-duplicate-name",
        "info",
        "people with the same name anywhere (namesakes, or one person split across organisations)",
        f"""WITH {_PERSON_ORGS},
              per AS (SELECT p.id, lower(p.display_name) AS name,
                             p.slug || ' (' || p.source
                             || coalesce(': ' || (SELECT string_agg(DISTINCT org, ' ')
                                                    FROM po WHERE po.person_id = p.id), '')
                             || ')' AS who
                        FROM person p)
           SELECT name, count(*) AS people, string_agg(who, ', ' ORDER BY id) AS who
             FROM per GROUP BY name HAVING count(*) > 1 ORDER BY 1""",
    ),
    Check(
        "vote-duplicate",
        "warn",
        "votes in one agenda item with the same question and the same choices",
        """SELECT a.agenda_item_id, a.id, b.id AS same_as, a.question FROM vote a
             JOIN vote b ON b.agenda_item_id = a.agenda_item_id AND b.id > a.id
                        AND b.question = a.question AND b.choices IS NOT DISTINCT FROM a.choices
                        AND b.status <> 'rejected'
            WHERE a.status <> 'rejected' ORDER BY a.agenda_item_id""",
    ),
    Check(
        "meeting-duplicate",
        "warn",
        "bodies with more than one meeting on the same day",
        """SELECT body_id, held_on, count(*) AS meetings,
                  string_agg(id::text, ' ' ORDER BY id) AS ids
             FROM meeting GROUP BY body_id, held_on HAVING count(*) > 1 ORDER BY held_on""",
    ),
    Check(
        "party-membership-overlap",
        "warn",
        "people with two party memberships covering the same day",
        """SELECT a.person_id, a.party_id, b.party_id AS also, a.starts_on, a.ends_on,
                  b.starts_on AS b_starts
             FROM party_membership a JOIN party_membership b
               ON b.person_id = a.person_id AND b.id > a.id AND b.party_id <> a.party_id
              AND coalesce(a.starts_on, '') <= coalesce(b.ends_on, '9999')
              AND coalesce(b.starts_on, '') <= coalesce(a.ends_on, '9999')
            ORDER BY a.person_id""",
    ),
    # --- Values.
    Check(
        "vote-status",
        "error",
        "votes with a status other than valid, needs_review or rejected",
        """SELECT id, status FROM vote
            WHERE status NOT IN ('valid', 'needs_review', 'rejected') ORDER BY id""",
    ),
    Check(
        "bad-date",
        "warn",
        "meetings dated in the future, before 2000, or not as YYYY-MM-DD",
        r"""SELECT id, body_id, held_on FROM meeting
            WHERE held_on !~ '^\d{4}-\d{2}-\d{2}'
               OR left(held_on, 10) > to_char(now() + interval '1 day', 'YYYY-MM-DD')
               OR held_on < '2000'
            ORDER BY id""",
    ),
    Check(
        "span-backwards",
        "warn",
        "seats and party memberships that end before they start",
        """SELECT 'membership' AS kind, id, person_id, starts_on, ends_on FROM membership
            WHERE starts_on IS NOT NULL AND ends_on IS NOT NULL AND ends_on < starts_on
           UNION ALL
           SELECT 'party_membership', id, person_id, starts_on, ends_on FROM party_membership
            WHERE starts_on IS NOT NULL AND ends_on IS NOT NULL AND ends_on < starts_on
           ORDER BY 1, 2""",
    ),
    Check(
        "vote-no-data",
        "warn",
        "published votes with neither named ballots nor stated counts",
        """SELECT id, agenda_item_id, status FROM vote
            WHERE status <> 'rejected' AND roster_id IS NULL
              AND stated_yes IS NULL AND stated_no IS NULL ORDER BY id""",
    ),
    Check(
        "board-vote-too-big",
        "warn",
        "board votes with more voters than a board has seats: a council or"
        " committee vote quoted in the board's minutes, which would seat its"
        " voters on the board (pipeline/people.py derive_from_ballots)",
        """SELECT v.id, o.slug, m.held_on, ai.section_no,
                  coalesce(v.stated_total, coalesce(v.stated_yes, 0) + coalesce(v.stated_no, 0)
                    + coalesce(v.stated_blank, 0) + coalesce(v.stated_absent, 0)) AS voters
             FROM vote v JOIN agenda_item ai ON ai.id = v.agenda_item_id
             JOIN meeting m ON m.id = ai.meeting_id JOIN body b ON b.id = m.body_id
             JOIN organisation o ON o.id = b.organisation_id
            WHERE b.kind = 'board' AND v.status <> 'rejected'
              AND coalesce(v.stated_total, coalesce(v.stated_yes, 0) + coalesce(v.stated_no, 0)
                    + coalesce(v.stated_blank, 0) + coalesce(v.stated_absent, 0)) > 25
            ORDER BY m.held_on DESC, v.id""",
    ),
    Check(
        "item-empty",
        "warn",
        "agenda items with no text",
        """SELECT id, meeting_id, section_no FROM agenda_item
            WHERE coalesce(length(text), 0) = 0 AND text_z IS NULL ORDER BY id""",
    ),
    Check(
        "meeting-no-items",
        "info",
        "collected meetings with no agenda items",
        """SELECT m.id, m.body_id, m.held_on, m.collected_status FROM meeting m
            WHERE m.collected_status IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM agenda_item ai WHERE ai.meeting_id = m.id)
            ORDER BY m.held_on""",
    ),
    Check(
        "organisation-empty",
        "info",
        "organisations with no meetings",
        """SELECT o.slug, o.kind FROM organisation o
            WHERE NOT EXISTS (SELECT 1 FROM body b JOIN meeting m ON m.body_id = b.id
                               WHERE b.organisation_id = o.id) ORDER BY o.slug""",
    ),
    # --- Pipeline leftovers.
    Check(
        "document-unextracted",
        "info",
        "documents never extracted (Eduskunta's vote_data is imported, not extracted)",
        """SELECT d.id, d.meeting_id, d.kind FROM document d
            WHERE d.kind <> 'vote_data'
              AND NOT EXISTS (SELECT 1 FROM extraction e WHERE e.document_id = d.id)
            ORDER BY d.id""",
    ),
    Check(
        "extraction-failed",
        "info",
        "document extractions that failed or found no text, by status",
        """SELECT status, count(*) AS documents FROM extraction WHERE status <> 'ok'
            GROUP BY status ORDER BY 2 DESC""",
    ),
    Check(
        "step3-failed",
        "info",
        "step 3 runs that ended in error or invalid output, by status",
        """SELECT status, count(*) AS items FROM vote_extraction
            WHERE status IN ('error', 'invalid_output') GROUP BY status ORDER BY 2 DESC""",
    ),
    Check(
        "step3-count",
        "warn",
        "agenda items where step 3 reported a number of votes the vote table does not have",
        """SELECT x.agenda_item_id, x.votes AS reported, count(v.id) AS stored
             FROM vote_extraction x
             LEFT JOIN vote v ON v.agenda_item_id = x.agenda_item_id AND v.extracted_by <> 'source'
            WHERE x.status IN ('ok', 'needs_review')
            GROUP BY x.agenda_item_id, x.votes HAVING count(v.id) <> x.votes
            ORDER BY x.agenda_item_id""",
    ),
]

LEVELS = ("error", "warn", "info")


def run_checks(db: dbmod.PgConnection, *, examples: int = 5) -> list[tuple[Check, int, list, list]]:
    """Each check with its number of rows, column names and first rows.

    One READ ONLY transaction, rolled back at the end. A check whose table
    is not there (an older database) is reported as skipped (count -1).
    """
    from psycopg import errors
    from psycopg.rows import tuple_row

    conn = db._conn
    conn.rollback()
    results = []
    with conn.cursor(row_factory=tuple_row) as cur:
        cur.execute("SET TRANSACTION READ ONLY")
        try:
            for check in CHECKS:
                cur.execute("SAVEPOINT check_one")
                try:
                    cur.execute(f"SELECT count(*) FROM ({check.sql}) AS x")
                    n = int(cur.fetchone()[0])
                    cols: list = []
                    rows: list = []
                    if n:
                        cur.execute(f"{check.sql} LIMIT {int(examples)}")
                        cols = [d.name for d in cur.description]
                        rows = cur.fetchall()
                    results.append((check, n, cols, rows))
                except (errors.UndefinedTable, errors.UndefinedColumn) as e:
                    cur.execute("ROLLBACK TO SAVEPOINT check_one")
                    results.append((check, -1, [f"skipped: {str(e).splitlines()[0]}"], []))
        finally:
            conn.rollback()
    return results


def report(results: list[tuple[Check, int, list, list]]) -> tuple[str, int]:
    """The report text and the number of error-level checks that found rows."""
    lines = []
    errors = 0
    for level in LEVELS:
        for check, n, cols, rows in (r for r in results if r[0].level == level):
            if n < 0:
                lines.append(f"  SKIP  {check.name}: {cols[0]}")
                continue
            mark = "  ok  " if n == 0 else f"{level.upper():>5} "
            lines.append(f"{mark} {check.name}: {check.what}" + (f" ({n:,})" if n else ""))
            if n and level == "error":
                errors += 1
            if n:
                lines.append("          " + " | ".join(cols))
                lines.extend("          " + " | ".join(str(v) for v in row) for row in rows)
                if n > len(rows):
                    lines.append(f"          ... and {n - len(rows):,} more")
    return "\n".join(lines), errors
