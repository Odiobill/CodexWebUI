import { randomBytes } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify"
import {
  artifactId, artifactOpen, artifactRequest, artifactResolution, artifactView, classify, fileLinks, targetDigest,
  type ArtifactRequest,
} from "../shared/artifacts.js"
import { parsePreviews } from "../shared/preview.js"
import { ArtifactFileError, readArtifact } from "./artifact-file.js"
import { HistoryError } from "./codex/history.js"
import { PreviewError, readPreview } from "./preview-file.js"
import type { Registration } from "./projects.js"

type Action = "resolve" | "view" | "download" | "open"

async function prepare(root: Registration, input: ArtifactRequest, text: string) {
  const { kind, occurrence, expectedDigest, threadId } = input
  if (kind === "preview") {
    const marker = parsePreviews(text)[occurrence]?.marker
    if (!marker || await targetDigest(kind, JSON.stringify(marker)) !== expectedDigest) throw new ArtifactFileError()
    const html = await readPreview(root, threadId, marker)
    return { kind, name: marker.file, mime: "text/html", bytes: Buffer.from(html) }
  }
  const target = fileLinks(text)[occurrence]?.target
  if (!target || await targetDigest(kind, target) !== expectedDigest) throw new ArtifactFileError()
  const fileKind = classify(target)
  if (!fileKind) throw new ArtifactFileError()
  return { ...await readArtifact(root, target), kind: fileKind }
}

function failure(reply: FastifyReply, status: 400 | 401 | 404 | 413 | 415 | 503) {
  const messages = {
    400: "Invalid artifact request", 401: "Sign in required", 404: "Artifact unavailable",
    413: "File too large", 415: "Unsupported file", 503: "Could not verify artifact. Retry shortly.",
  }
  return reply.code(status).send({ code: status === 401 ? "session" : "artifact", message: messages[status], retryable: status === 503 })
}

function sendFile(reply: FastifyReply, action: Action, file: Awaited<ReturnType<typeof prepare>>) {
  const { kind, bytes, mime, name } = file
  if (action === "download") {
    const encoded = encodeURIComponent(name).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16))
    return reply.type(mime)
      .header("Content-Disposition", "attachment; filename*=UTF-8''" + encoded)
      .header("Content-Security-Policy", "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
      .send(bytes)
  }
  if (action === "open") return reply.send(artifactOpen.parse({ html: bytes.toString() }))
  const view = kind === "image" ? { kind, name, dataUrl: "data:" + mime + ";base64," + bytes.toString("base64") }
    : kind === "markdown" || kind === "text" ? { kind, name, text: bytes.toString() } : { kind, name }
  return reply.send(artifactView.parse(view))
}

export function installArtifacts(app: FastifyInstance, db: DatabaseSync): void {
  const find = db.prepare("SELECT projectId,threadId,turnId,itemId,kind,occurrence,expectedDigest FROM artifacts WHERE id=?")
  const lookup = db.prepare(`SELECT id FROM artifacts WHERE projectId=$projectId AND threadId=$threadId
    AND turnId=$turnId AND itemId=$itemId AND kind=$kind AND occurrence=$occurrence AND expectedDigest=$expectedDigest`)
  const insert = db.prepare(`INSERT INTO artifacts (id,projectId,threadId,turnId,itemId,kind,occurrence,expectedDigest)
    VALUES ($id,$projectId,$threadId,$turnId,$itemId,$kind,$occurrence,$expectedDigest)
    ON CONFLICT(projectId,threadId,turnId,itemId,kind,occurrence,expectedDigest) DO NOTHING`)

  function handle(action: Action) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      const valid = () => app.auth.valid(request.session!.id)
      const rpc = app.runtime.current
      try {
        const id = artifactId.safeParse((request.params as { id?: string }).id).data
        const input = artifactRequest.safeParse(action === "resolve" ? request.body : id && find.get(id)).data
        if (!input) return failure(reply, action === "resolve" ? 400 : 404)
        if (action === "open" && input.kind !== "preview") return failure(reply, 404)
        if (!rpc) return failure(reply, 503)
        const { projectId, threadId, turnId, itemId } = input
        const target = { projectId, threadId }
        const root = await app.projects.requireRegistration(projectId)
        const text = await app.history.artifactMessage(target, turnId, itemId, rpc, root)
        // Keep even size/type errors private until membership and the original mapping are verified again.
        const result = await prepare(root, input, text).then(file => ({ file }), (error: unknown) => ({ error }))
        if (!valid()) return failure(reply, 401)
        if (rpc !== app.runtime.current) return failure(reply, 503)
        await app.history.check(target, rpc, root)
        if (!valid()) return failure(reply, 401)
        if (rpc !== app.runtime.current) return failure(reply, 503)
        if (id && lookup.get(input)?.id !== id) return failure(reply, 404)
        if ("error" in result) throw result.error
        if (action === "resolve") {
          insert.run({ ...input, id: randomBytes(24).toString("base64url") })
          return reply.send(artifactResolution.parse(lookup.get(input)))
        }
        return sendFile(reply, action, result.file)
      } catch (error) {
        if (!valid()) return failure(reply, 401)
        if (rpc !== app.runtime.current || error instanceof HistoryError && error.retryable) return failure(reply, 503)
        if (error instanceof ArtifactFileError) return failure(reply, error.statusCode)
        if (error instanceof PreviewError && error.code === "oversized") return failure(reply, 413)
        if (error instanceof PreviewError && error.code === "invalid") return failure(reply, 415)
        return failure(reply, 404)
      }
    }
  }

  app.register(async routes => {
    routes.addHook("onSend", async (_request, reply, payload) => {
      reply.header("X-Content-Type-Options", "nosniff").header("Referrer-Policy", "no-referrer")
      return payload
    })
    routes.post("/api/artifacts/resolve", handle("resolve"))
    routes.get("/api/artifacts/:id", handle("view"))
    routes.get("/api/artifacts/:id/download", handle("download"))
    routes.post("/api/artifacts/:id/open", handle("open"))
  })
}
