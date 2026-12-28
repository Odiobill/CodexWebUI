import type { FastifyInstance } from "fastify"
import { z } from "zod"
import { dueResets, type Usage, type UsageReason, type UsageView } from "../shared/usage.js"
import type { Rpc } from "./codex/transport.js"
import { mergeMeter, normalizeUsage, reconcileUsage } from "./codex/usage.js"

const account = z.object({ accountId: z.string().min(1).max(512).nullish() })
// Only retain bounded display fields while a simultaneous native read is outstanding.
const windowPatch = z.object({
  usedPercent: z.number().nullish(), windowDurationMins: z.number().nullish(), resetsAt: z.number().nullish(),
}).nullish()
const eventPatch = z.object({ rateLimits: z.object({
  limitId: z.string().min(1).max(256), limitName: z.string().max(256).nullish(),
  primary: windowPatch, secondary: windowPatch, planType: z.string().max(256).nullish(),
  credits: z.object({ hasCredits: z.boolean(), unlimited: z.boolean(), balance: z.string().max(256).nullish() }).nullish(),
  spendControlReached: z.boolean().nullish(),
}) })
const delays = [15000, 30000, 60000, 120000, 300000]
type Flight = {
  reply: PromiseWithResolvers<UsageView>
  timer: ReturnType<typeof setTimeout>
  reconcile?: boolean
  expired: boolean
  changes: { raw: z.infer<typeof eventPatch>; at: number }[]
}
export function createUsageCache(app: FastifyInstance, now = Date.now) {
  let child = app.runtime.current
  let epoch = 0, sequence = 0, failures = 0
  let identity: string | null | undefined
  let retryAt: number | null = null
  let lastAttempt = -Infinity, lastAmbiguous = -Infinity
  let status: UsageView["status"] = child ? "loading" : "unavailable"
  let usage: Usage | null = null
  let flight: Flight | undefined
  const outstanding = new WeakMap<Rpc, number>()
  let handled = new Set<string>()

  let recovery: ReturnType<typeof setTimeout> | undefined
  function expire() {
    if (!usage) return
    const meters = usage.meters.filter(m => now() - m.observedAt < 1800000)
    const expired = usage.readAt !== null && now() - usage.readAt >= 1800000
    if (!expired && meters.length === usage.meters.length) return
    usage = meters.length ? { ...usage, meters, partial: true,
      mainId: meters.some(m => m.id === usage?.mainId) ? usage.mainId : null,
      ...(expired && { plan: undefined, credits: undefined, ordinaryUsageAllowed: null, readAt: null }),
    } : null
    if (!usage) status = "failed"
    sequence++
  }
  function view(): UsageView {
    expire()
    return { epoch, sequence, usage, status, retryAt, serverTime: now() }
  }
  function publish() {
    sequence++
    app.live.publish({ type: "usage", value: view() })
  }
  function clear() {
    clearTimeout(recovery)
    recovery = undefined
    epoch++
    sequence = failures = 0
    retryAt = usage = null
    identity = undefined
    lastAmbiguous = lastAttempt = -Infinity
    handled.clear()
    child = app.runtime.current
    status = child ? "loading" : "unavailable"
  }
  function invalidate(announce = true) {
    clear()
    if (flight) {
      clearTimeout(flight.timer)
      flight.reply.resolve(view())
      flight = undefined
    }
    if (announce) publish()
  }
  function current() {
    if (child !== app.runtime.current) invalidate(false)
    return view()
  }
  function fail(unavailable = false) {
    status = unavailable ? "unavailable" : "failed"
    if (unavailable) usage = null
    retryAt = now() + delays[Math.min(failures++, delays.length - 1)]
    publish()
  }
  function receive(raw: unknown, pending: Flight) {
    const owner = account.safeParse(raw)
    if (!owner.success) { clear(); fail(); return }
    const next = owner.data.accountId ?? null
    const changed = identity !== undefined && identity !== next
    if (changed) clear()
    identity = next
    const parsed = normalizeUsage(raw, now())
    if (!parsed.meters.length) { fail(!parsed.partial || (!!raw && typeof raw === "object" &&
      "rateLimits" in raw && raw.rateLimits === null)); return }
    expire()
    let fresh = reconcileUsage(usage ?? undefined, parsed)
    if (!changed) {
      for (const { raw, at } of pending.changes) {
        const updated = mergeMeter(fresh, raw, at)
        if (updated === fresh && usage) {
          const prior = usage.meters.find(m => m.id === raw.rateLimits.limitId)
          if (prior && fresh.meters.length < 64) fresh = { ...fresh, meters: [...fresh.meters, prior], partial: true }
        } else fresh = updated
      }
    }
    usage = fresh
    const due = dueResets(usage, now())
    handled = new Set(due.filter(key => handled.has(key)))
    retryAt = null
    failures = 0
    status = "ready"
    publish()
  }

  async function read(reason: UsageReason): Promise<UsageView> {
    current()
    const rpc = child
    if (!rpc || (retryAt && retryAt > now())) return view()
    const due = dueResets(usage, now())
    if (reason === "reset" && !due.some(key => !handled.has(key))) return view()
    if (flight) {
      if (flight.expired) return view()
      if (reason === "reset") due.forEach(key => handled.add(key))
      return flight.reply.promise
    }
    const age = now() - (usage?.readAt ?? -Infinity)
    if (reason === "manual" ? now() - lastAttempt < 5000 :
      reason !== "reset" && status === "ready" && age < (reason === "periodic" ? 300000 : 60000)) return view()
    const count = outstanding.get(rpc) ?? 0
    if (count >= 4) { fail(); return view() }
    outstanding.set(rpc, count + 1)
    lastAttempt = now()
    handled = new Set(due)
    const reply = Promise.withResolvers<UsageView>()
    const pending: Flight = { reply, expired: false, changes: [], timer: setTimeout(() => {
      if (flight !== pending) return
      pending.expired = true
      fail()
      reply.resolve(view())
    }, 10000) }
    flight = pending
    // A client deadline never frees a native call slot or restarts the shared child.
    void (async () => {
      try {
        const raw = await rpc.call("account/rateLimits/read", { excludeResetCreditDetails: true })
        if (flight === pending && !pending.expired && rpc === app.runtime.current) receive(raw, pending)
      } catch (error) {
        if (flight === pending && !pending.expired && rpc === app.runtime.current) {
          fail(error instanceof Error && "code" in error && error.code === -32601)
        }
      } finally {
        outstanding.set(rpc, (outstanding.get(rpc) ?? 1) - 1)
        clearTimeout(pending.timer)
        const recover = flight === pending && rpc === app.runtime.current && pending.reconcile
        if (flight === pending) flight = undefined
        reply.resolve(current())
        if (recover) reconcileLater()
      }
    })()
    return reply.promise
  }

  function reconcileLater() {
    if (flight) { flight.reconcile = true; return }
    if (recovery) return
    const delay = Math.max(lastAttempt + 5000, lastAmbiguous + 15000, retryAt ?? 0) - now()
    if (delay > 0) {
      recovery = setTimeout(() => {
        recovery = undefined
        reconcileLater()
      }, delay)
      recovery.unref?.()
      return
    }
    if (!flight) {
      lastAmbiguous = now()
      void read("manual")
    }
  }

  app.runtime.onFrame((frame, rpc) => {
    if (frame.kind === "exit") { if (child === rpc) invalidate(); return }
    if (rpc !== app.runtime.current || frame.kind !== "notification") return
    if (frame.method === "account/updated") { invalidate(); return }
    if (frame.method !== "account/rateLimits/updated") return
    current()
    const at = now()
    const patch = eventPatch.safeParse(frame.params).data
    const merged = usage && patch && mergeMeter(usage, patch, at)
    if (patch && flight && !flight.expired) {
      if (flight.changes.length < 64) flight.changes.push({ raw: patch, at })
      else {
        flight.expired = true
        clearTimeout(flight.timer)
        fail()
        flight.reply.resolve(view())
      }
    }
    if (!merged || merged === usage) {
      reconcileLater()
      return
    }
    usage = merged
    publish()
  })
  return { current, read, invalidate }
}
