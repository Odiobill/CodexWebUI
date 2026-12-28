import { afterEach, expect, it, vi } from "vitest"
import type { FastifyInstance } from "fastify"
import type { Frame, Rpc } from "../../src/server/codex/transport.js"
import { createUsageCache } from "../../src/server/usage-cache.js"

const sample = (planType = "plus", resetsAt = 9999) => ({
  accountId: "private-" + planType, rateLimits: { limitId: "codex", limitName: "Standard", planType,
    primary: { usedPercent: 70, windowDurationMins: 300, resetsAt } },
})
function setup() {
  let now = 100000
  const call = vi.fn(async (_method: string, _params: unknown): Promise<unknown> => sample())
  const publish = vi.fn()
  let notify!: (frame: Frame, rpc: Rpc) => void
  const child = { generation: "g", call } as unknown as Rpc
  const runtime = { current: child as Rpc | null, onFrame(fn: typeof notify) { notify = fn } }
  const cache = createUsageCache({ runtime, live: { publish } } as unknown as FastifyInstance, () => now)
  return { cache, call, publish, runtime, child, tick(ms: number) { now += ms },
    emit(method: string, params = {}) { notify({ kind: "notification", method, params }, child) },
    exit() { runtime.current = null; notify({ kind: "exit" }, child) } }
}
afterEach(() => { vi.useRealTimers() })

it("discards previous identity responses, clears state immediately and publishes no identifiers", async () => {
  const { cache, call, emit, publish, exit } = setup()
  const gate = Promise.withResolvers<unknown>()
  call.mockReturnValueOnce(gate.promise)
  const pending = cache.read("connect")
  emit("account/updated")
  expect(cache.current().usage).toBeNull()
  await cache.read("connect")
  gate.resolve(sample("old"))
  await pending
  expect(cache.current().usage?.plan).toBe("plus")
  expect(publish.mock.calls.at(-1)?.[0].value.epoch).toBe(cache.current().epoch)
  expect(JSON.stringify(publish.mock.calls)).not.toContain("private-")
  exit()
  expect(cache.current().usage).toBeNull()
})

it("shares reads, respects age and only checks a due boundary once", async () => {
  const { cache, call, tick } = setup()
  call.mockResolvedValue(sample("plus", 110))
  await Promise.all([cache.read("connect"), cache.read("settings")])
  expect(call).toHaveBeenCalledWith("account/rateLimits/read", { excludeResetCreditDetails: true })
  await cache.read("reset")
  expect(call).toHaveBeenCalledTimes(1)
  tick(10000)
  await cache.read("reset")
  await cache.read("reset")
  expect(call).toHaveBeenCalledTimes(2)
  tick(59999)
  expect((await cache.read("foreground")).usage?.readAt).toBe(110000)
  tick(1)
  await cache.read("foreground")
  expect(call).toHaveBeenCalledTimes(3)
  tick(299999)
  await cache.read("periodic")
  expect(call).toHaveBeenCalledTimes(3)
  tick(1)
  await cache.read("periodic")
  expect(call).toHaveBeenCalledTimes(4)
})

it("preserves newer event fields across a delayed read then clears on identity change", async () => {
  const { cache, call, tick, emit } = setup()
  await cache.read("connect")
  tick(60000)
  const gate = Promise.withResolvers<unknown>()
  call.mockReturnValueOnce(gate.promise)
  const pending = cache.read("foreground")
  tick(10)
  emit("account/rateLimits/updated", { rateLimits: { limitId: "codex", primary: { usedPercent: 98 } } })
  gate.resolve(sample("plus", 12000))
  const result = await pending
  expect(result.usage?.meters[0].primary).toEqual({ remaining: 2, durationMins: 300, resetAtMs: 12000000 })
  tick(60000)
  call.mockResolvedValueOnce(sample("team"))
  const next = await cache.read("foreground")
  expect(next.epoch).not.toBe(result.epoch)
  expect(next.usage?.meters[0].primary?.remaining).toBe(30)
})

it("times out without duplicating stuck RPCs or accepting late replies", async () => {
  vi.useFakeTimers()
  const { cache, call, tick } = setup()
  const gate = Promise.withResolvers<unknown>()
  call.mockReturnValueOnce(gate.promise)
  const pending = cache.read("connect")
  tick(10000)
  await vi.advanceTimersByTimeAsync(10000)
  expect((await pending).status).toBe("failed")
  tick(60000)
  await cache.read("manual")
  expect(call).toHaveBeenCalledTimes(1)
  gate.resolve(sample())
  await vi.advanceTimersByTimeAsync(0)
  expect(cache.current().usage).toBeNull()
})

