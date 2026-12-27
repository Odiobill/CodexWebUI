import { chmodSync, closeSync, constants, fchmodSync, mkdirSync, openSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

const migrations = [
  // Version 1 reserves the empty schema for the initial service.
  "",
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
