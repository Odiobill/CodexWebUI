import type { DatabaseSync } from "node:sqlite"
import type { Target } from "../shared/api.js"
import { preferenceSchema, type Preference, type Reviewer } from "../shared/reviewer.js"
import { HistoryError } from "./codex/history.js"

export function createReviewers(db: DatabaseSync) {
  const read = db.prepare("SELECT choice,revision FROM reviewer_choices WHERE projectId=? AND threadId=?")
  const write = db.prepare(`INSERT INTO reviewer_choices VALUES (?,?,?,1)
    ON CONFLICT(projectId,threadId) DO UPDATE SET choice=excluded.choice, revision=revision+1`)
  function get({ projectId, threadId }: Target): Preference {
    return preferenceSchema.parse(read.get(projectId, threadId) ?? { choice: null, revision: 0 })
  }
  function check(target: Target, expected: number) {
    const current = get(target)
    if (expected !== current.revision) throw new HistoryError(409, "Approval reviewer changed. Check it before sending.")
    return current
  }
  // The service owns one synchronous connection. Do not yield between check and write.
  function set(target: Target, expected: number, choice: Reviewer | null): Preference {
    check(target, expected)
    write.run(target.projectId, target.threadId, choice)
    return get(target)
  }
  return { get, set, check }
}
