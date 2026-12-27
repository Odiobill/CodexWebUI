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
