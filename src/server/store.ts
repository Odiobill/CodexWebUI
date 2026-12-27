import { chmodSync, closeSync, constants, fchmodSync, mkdirSync, openSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

const migrations = [
  // Version 1 reserves the empty schema for the initial service.
  "",
  `
    CREATE TABLE owner (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      password_hash TEXT NOT NULL
    );
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      token_digest TEXT NOT NULL UNIQUE,
      expires_at INTEGER NOT NULL
    );
  `,
  `
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      source TEXT NOT NULL,
      path TEXT NOT NULL UNIQUE,
      device TEXT NOT NULL,
      inode TEXT NOT NULL,
      UNIQUE (device, inode)
    );
  `,
  `
    CREATE TABLE operations (
      opId TEXT PRIMARY KEY, projectId TEXT NOT NULL, originalThread TEXT,
      threadId TEXT, turnId TEXT, fingerprint TEXT NOT NULL, generation TEXT NOT NULL,
      phase TEXT NOT NULL, state TEXT NOT NULL, settledAt INTEGER
    );
    CREATE INDEX outstanding ON operations(settledAt, projectId, threadId);
    CREATE INDEX byThread ON operations(projectId, threadId);
  `,
  `
    CREATE TABLE completions (
      projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      threadId TEXT NOT NULL, turnId TEXT NOT NULL, unread INTEGER NOT NULL,
      PRIMARY KEY (projectId, threadId)
    );
  `,
  `
    CREATE TABLE choices (
      projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      threadId TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL,
      PRIMARY KEY (projectId, threadId)
    );
  `,
  "ALTER TABLE operations ADD COLUMN imageBytes INTEGER NOT NULL DEFAULT 0",
]

function migrate(db: DatabaseSync) {
  db.exec("BEGIN IMMEDIATE")
  try {
    const version = Number(db.prepare("PRAGMA user_version").get()?.user_version)
    if (version < 0 || version > migrations.length) throw new Error("Unsupported database version")
    for (let index = version; index < migrations.length; index++) {
      db.exec(migrations[index])
      db.exec(`PRAGMA user_version = ${index + 1}`)
    }
    db.exec("COMMIT")
  } catch (error) {
    db.exec("ROLLBACK")
    throw error
  }
}

export function openStore(dir: string): DatabaseSync {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  const path = join(dir, "state.sqlite")
  const file = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600)
  try {
    fchmodSync(file, 0o600)
  } finally {
    closeSync(file)
  }
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true })
  try {
    migrate(db)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
