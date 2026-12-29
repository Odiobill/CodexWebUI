import { createHash, randomBytes, randomUUID } from "node:crypto"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { backup, DatabaseSync } from "node:sqlite"
import { expect, it } from "vitest"
import { buildApp } from "../../src/server/app.js"
import { clientInfo } from "../../src/server/codex/protocol.js"
import { readConfig } from "../../src/server/config.js"
import { createPreferences } from "../../src/server/preferences.js"
import { openStore } from "../../src/server/store.js"

it("reports one 0.5.0 identity with and without Codex", async () => {
  const root = mkdtempSync(join(tmpdir(), "web-release-"))
  const codexPath = join(root, "fixture.mjs")
  copyFileSync(new URL("../fixtures/fake-codex.mjs", import.meta.url), codexPath)
  const config = readConfig({ CODEX_PATH: codexPath, STATE_DIR: root, ORIGIN: "https://example.test" })
  const db = openStore(root)
  const app = buildApp(config, db)
  try {
    const token = randomBytes(32).toString("base64url")
    const digest = createHash("sha256").update(token).digest("base64url")
    db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(randomUUID(), digest, Date.now() + 60000)
    const readAbout = () => app.inject({ url: "/api/about", headers: { cookie: "__Host-session=" + token } })
    const result = await readAbout()
    expect(result.statusCode).toBe(200)
    const about = result.json()
    expect(about.cliVersion).toBeNull()
    const pkg = JSON.parse(readFileSync("package.json", "utf8"))
    const lock = JSON.parse(readFileSync("package-lock.json", "utf8"))
    expect([pkg.version, lock.version, lock.packages[""].version, clientInfo.version, about.webVersion])
      .toEqual(Array(5).fill("0.5.0"))
    await app.runtime.retry()
    expect(await app.runtime.current?.call("fixture/clientVersion", {})).toBe("0.5.0")
    expect((await readAbout()).json().webVersion).toBe("0.5.0")
  } finally {
    await app.close()
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it("preserves a separate schema 6 backup when upgrading to the current schema", async () => {
  const root = mkdtempSync(join(tmpdir(), "web-upgrade-"))
  const saved = join(root, "backup.sqlite")
  let db = openStore(root)
  try {
    db.exec(`DROP TRIGGER invalidate_artifacts; DROP TABLE artifacts;
      DROP TABLE IF EXISTS owner_settings; DROP TRIGGER invalidate_reviewers; DROP TABLE reviewer_choices; PRAGMA user_version=6`)
    db.exec("INSERT INTO owner VALUES (1, 'synthetic')")
    await backup(db, saved)
    db.close()
    db = openStore(root)
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(10)
    expect(db.prepare("SELECT password_hash FROM owner").get()?.password_hash).toBe("synthetic")
    db.exec("DELETE FROM owner")
    db.close()
    db = new DatabaseSync(saved, { readOnly: true })
    expect(db.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok")
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(6)
    expect(db.prepare("SELECT password_hash FROM owner").get()?.password_hash).toBe("synthetic")
  } finally {
    if (db.isOpen) db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it("upgrades schema 7 without changing explicit reviewer choices", async () => {
  const root = mkdtempSync(join(tmpdir(), "web-upgrade-"))
  const restore = join(root, "restore")
  mkdirSync(restore)
  let db = openStore(root)
  const choices = () => db.prepare("SELECT choice,revision FROM reviewer_choices ORDER BY threadId").all()
  try {
    db.exec(`DROP TRIGGER invalidate_artifacts; DROP TABLE artifacts; DROP TABLE IF EXISTS owner_settings; PRAGMA user_version=7;
      INSERT INTO owner VALUES(1,'synthetic');
      INSERT INTO projects VALUES('p','project','source','/example','1','2');
      INSERT INTO reviewer_choices VALUES('p','a','auto_review',2),('p','b','user',3),('p','c',NULL,4);`)
    const original = choices()
    const saved = join(root, "backup.sqlite")
    await backup(db, saved)
    db.close()
    db = openStore(root)
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(10)
    expect(createPreferences(db).get()).toEqual({ reviewer: { choice: null, revision: 0 }, predictions: { enabled: false, revision: 0 }, naming: { enabled: false, revision: 0 } })
    expect(choices()).toEqual(original)
    expect(db.prepare("SELECT * FROM owner").get()).toMatchObject({ password_hash: "synthetic" })
    expect(db.prepare("SELECT name FROM projects").get()?.name).toBe("project")
    db.exec("UPDATE projects SET inode='3'")
    expect(choices()).toEqual([3, 4, 5].map(revision => ({ choice: null, revision })))
    db.close()
    db = openStore(root)
    expect(choices()[0]).toEqual({ choice: null, revision: 3 })
    db.close()
    copyFileSync(saved, join(restore, "state.sqlite"))
    db = new DatabaseSync(join(restore, "state.sqlite"), { readOnly: true })
    expect(db.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok")
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(7)
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name='owner_settings'").get()).toBeUndefined()
    expect(choices()).toEqual(original)
    db.close()
    db = openStore(restore)
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(10)
    expect(choices()).toEqual(original)
  } finally {
    if (db.isOpen) db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it("requires fresh consent when upgrading a schema 9 owner with naming enabled", () => {
  const root = mkdtempSync(join(tmpdir(), "web-consent-"))
  let db = openStore(root)
  try {
    db.exec(`ALTER TABLE owner_settings DROP COLUMN naming_model;
      ALTER TABLE owner_settings DROP COLUMN predictions_enabled;
      ALTER TABLE owner_settings DROP COLUMN predictions_revision;
      ALTER TABLE owner_settings DROP COLUMN predictions_model;
      UPDATE owner_settings SET naming_enabled=1, naming_revision=5, reviewer='user', reviewer_revision=2;
      INSERT INTO projects VALUES('p','project','source','/example','1','2');
      INSERT INTO artifacts VALUES('bookmark','p','thread','turn','item','file',1,'digest');
      PRAGMA user_version=9`)
    db.close()
    db = openStore(root)
    expect(createPreferences(db).get()).toEqual({ reviewer: { choice: "user", revision: 2 },
      naming: { enabled: false, revision: 6 }, predictions: { enabled: false, revision: 0 } })
    expect(db.prepare("SELECT id FROM artifacts").get()?.id).toBe("bookmark")
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
