// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { applyEnvelope, type Change, type Snapshot } from "../../src/shared/events"
import { Composer } from "../../src/web/Composer"

const target = { projectId: "p", threadId: "chat" }
const defaults = { model: "standard", effort: "medium" }
const previous = { model: "custom", effort: "high" }
const rows = [
  { model: "standard", name: "Standard", efforts: ["medium", "low"], defaultEffort: "medium" },
  { model: "custom", name: "Custom", efforts: ["high"], defaultEffort: "high" },
]
const posts: object[] = []
const choices: object[] = []
const input = () => screen.getByLabelText<HTMLTextAreaElement>("Message Codex")
const type = (value: string) => fireEvent.change(input(), { target: { value } })
const key = (key: string) => fireEvent.keyDown(input(), { key })
const tip = () => screen.queryByLabelText("Accept suggested prompt")
let effective = defaults
let fallback = false
let uncertain = false
let discoveryFailed = false

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }))
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.startsWith("/api/models") && discoveryFailed) return Response.json({}, { status: 503 })
    if (url.startsWith("/api/models")) return Response.json({ models: rows, effective, fallback })
    if (url.startsWith("/api/operations/")) return Response.json({
      opId: url.split("/").at(-1), state: "uncertain", firstSend: true, ...target,
    })
    if (url === "/api/projects/p/threads/chat") return Response.json({ next: null, items: [
      { id: "turn", state: "completed", items: [{ id: "m", type: "userMessage", text: "unconfirmed" }] },
    ] })
    const body = JSON.parse(String(init.body))
    if (url === "/api/choice" && init.method === "PUT") {
      choices.push(body)
      effective = body.choice
      return Response.json({ models: rows, effective, fallback: false })
    }
    if (url === "/api/turns") {
      posts.push(body)
      if (uncertain) return Response.json({ opId: body.opId, state: "uncertain", ...target })
      return Response.json({ opId: body.opId, state: "accepted", threadId: "chat" })
    }
    throw new Error(url)
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  sessionStorage.clear()
  posts.length = choices.length = 0
  effective = defaults
  fallback = false
  uncertain = discoveryFailed = false
})

async function open(newChat = false) {
  let snapshot: Snapshot = {
    generation: "g", seq: 1, target: newChat ? null : target,
    projects: [{ id: "p", name: "Kit", path: "/test", available: true }], summaries: [],
    next: {}, turns: { items: newChat ? [] : [{ id: "turn", state: "completed", items: [] }], next: null },
    reviewer: { choice: null, revision: 0, observed: null, availability: "unknown" },
    preferences: { reviewer: { choice: null, revision: 0 }, predictions: { enabled: false, revision: 0 }, naming: { enabled: false, revision: 0 } },
    partials: [], pending: [], notices: [], unread: [], runtime: { generation: "g", message: "Ready" }, warning: null,
  }
  const created = vi.fn()
  const draw = () => <Composer projectId="p" threadId={snapshot.target?.threadId} onCreated={created}
    workspace={{ connection: "connected", snapshot, refresh: vi.fn(), loadThreads: vi.fn(), loadTurns: vi.fn() }} />
  const view = render(draw())
  function push(change: Change) {
    snapshot = applyEnvelope(snapshot, { change, seq: snapshot.seq + 1, generation: "g" })
    view.rerender(draw())
  }
  const predict = (sourceTurnId = "turn", threadId = "chat") =>
    push({ type: "prediction", target: { ...target, threadId }, sourceTurnId, text: "Show me" })
  function navigate(existing: boolean) {
    snapshot = { ...snapshot, target: existing ? target : null }
    view.rerender(draw())
  }
  return { push, predict, created, navigate }
}

it("keeps local choices off the server until first send", async () => {
  const { created } = await open(true)
  fireEvent.change(await screen.findByLabelText("Model"), { target: { value: "custom" } })
  expect(screen.getByLabelText("Reasoning effort")).toHaveValue("high")
  expect(choices).toEqual([])
  expect(posts).toEqual([])
  type("first")
  key("Enter")
  await waitFor(() => expect(created).toHaveBeenCalledWith(target))
  expect(posts[0]).toMatchObject({ choice: previous })
})

it("applies changes from a second device and saves only an explicit selection", async () => {
  fallback = true
  const { push } = await open()
  expect(await screen.findByText(/unavailable/i)).toBeVisible()
  expect(screen.getByLabelText("Model")).toHaveValue("standard")
  effective = previous
  fallback = false
  push({ type: "choice", target, choice: previous })
  await waitFor(() => expect(screen.getByLabelText("Model")).toHaveValue("custom"))
  expect(choices).toEqual([])
  fireEvent.change(screen.getByLabelText("Model"), { target: { value: "standard" } })
  await waitFor(() => expect(screen.getByLabelText("Reasoning effort")).toHaveValue("medium"))
  expect(choices).toEqual([{ ...target, choice: defaults }])
})

