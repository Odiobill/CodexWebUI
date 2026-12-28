import { z } from "zod"
import { targetSchema } from "./api.js"

const label = z.string().min(1).max(64)
export const agentViewSchema = z.strictObject({
  agentToken: z.uuid(), turnToken: z.uuid(), label, via: label.optional(), role: label.optional(),
  task: z.string().min(1).max(120).optional(),
  state: z.enum(["working", "waiting", "stopping", "unknown"]),
})
export const activitySchema = z.strictObject({
  target: targetSchema, agents: z.array(agentViewSchema).max(128),
  parent: z.enum(["working", "completed", "interrupted", "failed", "unknown"]),
})
export type AgentView = z.infer<typeof agentViewSchema>
export type Activity = z.infer<typeof activitySchema>
