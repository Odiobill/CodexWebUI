import { z } from "zod"

export function pageSchema<T extends z.ZodType>(item: T) {
  return z.strictObject({ items: z.array(item), next: z.string().nullable() })
}

export type Page<T> = z.infer<ReturnType<typeof pageSchema<z.ZodType<T>>>>

export const targetSchema = z.strictObject({ projectId: z.string(), threadId: z.string() })
export type Target = z.infer<typeof targetSchema>

export const choiceSchema = z.strictObject({ model: z.string(), effort: z.string() })
export type Choice = z.infer<typeof choiceSchema>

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
