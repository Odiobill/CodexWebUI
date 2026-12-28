import { z } from "zod"

const label = z.string().trim().min(1).max(256)
export const pluginRow = z.strictObject({
  name: label, localVersion: label.nullable(), enabled: z.boolean().nullable(),
})
export const inventorySchema = z.strictObject({
  status: z.enum(["complete", "incomplete", "unavailable", "failed"]), rows: z.array(pluginRow).max(500),
})
export const aboutSchema = z.strictObject({ webVersion: label, cliVersion: label.nullable() })
export type Inventory = z.infer<typeof inventorySchema>
export type About = z.infer<typeof aboutSchema>
