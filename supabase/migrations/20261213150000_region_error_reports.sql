-- Error reports from a region's page (/pirha/, /eduskunta/): kind 'region',
-- item the region's slug (site/src/report.ts).
ALTER TABLE feedback.error_report DROP CONSTRAINT IF EXISTS error_report_kind_check;
ALTER TABLE feedback.error_report ADD CONSTRAINT error_report_kind_check
  CHECK (kind IN ('vote', 'person', 'party', 'meeting', 'region', 'general'));
