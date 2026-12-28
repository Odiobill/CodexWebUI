// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { UsageDetails, UsageWidget } from "../../src/web/Usage"
import { useUsage } from "../../src/web/useUsage"
import type { UsageView } from "../../src/shared/usage"
import type { Workspace } from "../../src/web/workspace"

const now = Date.parse("2026-03-29T00:55:00Z")
function sample(): UsageView {
  const meter = { id: "codex", label: "Standard", observedAt: now, spendControlReached: null,
    primary: { remaining: 25.1, durationMins: 300, resetAtMs: now + 60000 }, secondary: null }
  return { epoch: 1, sequence: 1, serverTime: now, status: "ready", retryAt: null, usage: {
    readAt: now, ordinaryUsageAllowed: null, mainId: "codex", partial: false, plan: "plus",
    meters: [meter, { ...meter, id: "extra", label: "Other", primary: { remaining: 9, durationMins: null, resetAtMs: null } }],
  } }
}
const controller = () => ({ view: sample(), now, refresh: vi.fn(), online: true, refreshing: false })
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it("shows worst severity while collapsed and remembers separate layout choices", () => {
  const c = controller()
  const view = render(<UsageWidget controller={c} mobile />)
  const toggle = () => screen.getByRole("button", { name: /Usage.*Critical/ })
  expect(toggle()).toHaveAttribute("aria-expanded", "false")
  expect(toggle()).toHaveTextContent("5h")
  fireEvent.click(toggle())
  expect(screen.getAllByRole("progressbar")).toHaveLength(2)
  expect(screen.getByText("Primary")).toBeVisible()
  expect(screen.getByText("5 hours")).toBeVisible()
  expect(screen.getByText(/25.1% left/)).toBeVisible()
  view.rerender(<UsageWidget controller={c} mobile={false} />)
  fireEvent.click(toggle())
  expect(toggle()).toHaveAttribute("aria-expanded", "false")
  view.rerender(<UsageWidget controller={c} mobile />)
  expect(toggle()).toHaveAttribute("aria-expanded", "true")
})

it("labels stale, partial, missing and unconfirmed reset values without refilling them", () => {
  const c = controller()
  c.view.usage!.partial = true
  c.view.status = "failed"
  c.now += 600000
  const view = render(<UsageDetails controller={c} />)
  expect(screen.getAllByText(/Stale/).length).toBeGreaterThan(0)
  expect(screen.getByText(/Incomplete/)).toBeVisible()
  expect(screen.getByText(/Reset unconfirmed/)).toBeVisible()
  expect(screen.getAllByRole("progressbar")[0]).toHaveAttribute("aria-valuenow", "25.1")
  c.view.usage = null
  c.view.status = "unavailable"
  view.rerender(<UsageDetails controller={c} />)
  expect(screen.getByText(/Usage unavailable/)).toBeVisible()
})

it("checks each expired boundary once, pauses while hidden and discards an old identity response", async () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const requests: string[] = []
  const initial = sample()
  const pending = Promise.withResolvers<Response>()
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const reason = JSON.parse(String(init.body)).reason
    requests.push(reason)
    return reason === "manual" ? pending.promise : Response.json(initial)
  })
  const workspace = (usage: UsageView) => ({ connection: "connected",
    snapshot: { runtime: { generation: "g" }, usage } }) as Workspace
  const { result, rerender } = renderHook(useUsage, { initialProps: workspace(initial) })
  await act(() => vi.advanceTimersByTimeAsync(120000))
  expect(requests.filter(r => r === "reset")).toHaveLength(1)
  await act(() => vi.advanceTimersByTimeAsync(180000))
  expect(requests.filter(r => r === "periodic")).toHaveLength(1)
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true)
  fireEvent(document, new Event("visibilitychange"))
  await act(() => vi.advanceTimersByTimeAsync(600000))
  expect(requests.filter(r => r === "periodic")).toHaveLength(1)
  hidden.mockReturnValue(false)
  fireEvent(document, new Event("visibilitychange"))
  await act(() => vi.advanceTimersByTimeAsync(1))
  act(() => { void result.current.refresh("manual") })
  rerender(workspace({ ...initial, epoch: 2, sequence: 0, usage: null, status: "unavailable" }))
  await act(async () => { pending.resolve(Response.json({ ...initial, sequence: 40 })) })
  expect(result.current.view.usage).toBeNull()
})

it("hides disconnected data and ignores HTTP failure after a newer stream success", async () => {
  const view = sample()
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const pending = Promise.withResolvers<Response>()
  vi.stubGlobal("fetch", () => pending.promise)
  const workspace = (sequence: number, connection = "connected") => ({ connection,
    snapshot: { runtime: { generation: "g" }, usage: { ...view, sequence } } }) as Workspace
  const { result, rerender } = renderHook(useUsage, { initialProps: workspace(1) })
  act(() => { void result.current.refresh("manual") })
  rerender(workspace(2))
  await act(async () => pending.reject(new Error("lost")))
  expect(result.current.view.status).toBe("ready")
  rerender(workspace(2, "offline"))
  expect(result.current.view.usage).toBeNull()
})

it("shows an unconfirmed reset when the check settles with an unchanged boundary", () => {
  const c = controller()
  c.now += 60000
  render(<UsageDetails controller={c} />)
  expect(screen.getByText(/Reset unconfirmed/)).toBeVisible()
  expect(screen.getAllByRole("progressbar")[0]).toHaveAttribute("aria-valuenow", "25.1")
})

it("uses the full-read age on two devices and formats local times across the spring clock change", async () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const view = sample()
  const at = now + 900000
  view.usage!.meters[0].primary!.resetAtMs = at
  const request = vi.fn(async () => Response.json(view))
  vi.stubGlobal("fetch", request)
  const workspace = { connection: "connected", snapshot: { runtime: { generation: "g" }, usage: view } } as Workspace
  view.usage!.readAt = now - 59999
  renderHook(useUsage, { initialProps: workspace })
  expect(request).not.toHaveBeenCalled()
  view.usage!.readAt = now - 60000
  renderHook(useUsage, { initialProps: workspace })
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(request).toHaveBeenCalledTimes(1)
  const { container } = render(<UsageDetails controller={{ ...controller(), view }} />)
  expect(container.querySelector("time")?.textContent).toBe(new Date(at).toLocaleString(undefined,
    { hour: "2-digit", minute: "2-digit" }))
})

it("keeps a fifteen-minute countdown across the Berlin spring transition", () => {
  const zone = process.env.TZ
  try {
    process.env.TZ = "Europe/Berlin"
    const c = controller()
    c.view.usage!.meters[0].primary!.resetAtMs = now + 900000
    const { container } = render(<UsageDetails controller={c} />)
    expect(new Date(now).getHours()).toBe(1)
    expect(new Date(now + 900000).getHours()).toBe(3)
    expect(container.querySelector("time")?.textContent).toMatch(/0?3:10/)
    expect(screen.getByText(/in 15m/)).toBeVisible()
  } finally {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  }
})
