import { randomBytes, randomUUID } from "node:crypto"
import {
  accessSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, realpathSync, statSync,
  type BigIntStats,
} from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join } from "node:path"
import type { DatabaseSync } from "node:sqlite"
import type { FastifyInstance, FastifyRequest } from "fastify"
import { z } from "zod"
import {
  previewInputSchema, projectSchema, reconnectProjectSchema, registerProjectSchema, renameProjectSchema,
  type Preview, type Project,
} from "../shared/api.js"

interface Identity {
  device: string
  inode: string
}

interface Directory extends Identity {
  source: string
  path: string
}

const registrationSchema = projectSchema.omit({ available: true }).extend({
  source: z.string(),
  device: z.string(),
  inode: z.string(),
})
export type Registration = z.infer<typeof registrationSchema>

interface Pending {
  session: string
  expiresAt: number
  directory: Directory
  create: boolean
}

interface Projects {
  list(): Project[]
  requireProject(id: string): Promise<Project>
  requireRegistration(id: string): Promise<Registration>
  forSession(session: string): {
    preview(path: string, create: boolean): Promise<Preview>
    register(name: string, preview: Preview): Promise<Project>
  }
}

declare module "fastify" {
  interface FastifyInstance {
    projects: Projects
  }
}

class ProjectError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message)
  }
}

function conflict() {
  return new ProjectError(409, "Project changed or preview expired. Preview the directory again.")
}

function input<T>(schema: z.ZodType<T>, request: FastifyRequest): T {
  const result = schema.safeParse(request.body)
  if (!result.success) throw new ProjectError(400, "Invalid project request")
  return result.data
}

function identity(stat: BigIntStats): Identity {
  if (!stat.isDirectory()) throw new Error("Expected a directory")
  return { device: String(stat.dev), inode: String(stat.ino) }
}

function sameIdentity(a: Identity, b: Identity) {
  return a.device === b.device && a.inode === b.inode
}

function inspect(source: string, create: boolean): Directory {
  const parent = realpathSync.native(create ? dirname(source) : source)
  const { R_OK, X_OK, W_OK } = constants
  accessSync(parent, R_OK | X_OK | (create ? W_OK : 0))
  const id = identity(statSync(parent, { bigint: true }))
  if (!create) return { source, path: parent, ...id }

  const name = basename(source)
  if (!name || name === "." || name === "..") throw new Error("Invalid directory name")
  const path = join(parent, name)
  if (lstatSync(path, { throwIfNoEntry: false })) throw new Error("Directory already exists")
  return { source, path, ...id }
}

function createChild(directory: Directory): Directory {
  // Anchor mkdir to the verified parent even if its pathname changes during confirmation.
  const fd = openSync(dirname(directory.path), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    if (!sameIdentity(directory, identity(fstatSync(fd, { bigint: true })))) throw conflict()
    const child = join("/proc/self/fd", String(fd), basename(directory.path))
    mkdirSync(child)
    const created = identity(statSync(child, { bigint: true }))
    const actual = inspect(directory.source, false)
    if (actual.path !== directory.path || !sameIdentity(actual, created)) throw conflict()
    return actual
  } finally {
    closeSync(fd)
  }
}

function project(row: Registration): Project {
  const { id, name, path } = row
  let available = false
  try {
    const current = inspect(row.source, false)
    available = current.path === path && sameIdentity(row, current)
  } catch {
    // A missing or inaccessible directory remains registered for explicit reconnection.
  }
  return { id, name, path, available }
}

