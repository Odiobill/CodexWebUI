import { z } from "zod"

export const reviewerSchema = z.enum(["user", "auto_review"])
export type Reviewer = z.infer<typeof reviewerSchema>
export const preferenceSchema = z.strictObject({
  choice: reviewerSchema.nullable(), revision: z.int().nonnegative(),
})
export type Preference = z.infer<typeof preferenceSchema>
export const reviewerState = preferenceSchema.extend({
  observed: reviewerSchema.nullable(),
  availability: z.enum(["unknown", "supported", "restricted", "unsupported"]),
})
export type ReviewerState = z.infer<typeof reviewerState>

export function resolveReviewer(local: Preference, global: Preference): Reviewer | null {
  return local.choice ?? global.choice
}
