import { z } from "zod"
import { pluginRow, type Inventory } from "../../shared/installation.js"
import type { Rpc } from "./transport.js"

const label = z.string().trim().min(1).max(256)
const source = z.object({ name: label, path: z.string().max(4096).nullish(), plugins: z.array(z.unknown()) })
const plugin = z.object({ installed: z.boolean(), id: label })
const failed: Inventory = { status: "failed", rows: [] }

function inventory(raw: unknown): Inventory {
  const result = z.object({ marketplaces: z.array(z.unknown()), marketplaceLoadErrors: z.unknown().optional() }).safeParse(raw)
  if (!result.success) return failed
  const { marketplaces, marketplaceLoadErrors: errors } = result.data
  let incomplete = errors !== undefined && (!Array.isArray(errors) || errors.length > 0)
  const rows: Inventory["rows"] = []
  const seen = new Set<string>()
  for (const entry of marketplaces) {
    const market = source.safeParse(entry).data
    if (!market) { incomplete = true; continue }
    for (const item of market.plugins) {
      const identity = plugin.safeParse(item).data
      if (!identity) { incomplete = true; continue }
      if (!identity.installed) continue
      const info = item as Record<string, unknown>
      const row = pluginRow.safeParse({ name: info.name, localVersion: info.localVersion ?? null, enabled: info.enabled ?? null }).data
      if (!row) { incomplete = true; continue }
      const key = JSON.stringify([market.name, market.path, identity.id])
      if (seen.has(key)) continue
      if (rows.length === 500) return { status: "incomplete", rows }
      seen.add(key)
      rows.push(row)
    }
  }
  return { status: incomplete ? "incomplete" : "complete", rows }
}

type Pending = { epoch: number; reply: PromiseWithResolvers<Inventory> }
const pending = new WeakMap<Rpc, Pending>()
export function readInstalled(rpc: Rpc, epoch = 0): Promise<Inventory> {
  const existing = pending.get(rpc)
  if (existing) return existing.epoch === epoch ? existing.reply.promise : Promise.resolve(failed)
  const reply = Promise.withResolvers<Inventory>()
  pending.set(rpc, { epoch, reply })
  // Keep the reservation until the underlying request settles, even past the UI deadline.
  const timer = setTimeout(() => reply.resolve(failed), 10000)
  void (async () => {
    try {
      const raw = await rpc.call("plugin/installed", {})
      reply.resolve(inventory(raw))
    } catch (error) {
      reply.resolve(error instanceof Error && "code" in error && error.code === -32601
        ? { status: "unavailable", rows: [] } : failed)
    } finally {
      clearTimeout(timer)
      pending.delete(rpc)
    }
  })()
  return reply.promise
}
