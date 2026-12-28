import { createHash, randomBytes, randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { backup, DatabaseSync } from "node:sqlite"
import { expect, it } from "vitest"
import { buildApp } from "../../src/server/app.js"
import { clientInfo } from "../../src/server/codex/protocol.js"
import { readConfig } from "../../src/server/config.js"
import { openStore } from "../../src/server/store.js"

it("reports one release identity even without a connected CLI", async () => {
  const root = mkdtempSync(join(tmpdir(), "web-release-"))
  const config = readConfig({ STATE_DIR: root, ORIGIN: "https://example.test" })
  const db = openStore(root)
  const app = buildApp(config, db)
  try {
    const token = randomBytes(32).toString("base64url")
    const digest = createHash("sha256").update(token).digest("base64url")
    db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(randomUUID(), digest, Date.now() + 60000)
    const result = await app.inject({ url: "/api/about", headers: { cookie: "__Host-session=" + token } })
    expect(result.statusCode).toBe(200)
    const about = result.json()
    expect(about.cliVersion).toBeNull()
    const pkg = JSON.parse(readFileSync("package.json", "utf8"))
    const lock = JSON.parse(readFileSync("package-lock.json", "utf8"))
    expect([pkg.version, lock.version, lock.packages[""].version, clientInfo.version, about.webVersion])
      .toEqual(Array(5).fill("0.2.0"))
  } finally {
    await app.close()
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it("preserves a separate schema 6 backup when upgrading to schema 7", async () => {
  const root = mkdtempSync(join(tmpdir(), "web-upgrade-"))
  const saved = join(root, "backup.sqlite")
  let db = openStore(root)
  try {
    db.exec("DROP TRIGGER invalidate_reviewers; DROP TABLE reviewer_choices; PRAGMA user_version=6")
    db.exec("INSERT INTO owner VALUES (1, 'synthetic')")
    await backup(db, saved)
    db.close()
    db = openStore(root)
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(7)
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