it("uses the recovered conversation's saved selection after an uncertain first send", async () => {
  uncertain = true
  const { created, navigate, push } = await open(true)
  fireEvent.change(await screen.findByLabelText("Model"), { target: { value: "custom" } })
  type("unconfirmed")
  key("Enter")
  await waitFor(() => expect(created).toHaveBeenCalledWith(target))
  effective = previous
  navigate(true)
  expect(input()).toHaveValue("unconfirmed")
  fireEvent.change(await screen.findByLabelText("Model"), { target: { value: "standard" } })
  await waitFor(() => expect(screen.getByLabelText("Model")).toHaveValue("standard"))
  expect(choices).toEqual([{ ...target, choice: defaults }])
  effective = { model: "standard", effort: "low" }
  push({ type: "choice", target, choice: effective })
  await waitFor(() => expect(screen.getByLabelText("Reasoning effort")).toHaveValue("low"))
  expect(posts).toHaveLength(1)
})

it("offers a model refresh when a draft has a local choice and discovery fails", async () => {
  const { navigate } = await open(true)
  fireEvent.change(await screen.findByLabelText("Model"), { target: { value: "custom" } })
  type("keep me")
  navigate(true)
  discoveryFailed = true
  navigate(false)
  const refresh = await screen.findByRole("button", { name: "Refresh models" })
  discoveryFailed = false
  fireEvent.click(refresh)
  expect(await screen.findByLabelText("Model")).toHaveValue("custom")
  expect(input()).toHaveValue("keep me")
  expect(posts).toEqual([])
})

it.each(["failed", "changed"])("checks the latest local selection after a %s reconnect catalog request", async result => {
  const { push } = await open(true)
  const model = await screen.findByLabelText("Model")
  type("pending text")
  push({ type: "runtime", runtime: { generation: null, message: "Offline" } })
  expect(model).toBeDisabled()
  const pending = Promise.withResolvers<Response>()
  const fetch = vi.spyOn(globalThis, "fetch").mockReturnValueOnce(pending.promise)
  push({ type: "runtime", runtime: { generation: "next", message: "Ready" } })
  expect(fetch).toHaveBeenCalledWith("/api/models?projectId=p", expect.anything())
  fetch.mockRestore()
  expect(model).toBeEnabled()
  fireEvent.change(model, { target: { value: "custom" } })
  if (result === "failed") {
    pending.resolve(Response.json({}, { status: 503 }))
    fireEvent.click(await screen.findByRole("button", { name: "Refresh models" }))
    expect(await screen.findByLabelText("Model")).toHaveValue("custom")
  } else {
    pending.resolve(Response.json({ models: [rows[0]], effective: defaults, fallback: false }))
    expect(await screen.findByText(/unavailable/i)).toBeVisible()
    expect(screen.getByLabelText("Model")).toHaveValue("standard")
  }
  expect(input()).toHaveValue("pending text")
  expect(posts).toEqual([])
})

it("keeps IME input when a prediction arrives during composition", async () => {
  async function composeThenPredict(text: string) {
    const { predict } = await open()
    fireEvent.compositionStart(input())
    predict()
    expect(tip()).toBeNull()
    type(text)
    key("Enter")
    fireEvent.compositionEnd(input())
    return { draft: input().value, sent: posts.length }
  }
  expect(await composeThenPredict("東京")).toEqual({draft:"東京",sent:0})
})

it.each(["Tab", "tap"])("inserts editable text without sending on %s", async action => {
  const { predict } = await open()
  predict()
  expect(tip()).toHaveTextContent("Show me")
  if (action === "Tab") key("Tab")
  else fireEvent.click(tip()!)
  expect(input()).toHaveFocus()
  expect(input()).toHaveValue("Show me")
  type("Edited")
  expect(input()).toHaveValue("Edited")
  expect(posts).toEqual([])
})

it.each(["Escape", "typed", "changed", "different"])("dismisses or ignores a prediction after %s", async scenario => {
  const { predict, push } = await open()
  if (scenario === "Escape") { predict(); key("Escape") }
  if (scenario === "typed") { type("x"); type("") }
  if (scenario === "changed") push({ type: "turn", target, turn: { id: "next", state: "completed", items: [] }, updatedAt: 1 })
  predict("turn", scenario === "different" ? "other" : "chat")
  expect(tip()).toBeNull()
  key("Tab")
  expect(input()).toHaveValue("")
  expect(posts).toEqual([])
})
