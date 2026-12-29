import { z } from "zod"
import { targetSchema } from "./api.js"

export const nameState = targetSchema.extend({ nativeName: z.string().nullable(), title: z.string() })
export const renameInput = targetSchema.extend({ expectedName: z.string().nullable(), name: z.string().trim().min(1) })
export const renameResult = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("saved"), current: nameState }),
  z.strictObject({ status: z.literal("conflict"), current: nameState }),
  z.strictObject({ status: z.literal("uncertain"), current: nameState.optional() }),
])
export type RenameInput = z.infer<typeof renameInput>
export type NameState = z.infer<typeof nameState>
export type RenameResult = z.infer<typeof renameResult>

export const cancelTitleInput = targetSchema.extend({ requestId: z.uuid() })
export const suggestTitleInput = cancelTitleInput.extend({ expectedName: z.string().nullable() })
export const suggestPromptInput = suggestTitleInput.extend({
  sourceTurnId: z.string().min(1), revision: z.int().nonnegative(),
})
export const promptResult = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("suggested"), text: z.string().min(1).max(320) }),
  z.strictObject({ status: z.enum(["abstained", "unavailable", "stale", "busy"]) }),
])
export type PromptResult = z.infer<typeof promptResult>
export const titleResult = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("suggested"), title: z.string() }),
  z.strictObject({ status: z.enum(["abstained", "unavailable", "stale", "busy"]) }),
])
export type TitleResult = z.infer<typeof titleResult>
