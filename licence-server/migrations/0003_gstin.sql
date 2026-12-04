-- GSTIN lookups for the desktop app, cached so a party looked up twice
-- costs one paid verification.
CREATE TABLE gstin_cache (
  gstin TEXT PRIMARY KEY,
  found INTEGER NOT NULL,
  details_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);
