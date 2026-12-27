import { mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { buildApp } from "../../src/server/app.js"
import { readConfig } from "../../src/server/config.js"
import { openStore } from "../../src/server/store.js"

it("boots twice on one private state directory", async () => {
  const root = mkdtempSync(join(tmpdir(), "codex-web-ui-"))
  const env = { ORIGIN: "https://example.test", STATE_DIR: join(root, "state") }
  try {
    const config = readConfig(env)
    const first = openStore(config.stateDir)
    const firstVersion = first.prepare("PRAGMA user_version").get()?.user_version
    first.close()

    const db = openStore(config.stateDir)
    const app = buildApp(config, db)
    try {
      const secondVersion = db.prepare("PRAGMA user_version").get()?.user_version
      expect(firstVersion).toBeGreaterThan(0)
      expect(secondVersion).toBe(firstVersion)
      expect(db.prepare("PRAGMA foreign_keys").get()?.foreign_keys).toBe(1)
      expect(statSync(config.stateDir).mode & 0o777).toBe(0o700)
      expect(statSync(join(config.stateDir, "state.sqlite")).mode & 0o777).toBe(0o600)
      expect((await app.inject("/ready")).statusCode).toBe(200)
      expect((await app.inject("/api/missing")).statusCode).toBe(404)
      expect(() => readConfig({ ...env, HOST: "0.0.0.0" })).toThrow()
    } finally {
      await app.close()
      db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it("requires an HTTPS origin and a private listener", () => {
  const env = { ORIGIN: "https://example.test" }
  expect(readConfig(env)).toMatchObject({ host: "127.0.0.1", port: 8787, codexPath: "codex" })
  expect(readConfig({ ...env, HOST: "10.1.2.3" }).host).toBe("10.1.2.3")
  expect(readConfig({ ...env, HOST: "0:0:0:0:0:0:0:1" }).host).toBe("::1")
  expect(() => readConfig({ ...env, HOST: "0:0:0:0:0:0:0:0" })).toThrow()
  expect(() => readConfig({ ...env, HOST: "00fc::1" })).toThrow()
  expect(() => readConfig({})).toThrow()
  expect(() => readConfig({ ORIGIN: "http://example.test" })).toThrow()
  expect(() => readConfig({ ...env, HOST: "172.32.0.1" })).toThrow()
  expect(() => readConfig({ ...env, PORT: "65536" })).toThrow()
})
