import { z } from "zod"

const timestamp = z.int().min(0).max(8.64e15)
const label = z.string().min(1).max(256)
const windowSchema = z.strictObject({
  remaining: z.number().min(0).max(100).nullable(),
  durationMins: z.int().positive().nullable(), resetAtMs: timestamp.nullable(),
})
const creditsSchema = z.strictObject({
  unlimited: z.boolean(), hasCredits: z.boolean(), balance: label.nullable(),
})
export const meterSchema = z.strictObject({
  id: label, label: label.nullable(), observedAt: timestamp,
  primary: windowSchema.nullable(), secondary: windowSchema.nullable(),
  spendControlReached: z.boolean().nullable(),
})
export const usageSchema = z.strictObject({
  meters: z.array(meterSchema).max(64), mainId: label.nullable(), partial: z.boolean(),
  readAt: timestamp.nullable(), plan: label.optional(), credits: creditsSchema.optional(),
  ordinaryUsageAllowed: z.boolean().nullable(),
})
export type Usage = z.infer<typeof usageSchema>
export type Meter = z.infer<typeof meterSchema>
export type UsageWindow = z.infer<typeof windowSchema>
export function severity(left: number) {
  return left <= 10 ? "critical" : left <= 25 ? "warning" : "normal"
}

export const usageRequest = z.strictObject({
  reason: z.enum(["connect", "foreground", "settings", "periodic", "reset", "manual"]),
})
export const usageView = z.strictObject({
  epoch: z.int().nonnegative(), sequence: z.int().nonnegative(), usage: usageSchema.nullable(),
  status: z.enum(["loading", "ready", "unavailable", "failed"]), retryAt: timestamp.nullable(), serverTime: timestamp,
})
export type UsageReason = z.infer<typeof usageRequest>["reason"]
export type UsageView = z.infer<typeof usageView>

export function dueResets(value: Usage | null, now: number) {
  return value?.meters.flatMap(m => (["primary", "secondary"] as const).flatMap(slot => {
    const at = m[slot]?.resetAtMs
    return at != null && at <= now ? [JSON.stringify([m.id, slot, at])] : []
  })) ?? []
}
