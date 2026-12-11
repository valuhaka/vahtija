-- Local lists (valitsijayhdistykset, yhteislistat) of the municipal
-- election become groups of their own (pipeline/kuntavaalit_import.py), so
-- their councillors show the list instead of no party. 'party' is a party
-- (pipeline/config/parties.yaml, or one added from text); 'local' a list in
-- one municipality, kept out of the national party lists on the site.
ALTER TABLE party ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'party';
