-- just votes headcount
-- Council votes this term by total, to compare with each council's seats.
-- The term: municipal councils from 1 June 2025, county councils from
-- 1 October 2025. Each row: an organisation, a total (yes + no + blank +
-- absent, the figure site/src/headcount.ts checks) and how many votes come
-- to it. A stated count wins, else the named ballots' tally. no_absent:
-- votes with neither a stated nor a named absent count.
WITH t AS (
  SELECT vote_id,
         COUNT(*) AS ballots,
         SUM(CASE WHEN choice = 'yes' THEN 1 ELSE 0 END) AS y,
         SUM(CASE WHEN choice = 'no' THEN 1 ELSE 0 END) AS n,
         SUM(CASE WHEN choice = 'blank' THEN 1 ELSE 0 END) AS bl,
         SUM(CASE WHEN choice = 'absent' THEN 1 ELSE 0 END) AS ab
    FROM ballot GROUP BY vote_id
), v AS (
  SELECT o.slug, o.kind,
         COALESCE(v.stated_yes, t.y, 0) + COALESCE(v.stated_no, t.n, 0)
           + COALESCE(v.stated_blank, t.bl, 0) + COALESCE(v.stated_absent, t.ab, 0) AS total,
         CASE WHEN v.stated_absent IS NULL AND COALESCE(t.ab, 0) = 0 THEN 1 ELSE 0 END AS no_absent
    FROM vote v
    JOIN agenda_item ai ON ai.id = v.agenda_item_id
    JOIN meeting m ON m.id = ai.meeting_id
    JOIN body b ON b.id = m.body_id
    JOIN organisation o ON o.id = b.organisation_id
    LEFT JOIN t ON t.vote_id = v.id
   WHERE b.kind = 'council'
     AND m.held_on >= '2025-06-01'
     AND (o.kind <> 'county' OR m.held_on >= '2025-10-01')
)
SELECT slug, kind, total, COUNT(*) AS votes, SUM(no_absent) AS no_absent
  FROM v
 GROUP BY slug, kind, total
 ORDER BY slug, votes DESC;
