import { z } from "zod"

export type CommandProblem = "missingChoices" | "invalidChoices" | "unsupportedScope" | "terminalInput" | "humanCheckpoint"

const id = z.string().min(1)
const path = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("path"), path: id }),
  z.strictObject({ type: z.literal("glob_pattern"), pattern: id }),
  z.strictObject({ type: z.literal("special"), value: z.union([
    z.strictObject({ kind: z.enum(["root", "minimal", "tmpdir", "slash_tmp"]) }),
    z.strictObject({ kind: z.literal("project_roots"), subpath: z.string().nullish() }),
  ]) }),
])
export const permissionsSchema = z.strictObject({
  network: z.strictObject({ enabled: z.boolean().nullish() }).nullish(),
  fileSystem: z.strictObject({
    entries: z.array(z.strictObject({ access: z.enum(["read", "write", "deny"]), path })).nullish(),
    globScanMaxDepth: z.int().positive().nullish(), read: z.array(id).nullish(), write: z.array(id).nullish(),
  }).nullish(),
})

const nonblank = z.string().refine(value => value.trim().length > 0)
export const simpleCommandSchema = z.enum(["accept", "acceptForSession", "decline", "cancel"])
export const prefixSchema = z.array(z.string()).min(1).refine(args => !!args[0]?.trim())
export const networkRuleSchema = z.strictObject({ host: nonblank, action: z.enum(["allow", "deny"]) })

export const commandScopeSchema = z.strictObject({
  kind: z.literal("command"),
  itemId: id, startedAtMs: z.int(),
  approvalId: z.string().nullish(), environmentId: z.string().nullish(),
  reason: z.string().nullish(), command: z.string().nullish(), cwd: z.string().nullish(),
  networkApprovalContext: z.strictObject({
    host: nonblank, protocol: z.enum(["http", "https", "socks5Tcp", "socks5Udp"]),
  }).nullish(),
  additionalPermissions: permissionsSchema.nullish(),
})

const option = z.discriminatedUnion("kind", [
  z.strictObject({ kind: simpleCommandSchema }),
  z.strictObject({ kind: z.literal("exec"), prefix: prefixSchema }),
  networkRuleSchema.extend({ kind: z.literal("network") }),
])
export const commandViewSchema = z.strictObject({
  scope: commandScopeSchema,
  options: z.array(option).min(1),
}).refine(({ scope }) => scope.networkApprovalContext != null || !!scope.command?.trim())
export type CommandView = z.infer<typeof commandViewSchema>

const selection = z.strictObject({ action: z.literal("command"), index: z.int().nonnegative() })
export const commandSelectionSchema = z.union([selection, selection.extend({ confirmed: z.literal(true) })])
export type CommandSelection = z.infer<typeof commandSelectionSchema>
