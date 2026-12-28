import { reviewerSchema } from "./reviewer.js"
import { z } from "zod"

export function pageSchema<T extends z.ZodType>(item: T) {
  return z.strictObject({ items: z.array(item), next: z.string().nullable() })
}

export type Page<T> = z.infer<ReturnType<typeof pageSchema<z.ZodType<T>>>>

export const targetSchema = z.strictObject({ projectId: z.string(), threadId: z.string() })
export type Target = z.infer<typeof targetSchema>

export const historyQuerySchema = z.strictObject({ cursor: z.string().min(1).max(4096).optional() })
export const threadSearchSchema = historyQuerySchema.extend({ q: z.string().trim().max(512) })

export const summarySchema = targetSchema.extend({
  title: z.string(),
  updatedAt: z.int(),
  state: z.enum(["idle", "active", "waiting", "systemError"]),
})
export type Summary = z.infer<typeof summarySchema>

export const itemSchema = z.strictObject({
  clientId: z.string().optional(),
  id: z.string().min(1),
  type: z.string().min(1),
  text: z.string(),
  images: z.array(z.string().nullable()).optional(),
  output: z.string().optional(),
  status: z.string().optional(),
  exitCode: z.int().nullable().optional(),
})
export type Item = z.infer<typeof itemSchema>

export const turnSchema = z.strictObject({
  id: z.string().min(1),
  state: z.enum(["completed", "interrupted", "failed", "inProgress"]),
  items: z.array(itemSchema),
})
export type Turn = z.infer<typeof turnSchema>

const option = z.string().min(1)
export const choiceSchema = z.strictObject({ model: option, effort: option })
export type Choice = z.infer<typeof choiceSchema>
export const modelQuerySchema = z.strictObject({ projectId: option.optional(), threadId: option.optional() })
  .refine(query => !query.threadId || !!query.projectId)
export const setChoiceSchema = z.strictObject({ projectId: option, threadId: option, choice: choiceSchema })
export const modelOptionsSchema = z.strictObject({
  models: z.array(z.strictObject({ model: option, name: option, efforts: z.array(option).min(1), defaultEffort: option })),
  defaultReviewer: reviewerSchema.nullable().optional(), unsupportedReviewer: z.boolean().optional(),
  effective: choiceSchema, fallback: z.boolean(),
})
export type ModelOptions = z.infer<typeof modelOptionsSchema>

export const failureSchema = z.strictObject({
  code: z.string(),
  message: z.string(),
  retryable: z.boolean(),
})
export type Failure = z.infer<typeof failureSchema>

export const loginSchema = z.strictObject({ password: z.string().min(1) })
export type Login = z.infer<typeof loginSchema>

export const sessionSchema = z.strictObject({
  id: z.string(),
  expiresAt: z.int(),
  csrfToken: z.string(),
})
export type Session = z.infer<typeof sessionSchema>

export const projectSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  available: z.boolean(),
})
export type Project = z.infer<typeof projectSchema>

export const previewInputSchema = z.strictObject({
  path: z.string().min(1).refine(path => !path.includes("\0")),
  create: z.boolean(),
})
export type PreviewInput = z.infer<typeof previewInputSchema>

export const previewSchema = previewInputSchema.extend({ handle: z.string().min(1) })
export type Preview = z.infer<typeof previewSchema>

export const renameProjectSchema = z.strictObject({ name: z.string().trim().min(1) })
export type RenameProject = z.infer<typeof renameProjectSchema>

export const registerProjectSchema = renameProjectSchema.extend({ preview: previewSchema })
export type RegisterProject = z.infer<typeof registerProjectSchema>

export const reconnectProjectSchema = z.strictObject({ preview: previewSchema })
export type ReconnectProject = z.infer<typeof reconnectProjectSchema>

export const operationIdSchema = z.uuid().toLowerCase()
export const imageLimit = 4
export const imageBytes = 10 * 1024 * 1024
export const imageTypes = ["image/png", "image/jpeg", "image/webp"]
const imageInputSchema = z.strictObject({ type: z.literal("image"), url: z.string() })
export type ImageInput = z.infer<typeof imageInputSchema>

export const sendFieldsSchema = z.strictObject({
  opId: operationIdSchema,
  projectId: z.string().min(1),
  threadId: z.string().min(1).optional(),
  expectedTurnId: z.string().min(1).optional(),
  text: z.string(),
  choice: choiceSchema.optional(),
  draftReviewer: reviewerSchema.optional(),
  reviewerRevision: z.int().nonnegative().optional(),
  defaultReviewerRevision: z.int().nonnegative().optional(),
})
export const sendSchema = sendFieldsSchema.extend({
  images: z.array(imageInputSchema).min(1).max(imageLimit).optional(),
}).refine(value => (!value.expectedTurnId || !!value.threadId) &&
  (value.defaultReviewerRevision === undefined ||
    (!value.expectedTurnId && !value.draftReviewer && (!value.threadId || value.reviewerRevision !== undefined))) &&
  (value.draftReviewer === undefined || !value.threadId) &&
  (value.reviewerRevision === undefined || (!!value.threadId && !value.expectedTurnId)) &&
  (!!value.text.trim() || !!(value.threadId && value.images)))
export type Send = z.infer<typeof sendSchema>

export const receiptSchema = z.strictObject({
  opId: operationIdSchema,
  projectId: z.string().min(1).optional(),
  firstSend: z.boolean().optional(),
  state: z.enum(["pending", "accepted", "rejected", "uncertain"]),
  threadId: z.string().min(1).optional(),
  turnId: z.string().min(1).optional(),
})
export type Receipt = z.infer<typeof receiptSchema>

export const stopSchema = targetSchema.extend({ turnId: z.string().min(1) })
