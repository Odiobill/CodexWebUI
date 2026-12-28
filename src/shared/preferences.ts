import { z } from "zod"
import { preferenceSchema } from "./reviewer.js"

const naming = z.strictObject({ enabled: z.boolean(), revision: z.int().nonnegative() })
export const ownerSettingsSchema = z.strictObject({ reviewer: preferenceSchema, naming })
export type OwnerSettings = z.infer<typeof ownerSettingsSchema>
export const preferenceEditSchema = z.discriminatedUnion("key", [
  preferenceSchema.extend({ key: z.literal("reviewer") }),
  naming.extend({ key: z.literal("naming") }),
])
export type PreferenceEdit = z.infer<typeof preferenceEditSchema>
