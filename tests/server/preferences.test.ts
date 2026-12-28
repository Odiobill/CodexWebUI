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
    expect(preferences.get()).toEqual({ reviewer: { choice: null, revision: 0 }, naming: { enabled: false, revision: 0 } })
    preferences.set({ key: "reviewer", choice: "auto_review", revision: 0 })
    expect(() => preferences.set({ key: "reviewer", choice: "user", revision: 0 })).toThrow()
    const result = preferences.set({ key: "naming", enabled: false, revision: 0 })
    expect(result).toEqual({ reviewer: { choice: "auto_review", revision: 1 }, naming: { enabled: false, revision: 1 } })
    db.close()
    db = openStore(root)
    expect(createPreferences(db).get()).toEqual(result)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
