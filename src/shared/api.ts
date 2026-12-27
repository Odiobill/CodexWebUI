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
