-- just votes dissent
-- Members who vote most often against their party's plurality.
-- A dissent: a present ballot whose choice differs from the plurality of
-- the member's party in that vote (the site's rule).
-- A party split evenly between its top choices has no plurality there.
WITH counts AS (
  SELECT vote_id, party, choice, COUNT(*) AS n
    FROM ballot WHERE party IS NOT NULL AND choice <> 'absent'
   GROUP BY vote_id, party, choice
), ranked AS (
  SELECT vote_id, party, choice,
         RANK() OVER (PARTITION BY vote_id, party ORDER BY n DESC) AS r
    FROM counts
), majority AS (
  SELECT vote_id, party, MIN(choice) AS choice
    FROM ranked WHERE r = 1
   GROUP BY vote_id, party HAVING COUNT(*) = 1
)
SELECT b.name, b.party,
       COUNT(*) AS present,
       SUM(CASE WHEN b.choice <> m.choice THEN 1 ELSE 0 END) AS dissents
  FROM ballot b JOIN majority m ON m.vote_id = b.vote_id AND m.party = b.party
 WHERE b.choice <> 'absent'
 GROUP BY b.name, b.party
 ORDER BY dissents DESC, b.name
 LIMIT 40;
