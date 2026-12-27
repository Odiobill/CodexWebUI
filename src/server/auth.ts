import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto"
import type { IncomingMessage } from "node:http"
import type { DatabaseSync } from "node:sqlite"
import { verify } from "argon2"
import type { FastifyInstance } from "fastify"
import { loginSchema, type Session } from "../shared/api.js"
import type { Config } from "./config.js"

export interface Auth {
  authenticate(req: IncomingMessage): Session | null
  valid(id: string): boolean
}

declare module "fastify" {
  interface FastifyInstance {
    auth: Auth
  }
  interface FastifyRequest {
    session: Session | null
  }
}

const lifetime = 30 * 86400000
const policy = "default-src 'self'; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"

function cookie(token: string, seconds: number) {
  return `__Host-session=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${seconds}`
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("base64url")
}

function matchesNonce(value: string | string[] | undefined, expected: string) {
  return typeof value === "string" && Buffer.byteLength(value) === expected.length &&
    timingSafeEqual(Buffer.from(value), Buffer.from(expected))
}

export function installAuth(app: FastifyInstance, db: DatabaseSync, config: Config): Auth {
  const lookup = db.prepare("SELECT id, expires_at FROM sessions WHERE token_digest = ? AND expires_at > ?")
  const active = db.prepare("SELECT 1 FROM sessions WHERE id = ? AND expires_at > ?")
  const auth: Auth = {
    authenticate(req) {
      const match = req.headers.cookie?.match(/(?:^|;\s*)__Host-session=([\w-]{43})(?:;|$)/)
      if (!match) return null
      const token = match[1]
      const row = lookup.get(digest(token), Date.now())
      if (!row) return null
      return { id: String(row.id), expiresAt: Number(row.expires_at), csrfToken: digest("csrf:" + token) }
    },
    valid(id) {
      return !!active.get(id, Date.now())
    },
  }
  app.decorate("auth", auth)
  app.decorateRequest("session", null)
  app.addHook("onRequest", async (request, reply) => {
    reply.header("Content-Security-Policy", policy)
    const path = request.routeOptions.url
    // Unknown API paths can fall through to the static file handler.
    if (request.url.startsWith("/api/") || path?.startsWith("/api/")) {
      reply.header("Cache-Control", "no-store")
    }
    if (!path?.startsWith("/api/")) return
    const mutation = request.method !== "GET" && request.method !== "HEAD"
    if (mutation && request.headers.origin !== config.origin) {
      return reply.code(403).send({ code: "origin", message: "Invalid origin", retryable: false })
    }
    if (path === "/api/login" && request.method === "POST") return
    const session = auth.authenticate(request.raw)
    if (!session) {
      return reply.code(401).send({ code: "session", message: "Sign in required", retryable: false })
    }
    if (mutation && !matchesNonce(request.headers["x-csrf-token"], session.csrfToken)) {
      return reply.code(403).send({ code: "csrf", message: "Invalid CSRF token", retryable: false })
    }
    request.session = session
  })

  const owner = db.prepare("SELECT password_hash FROM owner WHERE id = 1")
  const issue = db.prepare(`
    INSERT INTO sessions (id, token_digest, expires_at)
    SELECT ?, ?, ? FROM owner WHERE id = 1 AND password_hash = ?
  `)
  const revoke = db.prepare("DELETE FROM sessions WHERE id = ?")
  const attempts = new Set<{ at: number }>()
  app.post("/api/login", async (request, reply) => {
    const input = loginSchema.safeParse(request.body)
    if (!input.success) {
      return reply.code(400).send({ code: "login", message: "Invalid login", retryable: false })
    }
    const now = Date.now()
    for (const attempt of attempts) {
      if (attempt.at <= now - 60000) attempts.delete(attempt)
    }
    if (attempts.size >= 5) {
      return reply.code(429).send({ code: "limit", message: "Too many attempts", retryable: true })
    }
    // Reserve a slot before asynchronous verification, including concurrent requests.
    const attempt = { at: now }
    attempts.add(attempt)
    const hash = owner.get()?.password_hash
    if (typeof hash !== "string" || !await verify(hash, input.data.password)) {
      return reply.code(401).send({ code: "login", message: "Invalid password", retryable: false })
    }
    attempts.delete(attempt)
    const token = randomBytes(32).toString("base64url")
    const id = randomUUID()
    const expiresAt = Date.now() + lifetime
    // A reset may have committed in another process during password verification.
    if (!issue.run(id, digest(token), expiresAt, hash).changes) {
      return reply.code(401).send({ code: "login", message: "Invalid password", retryable: false })
    }
    reply.header("Set-Cookie", cookie(token, lifetime / 1000))
    return { id, expiresAt, csrfToken: digest("csrf:" + token) }
  })
  app.get("/api/session", async request => request.session)
  app.post("/api/logout", async (request, reply) => {
    revoke.run(request.session!.id)
    return reply.header("Set-Cookie", cookie("", 0)).code(204).send()
  })
  return auth
}
