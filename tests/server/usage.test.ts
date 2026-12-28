import { expect, it } from "vitest"
import { mergeMeter, normalizeUsage, reconcileUsage } from "../../src/server/codex/usage.js"
import { severity, usageSchema } from "../../src/shared/usage.js"

const primary = { usedPercent: 72.4, windowDurationMins: 300, resetsAt: 12345 }
const main = { limitId: "codex", limitName: "Standard", primary, secondary: null,
  planType: "plus", credits: { unlimited: true, hasCredits: true, balance: null }, spendControlReached: true }
const extra = { limitId: "other", limitName: "Standard", primary }
const read = { rateLimits: main, rateLimitsByLimitId: { other: extra, codex: main }, accountId: "secret", rateLimitUpsell: "secret" }

it("projects distinct buckets without appending compatibility or leaking account data", () => {
  const value = usageSchema.parse(normalizeUsage(read, 100))
  expect(value.meters.map(m => m.id)).toEqual(["codex", "other"])
  expect(value).toMatchObject({ mainId: "codex", plan: "plus", credits: { unlimited: true }, readAt: 100, partial: false })
  expect(value.meters[0].primary).toMatchObject({ durationMins: 300, resetAtMs: 12345000 })
  expect(value.meters[0].primary?.remaining).toBeCloseTo(27.6)
  expect(JSON.stringify(value)).not.toContain("secret")
  expect([25.1,25,10.1,10,0].map(severity)).toEqual(["normal","warning","warning","critical","critical"])
})

it("merges only identified updates and preserves unrelated freshness and sparse metadata", () => {
  const old = normalizeUsage(read, 100)
  const next = mergeMeter(old, { rateLimits: { limitId: "codex", limitName: null, planType: null,
    primary: { usedPercent: 93 }, spendControlReached: null } }, 200)
  expect(next.meters[0]).toMatchObject({ observedAt: 200, label: "Standard", spendControlReached: null,
    primary: { remaining: 7, durationMins: 300, resetAtMs: 12345000 } })
  expect(next).toMatchObject({ readAt: 100, plan: "plus", credits: { unlimited: true } })
  expect(next.meters[1]).toEqual(old.meters[1])
  for (const limitId of [null, "unknown"]) expect(mergeMeter(old, { rateLimits: { limitId, primary } }, 220)).toBe(old)
})

it("falls back only without a usable map and avoids guessing an ambiguous main", () => {
  for (const rateLimitsByLimitId of [undefined, null, {}, { broken: {} }]) {
    expect(normalizeUsage({ rateLimits: main, rateLimitsByLimitId }, 10).meters).toHaveLength(1)
  }
  expect(normalizeUsage({ rateLimitsByLimitId: { a: { primary }, b: { primary } } }, 10).mainId).toBeNull()
  expect(normalizeUsage({ rateLimits: { ...main, limitId: null } }, 10).meters).toHaveLength(1)
})

it("bounds malformed windows, retains missing buckets on partial reads and retires them on complete reads", () => {
  const old = normalizeUsage(read, 1)
  const partial = normalizeUsage({ rateLimitsByLimitId: { codex: { ...main,
    primary: { usedPercent: Infinity, resetsAt: 1e20 } }, bad: false } }, 2)
  expect(partial.partial).toBe(true)
  expect(partial.meters[0].primary).toEqual({ remaining: null, durationMins: null, resetAtMs: null })
  expect(reconcileUsage(old, partial).meters).toHaveLength(2)
  expect(reconcileUsage(old, normalizeUsage({ rateLimits: main }, 3)).meters).toHaveLength(1)
  const many = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [String(i), { primary, limitName: "x".repeat(300) }]))
  const bounded = normalizeUsage({ rateLimitsByLimitId: many }, 3)
  expect(bounded.meters).toHaveLength(64)
  expect(bounded.partial).toBe(true)
  expect(bounded.meters[0].label).toHaveLength(256)
})

it("prefers usable compatibility data to empty window objects and retains meters on invalid keys", () => {
  const old = normalizeUsage(read, 1)
  const invalid = normalizeUsage({ rateLimits: main, rateLimitsByLimitId: { broken: { primary: {} } } }, 2)
  expect(invalid.meters[0].id).toBe("codex")
  const partial = normalizeUsage({ rateLimitsByLimitId: { codex: main, "": extra } }, 3)
  expect(partial.partial).toBe(true)
  expect(reconcileUsage(old, partial).meters).toHaveLength(2)
})
