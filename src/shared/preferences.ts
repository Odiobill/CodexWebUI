import { z } from "zod"
import { preferenceSchema } from "./reviewer.js"

const assistance = z.strictObject({ model: z.string().trim().min(1).max(200).nullable().optional(), enabled: z.boolean(), revision: z.int().nonnegative() })
export const ownerSettingsSchema = z.strictObject({ reviewer: preferenceSchema, naming: assistance, predictions: assistance })
export type OwnerSettings = z.infer<typeof ownerSettingsSchema>
export const preferenceEditSchema = z.discriminatedUnion("key", [
  preferenceSchema.extend({ key: z.literal("reviewer") }),
  assistance.extend({ key: z.literal("naming") }),
  assistance.extend({ key: z.literal("predictions") }),
])
export type PreferenceEdit = z.infer<typeof preferenceEditSchema>
