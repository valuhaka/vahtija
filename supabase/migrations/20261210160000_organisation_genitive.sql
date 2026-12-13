-- An organisation's name in the Finnish genitive, as it stands before a
-- body's name: "Tampereen" kaupunginvaltuusto, "Pirkanmaan" aluevaltuusto.
-- The site writes an authority's name with it ("Tampereen
-- kaupunginvaltuusto", not "Tampere, Kaupunginvaltuusto"). Null where there
-- is no such form. The pipeline fills it (pipeline/genitives.py, from
-- pipeline/config/genitives.csv) whenever it opens the database.
ALTER TABLE organisation ADD COLUMN IF NOT EXISTS genitive_fi text;

-- One organisation per genitive, so that one authority name never points
-- at two places.
CREATE UNIQUE INDEX IF NOT EXISTS organisation_genitive_fi
  ON organisation (genitive_fi) WHERE genitive_fi IS NOT NULL;
