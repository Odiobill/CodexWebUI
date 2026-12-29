import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { buildApp } from "../../src/server/app.js"
import { readConfig } from "../../src/server/config.js"
import { openStore } from "../../src/server/store.js"

it("serves only public, uncached shells at canonical artifact paths", async () => {
  const root = mkdtempSync(join(tmpdir(), "artifact-shell-"))
  const webRoot = join(root, "web")
  mkdirSync(webRoot)
  const shell = '<div id="root"></div><script src="/assets/app.js"></script>'
  writeFileSync(join(webRoot, "index.html"), shell)
  const config = readConfig({ ORIGIN: "https://example.test", STATE_DIR: join(root, "state") })
  const db = openStore(config.stateDir)
  const app = buildApp(config, db, { webRoot })
  const id = "a".repeat(32)
  try {
    for (const path of [id, "loading"]) {
      const response = await app.inject("/artifacts/" + path)
      expect(response.statusCode).toBe(200)
      expect(response.headers).toMatchObject({ "cache-control": "no-store", "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff", "content-type": expect.stringContaining("text/html") })
      if (path === id) expect(response.body).toBe(shell)
      else {
        expect(response.body).toMatch(/loading/i)
        expect(response.body).not.toMatch(/script|iframe|form/i)
      }
    }
    for (const path of ["short", id + "/", id + "?next=evil", "loading?next=evil", "%61" + id.slice(1)]) {
      expect((await app.inject("/artifacts/" + path)).statusCode).toBe(404)
    }
  } finally {
    await app.close()
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
