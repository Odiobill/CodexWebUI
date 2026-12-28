import type { DatabaseSync } from "node:sqlite"
import { ownerSettingsSchema, type OwnerSettings, type PreferenceEdit } from "../shared/preferences.js"
import { HistoryError } from "./codex/history.js"

export function createPreferences(db: DatabaseSync, titlesAvailable = () => false) {
  const select = db.prepare("SELECT * FROM owner_settings WHERE id=1")
  const reviewer = db.prepare("UPDATE owner_settings SET reviewer=?, reviewer_revision=reviewer_revision+1 WHERE id=1 AND reviewer_revision=?")
  const naming = db.prepare("UPDATE owner_settings SET naming_enabled=?, naming_revision=naming_revision+1 WHERE id=1 AND naming_revision=?")

  function get(): OwnerSettings {
    const row = select.get()!
    return ownerSettingsSchema.parse({
      reviewer: { choice: row.reviewer, revision: row.reviewer_revision },
      naming: { enabled: row.naming_enabled === 1, revision: row.naming_revision },
    })
  }
  function set(change: PreferenceEdit): OwnerSettings {
    if (change.key === "naming" && change.enabled && !titlesAvailable()) throw new HistoryError(409, "Automatic naming is unavailable.")
    const result = change.key === "reviewer" ? reviewer.run(change.choice, change.revision)
      : naming.run(Number(change.enabled), change.revision)
    if (!result.changes) throw new HistoryError(409, "Settings changed. Refresh and review your choice.")
    return get()
  }
  return { get, set }
}