export function installProjects(app: FastifyInstance, db: DatabaseSync, busy = (_id: string) => false) {
  const previews = new Map<string, Pending>()
  const find = db.prepare("SELECT * FROM projects WHERE id = ?")
  const all = db.prepare("SELECT * FROM projects ORDER BY rowid")
  const registered = db.prepare("SELECT id FROM projects WHERE path = ?")
  const insert = db.prepare("INSERT OR IGNORE INTO projects (id, name, source, path, device, inode) VALUES (?, ?, ?, ?, ?, ?)")
  const update = db.prepare("UPDATE OR IGNORE projects SET source = ?, path = ?, device = ?, inode = ? WHERE id = ?")
  const rename = db.prepare("UPDATE projects SET name = ? WHERE id = ?")
  const remove = db.prepare("DELETE FROM projects WHERE id = ?")

  function lookup(id: string) {
    const row = find.get(id)
    if (!row) throw new ProjectError(404, "Unknown project")
    return registrationSchema.parse(row)
  }

  function confirm(session: string, preview: Preview, previous?: Registration) {
    const pending = previews.get(preview.handle)
    if (!pending || pending.session !== session || pending.expiresAt <= Date.now() ||
        pending.directory.path !== preview.path || pending.create !== preview.create) throw conflict()
    const { directory, create } = pending
    if (previous && directory.source !== previous.source && directory.source !== previous.path) throw conflict()
    previews.delete(preview.handle)
    const existing = registered.get(directory.path)
    if (existing && existing.id !== previous?.id) throw new ProjectError(409, "Directory already registered")
    try {
      const current = inspect(directory.source, create)
      if (current.path !== directory.path || !sameIdentity(current, directory)) throw conflict()
      return create ? createChild(current) : current
    } catch {
      throw conflict()
    }
  }

  function requireRegistration(id: string) {
    const row = lookup(id)
    if (!project(row).available) throw new ProjectError(409, "Project unavailable. Reconnect the directory.")
    return row
  }

  const projects: Projects = {
    list: () => registrationSchema.array().parse(all.all()).map(project),
    async requireRegistration(id) {
      return requireRegistration(id)
    },
    async requireProject(id) {
      const { name, path } = requireRegistration(id)
      return { id, name, path, available: true }
    },
    forSession(session) {
      return {
        async preview(path, create) {
          const source = path.startsWith("~/") ? homedir() + path.slice(1) : path
          if (!isAbsolute(source)) throw new ProjectError(400, "Use an absolute path or a path starting with ~/")
          let directory: Directory
          try {
            directory = inspect(source, create)
          } catch {
            throw new ProjectError(400, "Cannot access or create this directory")
          }
          const now = Date.now()
          for (const [handle, pending] of previews) {
            if (pending.expiresAt <= now) previews.delete(handle)
          }
          const handle = randomBytes(32).toString("base64url")
          previews.set(handle, { session, expiresAt: now + 120000, directory, create })
          return { path: directory.path, create, handle }
        },
        async register(name, preview) {
          const id = randomUUID()
          const { source, path, device, inode } = confirm(session, preview)
          if (!insert.run(id, name, source, path, device, inode).changes) {
            throw new ProjectError(409, "Directory already registered")
          }
          return { id, name, path, available: true }
        },
      }
    },
  }
  app.decorate("projects", projects)

  // Keep the busy check and mutation synchronous in the service's single event loop.
  function mutable(id: string) {
    const row = lookup(id)
    if (busy(id) || app.requests.busy(id)) throw new ProjectError(409, "Project has active work")
    return row
  }

  app.register(async routes => {
    routes.setErrorHandler((error, _request, reply) => {
      if (!(error instanceof ProjectError)) throw error
      return reply.code(error.statusCode).send({ code: "project", message: error.message, retryable: false })
    })
    routes.get("/api/projects", async () => projects.list())
    routes.post("/api/projects/preview", async request => {
      const { path, create } = input(previewInputSchema, request)
      return projects.forSession(request.session!.id).preview(path, create)
    })
    routes.post("/api/projects", async request => {
      const { name, preview } = input(registerProjectSchema, request)
      return projects.forSession(request.session!.id).register(name, preview)
    })
    routes.patch<{ Params: { id: string } }>("/api/projects/:id", async request => {
      const { name } = input(renameProjectSchema, request)
      const { id } = request.params
      const row = mutable(id)
      rename.run(name, id)
      return project({ ...row, name })
    })
    routes.delete<{ Params: { id: string } }>("/api/projects/:id", async (request, reply) => {
      const { id } = request.params
      mutable(id)
      remove.run(id)
      return reply.code(204).send()
    })
    routes.post<{ Params: { id: string } }>("/api/projects/:id/reconnect", async request => {
      const { preview } = input(reconnectProjectSchema, request)
      const { id } = request.params
      const row = mutable(id)
      const { source, path, device, inode } = confirm(request.session!.id, preview, row)
      if (!update.run(source, path, device, inode, id).changes) throw new ProjectError(409, "Directory already registered")
      return { id, name: row.name, path, available: true }
    })
  })
}
