// The instance's tables as a new database gets them (docs/plans/n3-instance.md, section 4.9).
// Every time is text in the wire's form, which sorts as text, and every document is kept as
// the bytes it was verified as. A later change is a migration (`migrations/index.ts`), never
// an edit here.

export const BASELINE_VERSION = 1

export const BASELINE_SCHEMA = `
CREATE TABLE authors (
  author        TEXT PRIMARY KEY,
  blocks        INTEGER NOT NULL DEFAULT 0,
  bytes         INTEGER NOT NULL DEFAULT 0,
  not_before    TEXT,
  release       BLOB,
  registered_at TEXT NOT NULL
) STRICT;

CREATE TABLE handles (
  name        TEXT PRIMARY KEY,
  author      TEXT NOT NULL REFERENCES authors(author),
  state       TEXT NOT NULL CHECK (state IN ('current', 'former', 'released')),
  claimed_at  TEXT NOT NULL,
  document    BLOB NOT NULL,
  received_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX handles_current ON handles(author) WHERE state = 'current';
CREATE INDEX handles_author ON handles(author);

CREATE TABLE blocks (
  author      TEXT NOT NULL REFERENCES authors(author),
  id          TEXT NOT NULL,
  state       TEXT NOT NULL CHECK (state IN ('published', 'unpublished')),
  signed_at   TEXT NOT NULL,
  fingerprint TEXT,
  signer      TEXT NOT NULL,
  device      TEXT NOT NULL,
  bytes       INTEGER NOT NULL,
  document    BLOB NOT NULL,
  received_at TEXT NOT NULL,
  PRIMARY KEY (author, id)
) STRICT;
CREATE INDEX blocks_signer_device ON blocks(signer, device);

CREATE TABLE devices (
  person        TEXT NOT NULL,
  device        TEXT NOT NULL,
  statement     BLOB NOT NULL,
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (person, device)
) STRICT;

CREATE TABLE removals (
  person      TEXT NOT NULL,
  device      TEXT NOT NULL,
  removal     BLOB NOT NULL,
  received_at TEXT NOT NULL,
  PRIMARY KEY (person, device)
) STRICT;

CREATE TABLE profiles (
  author      TEXT PRIMARY KEY REFERENCES authors(author),
  issued_at   TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  signer      TEXT NOT NULL,
  device      TEXT NOT NULL,
  document    BLOB NOT NULL,
  received_at TEXT NOT NULL
) STRICT;
`
