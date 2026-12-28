import { webVersion } from "../version.js"
import { z } from "zod"

const id = z.union([z.string(), z.int()])
const method = z.string().min(1)
const params = z.unknown().optional()
const trace = z.unknown().optional()
const envelope = z.union([
  z.strictObject({ id, method, params, trace }),
  z.strictObject({ method, params, emittedAtMs: z.int().optional() }),
  z.strictObject({ id, result: z.unknown() }),
  z.strictObject({ id, error: z.strictObject({ code: z.int(), message: z.string(), data: params }) }),
])

export function decode(line: Buffer) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(line)
  return envelope.parse(JSON.parse(text))
}

export const clientInfo = { name: "codex_web_ui", title: "Codex Web UI", version: webVersion }

export const initialized = z.object({
  codexHome: z.string(),
  platformFamily: z.string(),
  platformOs: z.string(),
  userAgent: z.string().catch(""),
})

export const account = z.object({
  requiresOpenaiAuth: z.boolean(),
  account: z.object({ type: z.string() }).nullish(),
})

const tokens = z.int().nonnegative().nullish()
export const sampleResponse = z.strictObject({
  sourceTurnId: z.string().min(1), responseId: z.string().min(1), text: z.string().nullable(),
  inputTokens: tokens, cachedInputTokens: tokens, outputTokens: tokens,
})
