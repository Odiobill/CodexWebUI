import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { openStore } from "../../src/server/store.js"
import { createPreferences } from "../../src/server/preferences.js"

it("compares only the edited preference revision and persists the committed pair", () => {
  const root = mkdtempSync(join(tmpdir(), "preferences-"))
  let db = openStore(root)
  try {
    const preferences = createPreferences(db)
    expect(preferences.get()).toEqual({ reviewer: { choice: null, revision: 0 }, predictions: { enabled: false, revision: 0 }, naming: { enabled: false, revision: 0 } })
    preferences.set({ key: "reviewer", choice: "auto_review", revision: 0 })
    expect(() => preferences.set({ key: "reviewer", choice: "user", revision: 0 })).toThrow()
    const result = preferences.set({ key: "naming", enabled: false, revision: 0 })
    expect(result).toEqual({ reviewer: { choice: "auto_review", revision: 1 }, predictions: { enabled: false, revision: 0 }, naming: { enabled: false, revision: 1 } })
    db.close()
    db = openStore(root)
    expect(createPreferences(db).get()).toEqual(result)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it("persists independent model choices and allows withdrawal after capability loss", () => {
  const root = mkdtempSync(join(tmpdir(), "preferences-"))
  let db = openStore(root)
  try {
    const p = createPreferences(db, () => true)
    p.set({ key: "predictions", enabled: true, model: "terra", revision: 0 })
    p.set({ key: "naming", enabled: true, model: "luna", revision: 0 })
    db.close()
    db = openStore(root)
    const offline = createPreferences(db)
    expect(offline.get()).toMatchObject({
      predictions: { model: "terra", enabled: true, revision: 1 },
      naming: { model: "luna", enabled: true, revision: 1 },
    })
    expect(() => offline.set({ key: "predictions", enabled: false, revision: 0 })).toThrow()
    expect(offline.set({ key: "predictions", enabled: false, revision: 1 }).predictions)
      .toEqual({ enabled: false, revision: 2, model: "terra" })
    expect(() => offline.set({ key: "predictions", enabled: true, revision: 2 })).toThrow()
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
