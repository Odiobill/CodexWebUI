import type { Usage, Meter, UsageWindow } from "../../shared/usage.js"

type Raw = Record<string, unknown>
const object = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v)
const flag = (v: unknown) => typeof v === "boolean" ? v : null
const text = (v: unknown) => typeof v === "string" && v.trim() ? v.trim() : null
const idOf = (v: unknown) => {
  const id = text(v)
  return id && id.length <= 256 ? id : null
}
function credits(v: unknown): Usage["credits"] {
  if (!object(v) || typeof v.unlimited !== "boolean" || typeof v.hasCredits !== "boolean") return
  const balance = idOf(v.balance)
  return { unlimited: v.unlimited, hasCredits: v.hasCredits, balance: balance && /^-?\d+(\.\d+)?$/.test(balance) ? balance : null }
}
function slot(v: unknown, previous?: UsageWindow | null): UsageWindow | null {
  if (!object(v)) return null
  const { usedPercent: used, windowDurationMins: mins, resetsAt: seconds } = v
  const ms = typeof seconds === "number" ? seconds * 1000 : NaN
  return {
    remaining: !("usedPercent" in v) && previous ? previous.remaining :
      typeof used === "number" && Number.isFinite(used) ? Math.min(100, Math.max(0, 100 - used)) : null,
    durationMins: !("windowDurationMins" in v) && previous ? previous.durationMins :
      typeof mins === "number" && Number.isSafeInteger(mins) && mins > 0 ? mins : null,
    resetAtMs: !("resetsAt" in v) && previous ? previous.resetAtMs :
      Number.isSafeInteger(ms) && ms >= 0 && ms <= 8.64e15 ? ms : null,
  }
}

function meter(id: string, raw: Raw, now: number, previous?: Meter): Meter {
  return {
    id, observedAt: now, label: text(raw.limitName)?.slice(0, 256) ?? previous?.label ?? null,
    primary: "primary" in raw ? slot(raw.primary, previous?.primary) : previous?.primary ?? null,
    secondary: "secondary" in raw ? slot(raw.secondary, previous?.secondary) : previous?.secondary ?? null,
    spendControlReached: "spendControlReached" in raw ? flag(raw.spendControlReached) : previous?.spendControlReached ?? null,
  }
}
function incomplete(raw: Raw, value: Meter) {
  return (text(raw.limitName)?.length ?? 0) > 256 || (!value.primary && !value.secondary) ||
    (["primary", "secondary"] as const).some(key => {
      const w = value[key]
      return w ? Object.values(w).includes(null) : raw[key] != null
    })
}
function usable(v: unknown): v is Raw {
  if (!object(v)) return false
  return !!credits(v.credits) || !!idOf(v.planType) || [v.primary, v.secondary].some(raw => {
    const window = slot(raw)
    return window && Object.values(window).some(field => field !== null)
  })
}

export function normalizeUsage(raw: unknown, now: number): Usage {
  const data = object(raw) ? raw : {}
  const single = object(data.rateLimits) ? data.rateLimits : {}
  const map = data.rateLimitsByLimitId
  let partial = map != null && !object(map)
  const sources = new Map<string, Raw>()
  const compat = idOf(single.limitId)
  if (object(map)) {
    // Reserve room for the main meter even when a native map is unusually large.
    for (const id of new Set([compat, "codex", ...Object.keys(map)])) {
      if (id === null || !Object.hasOwn(map, id)) continue
      if (sources.size === 64) { partial = true; break }
      const value = map[id]
      if (idOf(id) !== id || !usable(value) || (value.limitId != null && value.limitId !== id)) {
        partial = true
        continue
      }
      sources.set(id, value)
    }
  }
  let mainId = compat && sources.has(compat) ? compat : sources.has("codex") ? "codex" : null
  if (!sources.size && usable(single)) {
    mainId = compat ?? "subscription"
    sources.set(mainId, single)
  }
  const meters = Array.from(sources, ([id, raw]) => {
    const value = meter(id, raw, now)
    partial ||= incomplete(raw, value)
    return value
  })
  const main = mainId ? sources.get(mainId) : undefined
  return { meters, mainId, partial: partial || !meters.length, readAt: now,
    plan: idOf(main?.planType) ?? idOf(single.planType) ?? undefined,
    credits: credits(main && "credits" in main ? main.credits : single.credits),
    ordinaryUsageAllowed: flag(data.ordinaryUsageAllowed) }
}

export function mergeMeter(previous: Usage, raw: unknown, now: number): Usage {
  const update = object(raw) ? raw.rateLimits : undefined
  if (!object(update) || !idOf(update.limitId)) return previous
  const old = previous.meters.find(m => m.id === update.limitId)
  if (!old || !["primary", "secondary", "limitName", "credits", "planType", "spendControlReached"]
    .some(field => field in update)) return previous
  const value = meter(old.id, update, now, old)
  const result = { ...previous, meters: previous.meters.map(m => m === old ? value : m),
    partial: previous.partial || incomplete(update, value) }
  if (value.id === previous.mainId) {
    result.plan = idOf(update.planType) ?? previous.plan
    if ("credits" in update) result.credits = credits(update.credits)
  }
  return result
}

export function reconcileUsage(previous: Usage | undefined, next: Usage): Usage {
  if (!previous || !next.partial) return next
  const missing = previous.meters.filter(m => !next.meters.some(n => n.id === m.id))
  const meters = [...next.meters, ...missing].slice(0, 64)
  const mainId = next.mainId ?? (meters.some(m => m.id === previous.mainId) ? previous.mainId : null)
  return { ...next, meters: meters.sort((a, b) => Number(b.id === mainId) - Number(a.id === mainId)), mainId }
}
