-- person.party_id was a copy of the current party that every import had to
-- keep in step. The current party now comes from party_membership alone.
-- A person's current party, from party_membership: an open span first, by
-- source (the Eduskunta roster or a hand-made entry, then the party they vote
-- under in the minutes, then a seat's election list, then a candidacy), else
-- the span that ended last. site/src/db/queries.ts currentParty is the same rule.
CREATE OR REPLACE VIEW current_party WITH (security_invoker = true) AS
SELECT person_id, party_id FROM (
  SELECT person_id, party_id, ROW_NUMBER() OVER (
    PARTITION BY person_id
    ORDER BY CASE WHEN ends_on IS NULL THEN 0 ELSE 1 END,
             CASE WHEN ends_on IS NOT NULL THEN 0
                  WHEN source IN ('eduskunta', 'manual') THEN 0
                  WHEN source = 'ballots' THEN 1
                  WHEN source = 'election' THEN 2 ELSE 3 END,
             COALESCE(ends_on, '') DESC, COALESCE(starts_on, '') DESC, id DESC
  ) AS n
  FROM party_membership
) ranked WHERE n = 1;

ALTER TABLE person DROP COLUMN IF EXISTS party_id;
