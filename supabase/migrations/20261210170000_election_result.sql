-- Seats per party in each election of a council (pipeline/election_history.py,
-- from docs/elections/seats.csv). Same table as the SQLite schema in
-- pipeline/raw_store.py. Published: the results are public statistics.
CREATE TABLE election_result (
  organisation text NOT NULL,
  held_on text NOT NULL,
  party text NOT NULL,
  party_slug text,
  name_fi text,
  name_sv text,
  name_en text,
  seats integer NOT NULL,
  votes integer,
  source text NOT NULL,
  PRIMARY KEY (organisation, held_on, party)
);

ALTER TABLE election_result ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE POLICY "public read" ON election_result FOR SELECT TO anon, authenticated USING (true);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vahti_reader') THEN
    GRANT SELECT ON election_result TO vahti_reader;
    CREATE POLICY "site read" ON election_result FOR SELECT TO vahti_reader USING (true);
  END IF;
END
$$;
