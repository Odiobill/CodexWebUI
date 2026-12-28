import { z } from "zod"
import { reviewerSchema, type ReviewerState } from "../../shared/reviewer.js"

export type Observation = Pick<ReviewerState, "observed" | "availability">
export function observedReviewer(raw: unknown): Observation {
  const observed = reviewerSchema.safeParse(raw).data ?? null
  return { observed, availability: observed ? "supported" : raw == null ? "unknown" : "unsupported" }
}
export const settingsUpdate = z.object({
  threadId: z.string().min(1), threadSettings: z.object({ approvalsReviewer: z.string() }),
})
