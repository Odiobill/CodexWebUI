import { installPreviewShell } from "./preview-shell.js"
import { readdir, readFile } from "node:fs/promises"
import { resolve } from "node:path"
import type { DatabaseSync } from "node:sqlite"
import fastifyStatic from "@fastify/static"
import Fastify, { type FastifyInstance } from "fastify"
import { artifactId } from "../shared/artifacts.js"
import { installArtifacts } from "./artifacts.js"
import { installAuth } from "./auth.js"
import { Runtime } from "./codex/transport.js"
import type { Config } from "./config.js"
import { installProjects } from "./projects.js"
import { installHistory } from "./routes.js"

declare module "fastify" {
  interface FastifyInstance {
    runtime: Runtime
  }
}

export function buildApp(config: Config, db: DatabaseSync, options: {
  busy?: (id: string) => boolean
  webRoot?: string
  runtime?: boolean
  verifiedPredictions?: boolean
} = {}): FastifyInstance {
  const app = Fastify()
  installAuth(app, db, config)
  installPreviewShell(app)
  installProjects(app, db, id => app.turns.busy(id) || app.agents.busy(id) || !!options.busy?.(id))
  const runtime = new Runtime(config)
  app.decorate("runtime", runtime)
  installHistory(app, db, config.origin, options.verifiedPredictions)
  installArtifacts(app, db)
  app.addHook("onClose", () => runtime.close())
  if (options.runtime) {
    app.addHook("onReady", async () => { void runtime.retry() })
    app.get("/api/runtime", async () => runtime.status)
    app.post("/api/runtime/retry", async (_request, reply) => {
      await runtime.retry()
      if (!runtime.current) reply.code(503)
      return runtime.status
    })
  }
  app.get("/ready", async (_request, reply) => {
    if (!db.isOpen) reply.code(503)
    return { ready: db.isOpen }
  })
  const root = options.webRoot ?? resolve(import.meta.dirname, "../../dist/web")
  app.get<{ Params: { id: string } }>("/artifacts/:id", async (request, reply) => {
    const { id } = request.params
    reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer")
      .header("X-Content-Type-Options", "nosniff")
    if (request.url !== "/artifacts/" + id || (id !== "loading" && !artifactId.safeParse(id).success)) {
      return reply.code(404).send()
    }
    return reply.type("text/html").send(id === "loading"
      ? '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Loading…</title><p>Loading artifact…</p>'
      : await readFile(resolve(root, "index.html"), "utf8"))
  })
  app.get("/sw.js", async (_request, reply) => {
    const files = await readdir(resolve(root, "assets"))
    const assets = files.filter(name => /^[\w-]+-[\w-]{8}\.(js|css)$/.test(name)).sort().map(name => "/assets/" + name)
    const worker = await readFile(resolve(root, "sw.js"), "utf8")
    return reply.type("text/javascript").header("Cache-Control", "no-cache")
      .send("const assets = " + JSON.stringify(assets) + "\n" + worker)
  })
  app.register(fastifyStatic, { root })
  return app
}
