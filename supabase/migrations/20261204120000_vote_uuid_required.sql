-- Every vote has a uuid, its permanent public address (/aanestykset/<uuid>/).
-- The pipeline sets it on insert and fills older rows when it opens the
-- database (pipeline/votes.py, fill_uuids); this fills any row still
-- without one, the same way, and makes the column required.
--
-- The uuid is uuid5(NAMESPACE, identity), where NAMESPACE is
-- uuid5(NAMESPACE_URL, 'https://github.com/valuhaka/vahti/vote') and the
-- identity is the source's own vote id (eduskunta:55560) or else
-- '<meeting url>#§<section>/<seq>'. Keep both in step with pipeline/votes.py.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;

UPDATE vote v
SET uuid = extensions.uuid_generate_v5(
  '8a1855d9-3ed2-522d-9944-48cc5af24f3d'::uuid,
  COALESCE(NULLIF(v.external_id, ''), m.source_url || '#§' || COALESCE(ai.section_no, '') || '/' || v.seq::text)
)::text
FROM agenda_item ai
JOIN meeting m ON m.id = ai.meeting_id
WHERE ai.id = v.agenda_item_id AND v.uuid IS NULL;

ALTER TABLE vote ALTER COLUMN uuid SET NOT NULL;
