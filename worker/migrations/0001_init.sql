-- Stocked's database on Cloudflare D1 (docs/adr/0001-cloudflare-stack.md). Every Firestore document becomes one
-- row, its path kept as it was ("households/H/items/X"), its fields as JSON. A deleted document stays as a row with
-- no data for a while, so a phone that was offline learns about the delete when it syncs.
CREATE TABLE IF NOT EXISTS docs (
  path TEXT PRIMARY KEY,
  coll TEXT NOT NULL,
  data TEXT,
  rev INTEGER NOT NULL,
  at INTEGER NOT NULL,
  who TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS docs_rev ON docs (rev);
CREATE INDEX IF NOT EXISTS docs_coll ON docs (coll);

-- The last revision handed out. Only the household's Durable Object writes, one write at a time.
CREATE TABLE IF NOT EXISTS seq (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  n INTEGER NOT NULL
);
INSERT OR IGNORE INTO seq (id, n) VALUES (1, 0);

-- Writes already applied, by the id the phone gave them, so a write resent after a dropped answer isn't done twice.
CREATE TABLE IF NOT EXISTS writes (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS writes_at ON writes (at);
