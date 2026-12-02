BEGIN;
CREATE TABLE IF NOT EXISTS examples (
  id integer PRIMARY KEY,
  name text NOT NULL
);
INSERT INTO examples (id, name) VALUES (1, 'Synthetic example')
ON CONFLICT (id) DO NOTHING;
COMMIT;
