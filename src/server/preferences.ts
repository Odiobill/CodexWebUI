import type { DatabaseSync } from "node:sqlite"
import { ownerSettingsSchema, type OwnerSettings, type PreferenceEdit } from "../shared/preferences.js"
import { HistoryError } from "./codex/history.js"

export function createPreferences(db: DatabaseSync, titlesAvailable = () => false) {
  const select = db.prepare("SELECT * FROM owner_settings WHERE id=1")
  const reviewer = db.prepare("UPDATE owner_settings SET reviewer=?, reviewer_revision=reviewer_revision+1 WHERE id=1 AND reviewer_revision=?")
  const update = (key: "naming" | "predictions") => db.prepare(`UPDATE owner_settings SET
    ${key}_enabled=?, ${key}_model=CASE WHEN ? THEN ? ELSE ${key}_model END,
    ${key}_revision=${key}_revision+1 WHERE id=1 AND ${key}_revision=?`)
  const assistance = { naming: update("naming"), predictions: update("predictions") }

  function get(): OwnerSettings {
    const row = select.get()!
    return ownerSettingsSchema.parse({
      reviewer: { choice: row.reviewer, revision: row.reviewer_revision },
      naming: { enabled: row.naming_enabled === 1, revision: row.naming_revision,
        ...row.naming_model && { model: row.naming_model } },
      predictions: { enabled: row.predictions_enabled === 1, revision: row.predictions_revision,
        ...row.predictions_model && { model: row.predictions_model } },
    })
  }
  function set(change: PreferenceEdit): OwnerSettings {
    if (change.key !== "reviewer" && change.enabled && !titlesAvailable()) throw new HistoryError(409, "Conversation assistance is unavailable.")
    const result = change.key === "reviewer" ? reviewer.run(change.choice, change.revision)
      : assistance[change.key].run(Number(change.enabled), Number(change.model !== undefined), change.model ?? null, change.revision)
    if (!result.changes) throw new HistoryError(409, "Settings changed. Refresh and review your choice.")
    return get()
  }
  return { get, set }
}
