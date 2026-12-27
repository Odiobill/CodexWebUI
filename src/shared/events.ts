import { z } from "zod"
import { targetSchema } from "./api.js"

const id = z.string().min(1)
export const requestKeySchema = targetSchema.extend({ generation: id, token: z.uuid(), requestId: z.union([z.string(), z.int()]) })
export type RequestKey = z.infer<typeof requestKeySchema>
const simple = z.enum(["accept", "acceptForSession", "decline", "cancel", "execpolicy", "turn", "session"])
const name = id.refine(value => !["__proto__", "constructor", "prototype"].includes(value))
const value = z.union([z.string(), z.boolean(), z.number(), z.array(z.string())])
export const decisionSchema = z.union([
  z.strictObject({ action: simple }),
  z.strictObject({ action: z.literal("network"), index: z.int().nonnegative() }),
  z.strictObject({ action: z.literal("accept"), values: z.record(name, value) }),
  z.strictObject({ action: z.literal("submit"), values: z.record(name, z.string()) }),
])
export type Decision = z.infer<typeof decisionSchema>
export const answerSchema = z.strictObject({ key: requestKeySchema, decision: decisionSchema })

const label = { title: z.string().nullish(), description: z.string().nullish() }
const options = z.array(z.strictObject({ const: z.string(), title: z.string() })).min(1)
const strings = z.array(z.string()).min(1)
const limit = z.int().nonnegative().nullish()
const string = { ...label, type: z.literal("string"), default: z.string().nullish() }
const field = z.union([
  z.strictObject({ ...label, type: z.literal("boolean"), default: z.boolean().nullish() }),
  z.strictObject({ ...label, type: z.enum(["number", "integer"]), default: z.number().nullish(),
    minimum: z.number().nullish(), maximum: z.number().nullish() }),
  z.strictObject({ ...string, minLength: limit, maxLength: limit,
    format: z.enum(["email", "uri", "date", "date-time"]).nullish() }),
  z.strictObject({ ...string, enum: strings, enumNames: strings.nullish() }),
  z.strictObject({ ...string, oneOf: options }),
  z.strictObject({ ...label, type: z.literal("array"), default: z.array(z.string()).nullish(),
    minItems: limit, maxItems: limit, items: z.union([
      z.strictObject({ type: z.literal("string"), enum: strings }), z.strictObject({ anyOf: options }),
    ]) }),
])
export const formSchema = z.strictObject({
  $schema: z.string().nullish(), type: z.literal("object"), properties: z.record(name, field), required: z.array(name).nullish(),
}).refine(form => form.required?.every(key => Object.hasOwn(form.properties, key)) ?? true)

export const questionsSchema = z.array(z.strictObject({
  id: name, header: z.string(), question: z.string(), isSecret: z.boolean().default(false), isOther: z.boolean().default(false),
  options: z.array(z.strictObject({ label: z.string(), description: z.string() })).nullish(),
})).min(1).refine(rows => new Set(rows.map(q => q.id)).size === rows.length)

const path = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("path"), path: id }),
  z.strictObject({ type: z.literal("glob_pattern"), pattern: id }),
  z.strictObject({ type: z.literal("special"), value: z.union([
    z.strictObject({ kind: z.enum(["root", "minimal", "tmpdir", "slash_tmp"]) }),
    z.strictObject({ kind: z.literal("project_roots"), subpath: z.string().nullish() }),
    z.strictObject({ kind: z.literal("unknown"), path: id, subpath: z.string().nullish() }),
  ]) }),
])
const permissions = z.strictObject({
  network: z.strictObject({ enabled: z.boolean().nullish() }).nullish(),
  fileSystem: z.strictObject({
    entries: z.array(z.strictObject({ access: z.enum(["read", "write", "deny"]), path })).nullish(),
    globScanMaxDepth: z.int().positive().nullish(), read: z.array(id).nullish(), write: z.array(id).nullish(),
  }).nullish(),
})
const approval = { itemId: id, startedAtMs: z.int(), reason: z.string().nullish() }
const environmentId = z.string().nullish()
const commandScope = z.strictObject({
  ...approval, environmentId, approvalId: z.string().nullish(), kind: z.enum(["command", "writeStdin", "humanCommand"]).default("command"),
  command: z.string().nullish(), cwd: z.string().nullish(), commandActions: z.array(z.json()).nullish(),
  networkApprovalContext: z.strictObject({ host: id, protocol: z.enum(["http", "https", "socks5Tcp", "socks5Udp"]) }).nullish(),
  proposedExecpolicyAmendment: strings.nullish(),
  proposedNetworkPolicyAmendments: z.array(z.strictObject({ host: id, action: z.enum(["allow", "deny"]) })).nullish(),
})
const base = requestKeySchema.extend({
  turnId: id.nullable(), text: z.string(), decisions: z.array(z.union([simple, z.enum(["network", "submit"])])),
})
export const pendingSchema = z.discriminatedUnion("kind", [
  base.extend({ kind: z.literal("command"), scope: commandScope }),
  base.extend({ kind: z.literal("file"), scope: z.strictObject({ ...approval, grantRoot: z.string().nullish() }) }),
  base.extend({ kind: z.literal("permissions"), scope: z.strictObject({ ...approval, environmentId, cwd: id, permissions }) }),
  base.extend({ kind: z.literal("input"), scope: z.strictObject({ itemId: id, isBlocking: z.boolean(), autoResolutionMs: limit }),
    fields: questionsSchema }),
  base.extend({ kind: z.literal("mcp"), scope: z.strictObject({ serverName: id, environmentId,
    mode: z.enum(["form", "openai/form", "openaiForm"]) }), fields: formSchema }),
])
export type Pending = z.infer<typeof pendingSchema>
export const requestEventSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("pending"), pending: pendingSchema }),
  z.strictObject({ type: z.literal("resolved"), key: requestKeySchema }),
  z.strictObject({ type: z.literal("unsupported"), key: requestKeySchema, message: z.string() }),
])
export type RequestEvent = z.infer<typeof requestEventSchema>
