import type { Rpc } from "./codex/transport.js"
import type { FastifyInstance } from "fastify"
import { parsePreviews, type PreviewRequest } from "../shared/preview.js"
import { PreviewError, readPreview } from "./preview-file.js"

// An aborted browser fetch cannot cancel an outstanding App Server RPC.
// Keep its reservation until the underlying work settles, without sharing
// any authorization decision or verified bytes between clients.
const lookups = new WeakMap<Rpc, Set<string>>()

export async function openPreview(app: FastifyInstance, input: PreviewRequest, valid: () => boolean) {
  const { projectId, threadId, turnId, itemId, occurrence } = input
  const rpc = app.runtime.current
  if (!rpc || !valid()) throw new PreviewError()
  const pending = lookups.get(rpc) ?? new Set<string>()
  const key = JSON.stringify([projectId, threadId, turnId, itemId, occurrence])
  if (pending.size >= 4 || pending.has(key)) throw new PreviewError()
  lookups.set(rpc, pending)
  pending.add(key)
  try {
    return await loadPreview(app, rpc, input, valid)
  } finally { pending.delete(key) }
}

async function loadPreview(app: FastifyInstance, rpc: Rpc, input: PreviewRequest, valid: () => boolean) {
  const { projectId, threadId, turnId, itemId, occurrence } = input
  const target = { projectId, threadId }
  const root = await app.projects.requireRegistration(projectId)
  const text = await app.history.finalMessage(target, turnId, itemId, rpc, root)
  const marker = parsePreviews(text)[occurrence]?.marker
  if (!marker || rpc !== app.runtime.current || !valid()) throw new PreviewError()
  let html: string | undefined
  let failure: unknown
  try { html = await readPreview(root, threadId, marker) }
  catch (error) { failure = error }
  // Withhold even file-specific errors if the registration or permission changed.
  if (!valid() || rpc !== app.runtime.current) throw new PreviewError()
  await app.history.check(target, rpc, root)
  if (!valid() || rpc !== app.runtime.current) throw new PreviewError()
  if (html === undefined) throw failure
  return { html }
}