it("keeps last data on transient failure, backs off, then expires it", async () => {
  const { cache, call, tick } = setup()
  await cache.read("connect")
  tick(600000)
  call.mockRejectedValueOnce(new Error("private-error"))
  expect(await cache.read("manual")).toMatchObject({ status: "failed", usage: { plan: "plus" } })
  await cache.read("manual")
  expect(call).toHaveBeenCalledTimes(2)
  tick(1200000)
  expect(cache.current().usage).toBeNull()
})

it("bounds abandoned calls across account changes and ignores malformed data", async () => {
  const { cache, call, emit, tick } = setup()
  call.mockImplementation(() => new Promise(() => {}))
  for (let i = 0; i < 4; i++) {
    const pending = cache.read("connect")
    emit("account/updated")
    expect((await pending).usage).toBeNull()
  }
  expect((await cache.read("connect")).status).toBe("failed")
  expect(call).toHaveBeenCalledTimes(4)
  tick(300000)
  expect((await cache.read("manual")).status).toBe("failed")
  expect(call).toHaveBeenCalledTimes(4)
  const other = setup()
  other.call.mockResolvedValueOnce({ bad: true })
  expect((await other.cache.read("connect")).status).toBe("failed")
})

it("preserves the correct updated meter even with identical timestamps and an absent bucket", async () => {
  const { cache, call, tick, emit } = setup()
  const main = sample()
  call.mockResolvedValueOnce({ ...main, rateLimitsByLimitId: { codex: main.rateLimits,
    other: { ...main.rateLimits, limitId: "other" }, gone: { ...main.rateLimits, limitId: "gone" } } })
  await cache.read("connect")
  tick(60000)
  const waiting = cache.read("foreground")
  emit("account/rateLimits/updated", { rateLimits: { limitId: "gone", primary: { usedPercent: 85 } } })
  const next = await waiting
  expect(next.usage?.meters.map(m => m.id)).toEqual(["codex", "gone"])
})

it("replays an identified event racing the first read or a newly discovered meter", async () => {
  const { cache, emit, tick, call } = setup()
  const pending = cache.read("connect")
  emit("account/rateLimits/updated", { rateLimits: { limitId: "codex", primary: { usedPercent: 98 } } })
  expect((await pending).usage?.meters[0].primary?.remaining).toBe(2)
  tick(60000)
  const main = sample()
  call.mockResolvedValueOnce({ ...main, rateLimitsByLimitId: { codex: main.rateLimits,
    other: { ...main.rateLimits, limitId: "other" } } })
  const second = cache.read("foreground")
  emit("account/rateLimits/updated", { rateLimits: { limitId: "other", primary: { usedPercent: 92 } } })
  expect((await second).usage?.meters[1].primary?.remaining).toBe(8)
})

it("defers ambiguous recovery until the cooldown ends and coalesces events", async () => {
  vi.useFakeTimers()
  const { cache, emit, tick, call } = setup()
  await cache.read("connect")
  tick(1000)
  emit("account/rateLimits/updated")
  emit("account/rateLimits/updated")
  expect(call).toHaveBeenCalledTimes(1)
  tick(4000)
  await vi.advanceTimersByTimeAsync(4000)
  expect(call).toHaveBeenCalledTimes(2)
})

it("expires cached values even when the UI deadline crosses the grace boundary", async () => {
  vi.useFakeTimers()
  const { cache, call, tick, publish } = setup()
  await cache.read("connect")
  tick(1799000)
  call.mockImplementation(() => new Promise(() => {}))
  const pending = cache.read("manual")
  tick(10000)
  await vi.advanceTimersByTimeAsync(10000)
  expect((await pending).usage).toBeNull()
  expect(publish.mock.calls.at(-1)?.[0].value.usage).toBeNull()
})

it("expires an omitted meter independently of partial reads", async () => {
  const { cache, call, tick } = setup()
  const main = sample()
  call.mockResolvedValueOnce({ ...main, rateLimitsByLimitId: { codex: main.rateLimits,
    other: { ...main.rateLimits, limitId: "other" } } })
  await cache.read("connect")
  tick(1700000)
  call.mockResolvedValueOnce({ ...main, rateLimitsByLimitId: { codex: main.rateLimits, bad: {} } })
  expect((await cache.read("manual")).usage?.meters).toHaveLength(2)
  tick(100000)
  expect(cache.current().usage?.meters.map(m => m.id)).toEqual(["codex"])
})

it("retains ambiguity until a slow active read settles", async () => {
  vi.useFakeTimers()
  const { cache, emit, tick, call } = setup()
  const gate = Promise.withResolvers<unknown>()
  call.mockReturnValueOnce(gate.promise)
  const pending = cache.read("connect")
  emit("account/rateLimits/updated")
  tick(6000)
  await vi.advanceTimersByTimeAsync(6000)
  expect(call).toHaveBeenCalledTimes(1)
  gate.resolve(sample())
  await pending
  await vi.advanceTimersByTimeAsync(0)
  expect(call).toHaveBeenCalledTimes(2)
})
