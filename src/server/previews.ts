import type { FastifyInstance } from "fastify"
import { parsePreviews, type PreviewRequest } from "../shared/preview.js"
import { PreviewError, readPreview } from "./preview-file.js"

export async function openPreview(app: FastifyInstance, input: PreviewRequest, valid: () => boolean) {
  const { projectId, threadId, turnId, itemId, occurrence } = input
  const target = { projectId, threadId }
  const rpc = app.runtime.current
  if (!rpc || !valid()) throw new PreviewError()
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
