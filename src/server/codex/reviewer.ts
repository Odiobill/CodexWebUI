import { z } from "zod"
import { HistoryError } from "./history.js"
import { resolveReviewer, type Preference, reviewerSchema, type ReviewerState } from "../../shared/reviewer.js"

export type Observation = Pick<ReviewerState, "observed" | "availability">
export function observedReviewer(raw: unknown): Observation {
  const observed = reviewerSchema.safeParse(raw).data ?? null
  return { observed, availability: observed ? "supported" : raw == null ? "unknown" : "unsupported" }
}
export const settingsUpdate = z.object({
  threadId: z.string().min(1), threadSettings: z.object({ approvalsReviewer: z.string() }),
})

export function checkReviewerIntent(local: Preference, global: Preference, defaultRevision?: number) {
  if (local.choice && defaultRevision !== undefined) throw new HistoryError(400, "Unexpected default reviewer revision")
  // Older clients could only have reviewed native inheritance before the first global edit.
  if (!local.choice && global.revision !== (defaultRevision ?? 0)) {
    throw new HistoryError(409, "Default approval reviewer changed. Refresh and review it before sending.")
  }
  return resolveReviewer(local, global)
}
