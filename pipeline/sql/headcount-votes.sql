-- just votes debug headcount-votes
-- Each council vote this term whose counts do not come to the council's seats.
-- Seats: the council's current members (not deputies), from the election
-- results where there are any, else from the ballots' rosters, as the site
-- counts them (site/src/seat-figures.ts); Eduskunta 199 or 200. Counts: the
-- stated count, else the named ballots' tally. src says where each of yes /
-- no / blank / absent came from: s stated, b ballots, - neither. A vote with
-- a count left out (a -, or b absent with no one named absent) is only checked
-- to lie between the quorum, two thirds of the seats, and the seats; Eduskunta
-- takes 198 to 200. The same rule as site/src/headcount.ts.
WITH t AS (
  SELECT vote_id,
         COUNT(*) AS ballots,
         SUM(CASE WHEN choice = 'yes' THEN 1 ELSE 0 END) AS y,
         SUM(CASE WHEN choice = 'no' THEN 1 ELSE 0 END) AS n,
         SUM(CASE WHEN choice = 'blank' THEN 1 ELSE 0 END) AS bl,
         SUM(CASE WHEN choice = 'absent' THEN 1 ELSE 0 END) AS ab
    FROM ballot GROUP BY vote_id
), member AS (
  SELECT ms.organisation_id, ms.person_id, MAX(CASE WHEN ms.source = 'election' THEN 1 ELSE 0 END) AS elected
    FROM membership ms
    LEFT JOIN body b ON b.organisation_id = ms.organisation_id AND b.name_fi = ms.body_fi
   WHERE ms.ends_on IS NULL AND ms.role <> 'deputy' AND COALESCE(b.kind, 'council') = 'council'
   GROUP BY ms.organisation_id, ms.person_id
), seats AS (
  SELECT organisation_id,
         CASE WHEN SUM(elected) > 0 THEN SUM(elected) ELSE COUNT(*) END AS seats,
         CASE WHEN SUM(elected) > 0 THEN 'election' ELSE 'ballots' END AS seats_from
    FROM member GROUP BY organisation_id
), v AS (
  SELECT o.slug, m.held_on, ai.section_no, v.seq,
         COALESCE(v.stated_yes, CASE WHEN t.ballots > 0 THEN t.y END) AS yes,
         COALESCE(v.stated_no, CASE WHEN t.ballots > 0 THEN t.n END) AS no,
         COALESCE(v.stated_blank, CASE WHEN t.ballots > 0 THEN t.bl END) AS blank,
         COALESCE(v.stated_absent, CASE WHEN t.ballots > 0 THEN t.ab END) AS absent,
         COALESCE(t.ballots, 0) AS ballots,
         CASE WHEN v.stated_yes IS NOT NULL THEN 's' WHEN t.ballots > 0 THEN 'b' ELSE '-' END
           || CASE WHEN v.stated_no IS NOT NULL THEN 's' WHEN t.ballots > 0 THEN 'b' ELSE '-' END
           || CASE WHEN v.stated_blank IS NOT NULL THEN 's' WHEN t.ballots > 0 THEN 'b' ELSE '-' END
           || CASE WHEN v.stated_absent IS NOT NULL THEN 's' WHEN t.ballots > 0 THEN 'b' ELSE '-' END AS src,
         CASE WHEN v.stated_yes IS NULL AND COALESCE(t.ballots, 0) = 0 THEN 1
              WHEN v.stated_no IS NULL AND COALESCE(t.ballots, 0) = 0 THEN 1
              WHEN v.stated_blank IS NULL AND COALESCE(t.ballots, 0) = 0 THEN 1
              WHEN v.stated_absent IS NULL AND COALESCE(t.ab, 0) = 0 THEN 1
              ELSE 0 END AS part,
         CASE WHEN o.slug = 'eduskunta' THEN 200 ELSE s.seats END AS seats,
         CASE WHEN o.slug = 'eduskunta' THEN 'fixed' ELSE s.seats_from END AS seats_from,
         COALESCE(v.source_url, d.source_url, m.source_url) AS url
    FROM vote v
    JOIN agenda_item ai ON ai.id = v.agenda_item_id
    JOIN meeting m ON m.id = ai.meeting_id
    JOIN body b ON b.id = m.body_id
    JOIN organisation o ON o.id = b.organisation_id
    LEFT JOIN document d ON d.id = ai.document_id
    LEFT JOIN seats s ON s.organisation_id = o.id
    LEFT JOIN t ON t.vote_id = v.id
   WHERE ((b.kind = 'council' AND m.held_on >= '2025-06-01'
           AND (o.kind <> 'county' OR m.held_on >= '2025-10-01'))
          OR (b.kind = 'plenary' AND o.slug = 'eduskunta'))
), w AS (
  SELECT v.*, COALESCE(yes, 0) + COALESCE(no, 0) + COALESCE(blank, 0) + COALESCE(absent, 0) AS total
    FROM v
)
SELECT slug, held_on, section_no AS item, seq, yes, no, blank, absent, src, ballots,
       total - seats AS gap, seats, seats_from, url
  FROM w
 WHERE seats IS NOT NULL
   AND CASE WHEN slug = 'eduskunta' THEN total NOT BETWEEN 198 AND 200
            WHEN part = 1 THEN total > seats OR 3 * total < 2 * seats
            ELSE total <> seats END
 ORDER BY slug, held_on, item, seq;
