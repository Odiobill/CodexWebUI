// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { Send } from "../../src/shared/api"
import type { LiveTurn, Snapshot } from "../../src/shared/events"
import { App } from "../../src/web/App"

const project = { id: "p", name: "Kit", path: "/test", available: true }
const target = { projectId: "p", threadId: "old" }
const session = { id: "owner", expiresAt: Date.now() + 100000, csrfToken: "secret" }
const active = { id: "working", state: "inProgress" as const, items: [] }
const fail = (status: number) => Response.json({ code: "history", message: "Turn changed", retryable: false }, { status })
const accepted = (input: Send) => Response.json({ opId: input.opId, state: "accepted", threadId: input.threadId ?? "created", turnId: "turn" })
const posts: Send[] = []
const stops: unknown[] = []
const snapshots: string[] = []
const lookups: string[] = []
const preferences: unknown[] = []
let savePreference: (body: object) => Promise<Response>
let defaultReviewer: string | undefined
let prediction: () => Promise<Response>
let mobile: boolean
let turns: LiveTurn[]
let data: Snapshot
let send: (input: Send) => Promise<Response> | Response
let lookup: (id: string) => Promise<Response> | Response
let stop: () => Promise<Response> | Response

class Socket {
  readyState = 1
  onopen?: () => void
  constructor() { queueMicrotask(() => this.onopen?.()) }
  close() { this.readyState = 3 }
}

beforeEach(() => {
  preferences.length = 0
  defaultReviewer = undefined
  savePreference = async body => Response.json({ ...body, observed: null, availability: "unknown" })
  turns = []
  mobile = false
  send = accepted
  lookup = () => fail(404)
  stop = () => new Response(null, { status: 204 })
  data = {
    generation: "g", seq: 1, target: null, projects: [project, { ...project, id: "q", name: "Other" }],
    summaries: [{ ...target, title: "Existing", updatedAt: 123, state: "idle", unread: false }],
    next: {}, turns: { items: [], next: null }, partials: [], pending: [], notices: [], unread: [],
    reviewer: { choice: null, revision: 0, observed: null, availability: "unknown" },
    preferences: { reviewer: { choice: null, revision: 0 }, predictions: { enabled: false, revision: 0 }, naming: { enabled: false, revision: 0 } },
    runtime: { generation: "g", message: "Connected" }, warning: null,
  }
  vi.stubGlobal("matchMedia", () => ({ matches: mobile, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal("WebSocket", Socket)
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/session" || url === "/api/login") return Response.json(session)
    if (url === "/api/logout") return new Response(null, { status: 204 })
    if (url.startsWith("/api/models?")) return Response.json({
      models: ["standard", "custom"].map(model => ({ model, name: model, efforts: ["medium"], defaultEffort: "medium" })),
      defaultReviewer, effective: { model: "standard", effort: "medium" }, fallback: false,
    })
    if (url.startsWith("/api/snapshot")) {
      snapshots.push(url)
      const params = new URL(url, location.href).searchParams
      return Response.json({ ...data, target: params.size ? Object.fromEntries(params) : null,
        turns: { items: params.size ? turns : [], next: null } })
    }
    if (url.startsWith("/api/operations/")) {
      const id = url.split("/").at(-1)!
      lookups.push(id)
      return lookup(id)
    }
    if (url === "/api/threads/suggest-prompt") return prediction()
    if (url.includes("/threads/")) return Response.json({ items: turns, next: null })
    if (new Headers(init.headers).get("x-csrf-token") !== "secret") return fail(403)
    const body = JSON.parse(String(init.body))
    if (url === "/api/reviewer/read") return Response.json(data.reviewer ?? {
      choice: null, revision: 0, observed: null, availability: "unknown",
    })
    if (url === "/api/reviewer" || url === "/api/preferences") { preferences.push(body); return savePreference(body) }
    if (url === "/api/turns") { posts.push(body); return send(body) }
    if (url === "/api/stop") { stops.push(body); return stop() }
    return fail(400)
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, "", "/")
  posts.length = stops.length = lookups.length = snapshots.length = 0
})

const button = (name: string | RegExp) => screen.getByRole("button", { name })
const click = async (name: string | RegExp) => fireEvent.click(await screen.findByRole("button", { name }))
const input = () => screen.getByLabelText("Message Codex")
const type = (value: string) => fireEvent.change(input(), { target: { value } })
const enter = () => fireEvent.keyDown(input(), { key: "Enter" })
async function open(name: string | RegExp = "New chat in Kit") {
  await click(name)
  await screen.findByLabelText("Message Codex")
  await waitFor(() => expect(screen.queryByText("Connecting…")).toBeNull())
}

it("does not create empty chats or auto-steer a racing turn", async () => {
  render(<App />)
  await open()
  type("   ")
  enter()
  expect(button("Send message")).toBeDisabled()
  await open(/Existing/)
  expect(posts).toEqual([])
  fireEvent(window, new Event("offline"))
  type("retain me")
  enter()
  expect(posts).toHaveLength(0)
  fireEvent(window, new Event("online"))
  await waitFor(() => expect(button("Send message")).toBeEnabled())
  send = () => { turns = [active]; return fail(409) }
  enter()
  expect(await screen.findByRole("button", { name: "Steer" })).toBeVisible()
  expect(input()).toHaveValue("retain me")
  expect(posts).toHaveLength(1)
  expect(posts[0]).toMatchObject(target)
  expect(posts.filter(p => p.expectedTurnId)).toHaveLength(0)
})

it("sends multiline desktop input once, ignoring composition Enter and duplicate clicks", async () => {
  const user = userEvent.setup()
  const pending = Promise.withResolvers<Response>()
  send = () => pending.promise
  render(<App />)
  await open()
  await user.type(input(), "one{Shift>}{Enter}{/Shift}two")
  fireEvent.keyDown(input(), { key: "Enter", isComposing: true })
  fireEvent.keyDown(input(), { key: "Enter", keyCode: 229 })
  fireEvent.compositionStart(input())
  enter()
  fireEvent.compositionEnd(input())
  expect(posts).toEqual([])
  enter()
  fireEvent.click(button("Send message"))
  enter()
  expect(posts).toEqual([{ projectId: "p", defaultReviewerRevision: 0, opId: expect.any(String), text: "one\ntwo" }])
  expect(input()).toHaveValue("one\ntwo")
  expect(JSON.stringify(sessionStorage)).toContain(posts[0].opId)
  expect(JSON.stringify(sessionStorage)).not.toMatch(/one|two|projectId|threadId/)
  pending.resolve(accepted(posts[0]))
  await screen.findByLabelText("Copy thread ID")
  expect(location.hash).toBe("#/p/p/t/created")
  expect(input()).toHaveValue("")
  expect(sessionStorage.length).toBe(0)
  expect(JSON.stringify(localStorage)).not.toContain("one")
})

it("allows a phone button send alongside other work in this directory", async () => {
  mobile = true
  data.summaries[0].state = "active"
  render(<App />)
  await open("Kit")
  expect(screen.getByText("Another chat is working in this directory.")).toBeVisible()
  type("phone")
  enter()
  expect(posts).toHaveLength(0)
  await click("Send message")
  await screen.findByLabelText("Copy thread ID")
  expect(posts).toHaveLength(1)
  expect(posts[0].threadId).toBeUndefined()
})

it("keeps local drafts separate while switching, ignores late navigation and preserves edits after submission", async () => {
  const pending = Promise.withResolvers<Response>()
  send = () => pending.promise
  render(<App />)
  await open()
  type("first")
  enter()
  type("newer")
  await open("New chat in Other")
  expect(input()).toHaveValue("")
  type("elsewhere")
  await open(/Existing/)
  type("follow up")
  await act(async () => pending.resolve(accepted(posts[0])))
  expect(location.hash).toBe("#/p/p/t/old")
  expect(input()).toHaveValue("follow up")
  await open()
  expect(input()).toHaveValue("newer")
  await open("New chat in Other")
  expect(input()).toHaveValue("elsewhere")
  expect(JSON.stringify([localStorage, sessionStorage])).not.toMatch(/first|newer|elsewhere|follow up/)
})

it("binds Steer and Stop to the visible turn and refreshes after a lost interrupt without replaying it", async () => {
  turns = [active]
  render(<App />)
  await open(/Existing/)
  type("adjust")
  await click("Steer")
  await waitFor(() => expect(input()).toHaveValue(""))
  expect(posts).toEqual([{ ...target, expectedTurnId: active.id, opId: expect.any(String), text: "adjust" }])
  type("next")
  stop = () => {
    turns = [{ ...active, state: "interrupted" }]
    throw new Error("disconnect")
  }
  await click("Stop")
  await screen.findByText("Interrupted")
  expect(stops).toEqual([{ ...target, turnId: active.id }])
  expect(input()).toHaveValue("next")
  expect(button("Send message")).toBeEnabled()
})

it("reuses the hidden thread after a rejected first message only on explicit retry", async () => {
  send = ({ opId }) => Response.json({ opId, state: "rejected", threadId: "empty" })
  render(<App />)
  await open()
  type("first")
  enter()
  await screen.findByRole("button", { name: "Retry" })
  expect(location.hash).toBe("")
  expect(input()).toHaveValue("first")
  send = accepted
  await click("Retry")
  await screen.findByLabelText("Copy thread ID")
  expect(posts[1]).toMatchObject({ text: "first", threadId: "empty" })
  expect(posts[1].opId).not.toBe(posts[0].opId)
  expect(location.hash).toBe("#/p/p/t/empty")
})

it("reconciles an uncertain send before allowing explicit retry and never replays automatically", async () => {
  send = () => Promise.reject(new Error("lost"))
  const delay = Promise.withResolvers<Response>()
  lookup = () => delay.promise
  render(<App />)
  await open(/Existing/)
  type("verify")
  enter()
  await waitFor(() => expect(lookups).toEqual([posts[0].opId]))
  expect(button("Send message")).toBeDisabled()
  const count = snapshots.length
  delay.resolve(Response.json({ opId: posts[0].opId, state: "uncertain", ...target, firstSend: false }))
  await screen.findByText(/delivery uncertain/i)
  await waitFor(() => expect(button("Retry")).toBeEnabled())
  expect(snapshots.length).toBeGreaterThan(count)
  enter()
  expect(posts).toHaveLength(1)
  send = accepted
  await click("Retry")
  await waitFor(() => expect(input()).toHaveValue(""))
  expect(posts).toHaveLength(2)
  expect(posts[1].opId).not.toBe(posts[0].opId)
})

it("recovers a lost first acknowledgement on reload even when the thread is off-page", async () => {
  send = () => new Promise(() => {})
  const first = render(<App />)
  await open()
  type("private input")
  enter()
  first.unmount()
  const { opId } = posts[0]
  lookup = () => Response.json({ opId, projectId: "p", threadId: "created", state: "accepted", firstSend: true })
  render(<App />)
  await screen.findByLabelText("Copy thread ID")
  expect(snapshots.at(-1)).toBe("/api/snapshot?projectId=p&threadId=created")
  expect(input()).toHaveValue("")
  expect(lookups).toEqual([opId])
  expect(posts).toHaveLength(1)
  expect(sessionStorage.length).toBe(0)
})

it.each([true, false])("restores only the retry destination after a rejection on reload (first send %s)", async firstSend => {
  send = () => new Promise(() => {})
  const first = render(<App />)
  await open(firstSend ? "New chat in Kit" : /Existing/)
  type("failed")
  enter()
  first.unmount()
  const threadId = firstSend ? "empty" : "old"
  lookup = opId => Response.json({ opId, projectId: "p", threadId, state: "rejected", firstSend })
  render(<App />)
  await screen.findByRole("button", { name: "Retry" })
  expect(input()).toHaveValue("")
  expect(location.hash).toBe(firstSend ? "" : "#/p/p/t/old")
  type("retyped")
  send = accepted
  await click("Retry")
  await waitFor(() => expect(input()).toHaveValue(""))
  expect(posts[1]).toMatchObject({ projectId: "p", threadId, text: "retyped" })
})

it.each(["logout", "expiry"])("drops drafts and outstanding IDs on %s", async reason => {
  send = () => new Promise(() => {})
  render(<App />)
  await open()
  type("private")
  enter()
  if (reason === "logout") await click("Sign out")
  else fireEvent(window, new Event("sessionexpired"))
  const password = await screen.findByLabelText("Owner password")
  expect(sessionStorage.length).toBe(0)
  fireEvent.change(password, { target: { value: "password" } })
  await click("Sign in")
  await open()
  expect(input()).toHaveValue("")
  expect(lookups).toEqual([])
})

it("checks an outstanding send on reconnect even when its HTTP reply is still in flight", async () => {
  const delay = Promise.withResolvers<Response>()
  send = () => delay.promise
  lookup = opId => Response.json({ opId, state: "accepted", projectId: "p", threadId: "created", firstSend: true })
  render(<App />)
  await open()
  type("lost")
  enter()
  fireEvent(window, new Event("offline"))
  expect(input()).toHaveValue("lost")
  fireEvent(window, new Event("online"))
  await screen.findByLabelText("Copy thread ID")
  expect(location.hash).toBe("#/p/p/t/created")
  expect(lookups).toEqual([posts[0].opId])
  type("keep")
  await act(async () => delay.resolve(accepted(posts[0])))
  expect(input()).toHaveValue("keep")
  expect(posts).toHaveLength(1)
})

it("moves newer edits into the created conversation when the first reply arrives", async () => {
  const delay = Promise.withResolvers<Response>()
  send = () => delay.promise
  render(<App />)
  await open()
  type("original")
  enter()
  type("next")
  delay.resolve(accepted(posts[0]))
  await screen.findByLabelText("Copy thread ID")
  expect(input()).toHaveValue("next")
  await open()
  expect(input()).toHaveValue("")
})

it("keeps checking a pending operation without blocking sends to other threads", async () => {
  send = ({ opId }) => Response.json({ opId, state: "pending" })
  lookup = opId => Response.json({ opId, state: lookups.length === 1 ? "pending" : "accepted",
    projectId: "p", firstSend: true, threadId: "created" })
  render(<App />)
  await open()
  type("pending")
  enter()
  await waitFor(() => expect(lookups).toHaveLength(1))
  expect(button("Send message")).toBeDisabled()
  await open(/Existing/)
  type("another")
  expect(button("Send message")).toBeEnabled()
  await waitFor(() => expect(sessionStorage.length).toBe(0), { timeout: 2000 })
  expect(location.hash).toBe("#/p/p/t/old")
  expect(input()).toHaveValue("another")
  expect(posts).toHaveLength(1)
})

it("does not reopen a recovered operation after project removal", async () => {
  send = () => new Promise(() => {})
  const first = render(<App />)
  await open()
  type("processing")
  enter()
  first.unmount()
  data.projects = []
  lookup = opId => Response.json({ opId, state: "accepted", projectId: "p", threadId: "created", firstSend: true })
  render(<App />)
  await screen.findByText(/could not reopen/i)
  expect(location.hash).toBe("")
  expect(snapshots.some(url => url.includes("created"))).toBe(false)
})

it("confirms an uncertain first send by client ID from fresh history without retrying", async () => {
  send = ({ opId }) => Response.json({ opId, state: "uncertain", threadId: "created" })
  lookup = opId => {
    turns = [{ id: "turn", state: "completed", items: [{ type: "userMessage", id: "m", clientId: opId, text: "existing" }] }]
    return Response.json({ opId, state: "uncertain", threadId: "created", firstSend: true, projectId: "p" })
  }
  render(<App />)
  await open()
  type("existing")
  enter()
  await screen.findByLabelText("Copy thread ID")
  expect(input()).toHaveValue("")
  expect(posts).toHaveLength(1)
  expect(lookups).toEqual([posts[0].opId])
  expect(location.hash).toBe("#/p/p/t/created")
})

it("shows a real but unconfirmed first turn for review and keeps the original text", async () => {
  send = ({ opId }) => Response.json({ opId, state: "uncertain", threadId: "created" })
  lookup = opId => {
    turns = [{ id: "turn", state: "completed", items: [{ type: "userMessage", id: "m", text: "same" }] }]
    return Response.json({ opId, state: "uncertain", threadId: "created", firstSend: true, projectId: "p" })
  }
  render(<App />)
  await open()
  type("same")
  enter()
  await screen.findByLabelText("Copy thread ID")
  expect(input()).toHaveValue("same")
  expect(button("Retry")).toBeEnabled()
  expect(screen.getByText(/delivery uncertain/i)).toBeVisible()
  expect(posts).toHaveLength(1)
})

it("keeps the send locked after a failed lookup until a manual delivery check succeeds", async () => {
  send = () => Promise.reject(new Error("lost"))
  lookup = () => fail(503)
  render(<App />)
  await open()
  type("one")
  enter()
  await screen.findByRole("button", { name: "Check delivery" })
  expect(button("Send message")).toBeDisabled()
  expect(input()).toHaveValue("one")
  lookup = opId => Response.json({ opId, state: "accepted", threadId: "created", firstSend: true, projectId: "p" })
  await click("Check delivery")
  await screen.findByLabelText("Copy thread ID")
  expect(posts).toHaveLength(1)
  expect(input()).toHaveValue("")
})

it.each(["accepted", "lost"])("keeps the first-send lock when lookup beats POST reservation (%s reply)", async outcome => {
  const post = Promise.withResolvers<Response>()
  send = () => post.promise
  lookup = () => lookups.length === 1 ? fail(404) : accepted(posts[0])
  render(<App />)
  await open()
  type("check once")
  enter()
  fireEvent(window, new Event("offline"))
  await act(async () => { fireEvent(window, new Event("online")) })
  expect(lookups).toEqual([posts[0].opId])
  expect(JSON.stringify(sessionStorage)).toContain(posts[0].opId)
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
  expect(button("Send message")).toBeDisabled()
  enter()
  expect(posts).toHaveLength(1)
  if (outcome === "accepted") post.resolve(accepted(posts[0]))
  else post.reject(new Error("lost acknowledgement"))
  await screen.findByLabelText("Copy thread ID")
  expect(location.hash).toBe("#/p/p/t/created")
  expect(input()).toHaveValue("")
  expect(sessionStorage.length).toBe(0)
  expect(posts).toHaveLength(1)
  expect(lookups).toHaveLength(outcome === "accepted" ? 1 : 2)
})

it("offers the real conversation for review when navigation occurs during an uncertain first send", async () => {
  const check = Promise.withResolvers<Response>()
  send = ({ opId }) => Response.json({ opId, state: "uncertain", threadId: "created" })
  lookup = () => check.promise
  render(<App />)
  await open()
  type("same")
  enter()
  await waitFor(() => expect(lookups).toHaveLength(1))
  await open(/Existing/)
  type("unrelated")
  turns = [{ id: "turn", state: "completed", items: [{ type: "userMessage", id: "m", text: "same" }] }]
  check.resolve(Response.json({ opId: posts[0].opId, state: "uncertain", threadId: "created", firstSend: true, projectId: "p" }))
  await waitFor(() => expect(sessionStorage.length).toBe(0))
  expect(location.hash).toBe("#/p/p/t/old")
  expect(input()).toHaveValue("unrelated")
  await open()
  expect(input()).toHaveValue("same")
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
  enter()
  await click("Review conversation")
  await screen.findByLabelText("Copy thread ID")
  expect(location.hash).toBe("#/p/p/t/created")
  expect(input()).toHaveValue("same")
  expect(screen.getByText(/delivery uncertain/i)).toBeVisible()
  expect(posts).toHaveLength(1)
  send = accepted
  await click("Retry")
  await waitFor(() => expect(input()).toHaveValue(""))
  expect(posts[1]).toMatchObject({ threadId: "created", text: "same" })
})

it("rechecks an early 404 if the POST loses its reply during the lookup", async () => {
  const post = Promise.withResolvers<Response>()
  const firstCheck = Promise.withResolvers<Response>()
  send = () => post.promise
  lookup = () => lookups.length === 1 ? firstCheck.promise : accepted(posts[0])
  render(<App />)
  await open()
  type("pending")
  enter()
  fireEvent(window, new Event("offline"))
  fireEvent(window, new Event("online"))
  await waitFor(() => expect(lookups).toHaveLength(1))
  await act(async () => post.reject(new Error("lost acknowledgement")))
  expect(button("Send message")).toBeDisabled()
  firstCheck.resolve(fail(404))
  await screen.findByLabelText("Copy thread ID")
  expect(lookups).toEqual([posts[0].opId, posts[0].opId])
  expect(location.hash).toBe("#/p/p/t/created")
  expect(posts).toHaveLength(1)
})

it("can abandon an uncertain retry without losing the recovered conversation's own draft", async () => {
  const check = Promise.withResolvers<Response>()
  send = ({ opId }) => Response.json({ opId, state: "uncertain", threadId: target.threadId })
  lookup = () => check.promise
  render(<App />)
  await open()
  type("uncertain")
  enter()
  await waitFor(() => expect(lookups).toHaveLength(1))
  await open(/Existing/)
  type("keep this follow-up")
  turns = [{ id: "turn", state: "completed", items: [{ type: "userMessage", id: "m", text: "uncertain" }] }]
  check.resolve(Response.json({ opId: posts[0].opId, state: "uncertain", firstSend: true, ...target }))
  await waitFor(() => expect(sessionStorage.length).toBe(0))
  await open()
  await click("Review conversation")
  await screen.findByLabelText("Copy thread ID")
  expect(input()).toHaveValue("keep this follow-up")
  await open()
  expect(input()).toHaveValue("uncertain")
  type("a different project task")
  await click("Abandon retry")
  expect(posts).toHaveLength(1)
  expect(input()).toHaveValue("a different project task")
  expect(screen.queryByText(/delivery uncertain/i)).toBeNull()
  send = accepted
  await click("Send message")
  await screen.findByLabelText("Copy thread ID")
  expect(posts[1]).toEqual({ projectId: "p", defaultReviewerRevision: 0, text: "a different project task", opId: expect.any(String) })
  expect(location.hash).toBe("#/p/p/t/created")
  await open(/Existing/)
  expect(input()).toHaveValue("keep this follow-up")
})

it("allows a deliberate new chat when a recoverable first thread vanishes on retry", async () => {
  send = ({ opId }) => Response.json({ opId, state: "rejected", threadId: "empty" })
  render(<App />)
  await open()
  type("first")
  enter()
  await screen.findByRole("button", { name: "Retry" })
  send = () => fail(404)
  await click("Retry")
  await screen.findByText(/could duplicate/i)
  expect(posts[1].threadId).toBe("empty")
  expect(input()).toHaveValue("first")
  enter()
  await click("Use new chat")
  expect(posts).toHaveLength(2)
  send = accepted
  await click("Send message")
  await screen.findByLabelText("Copy thread ID")
  expect(posts[2]).toEqual({ opId: expect.any(String), projectId: "p", defaultReviewerRevision: 0, text: "first" })
})

it("can recheck an off-page crash from another conversation without blocking its draft", async () => {
  const receipt = { opId: crypto.randomUUID(), projectId: "q", threadId: "off-page", state: "uncertain" as const, firstSend: false }
  data.unresolved = [receipt]
  lookup = () => fail(503)
  history.replaceState(null, "", "/#/p/p/t/old")
  render(<App />)
  await screen.findByLabelText("Message Codex")
  type("another task")
  expect(button("Send message")).toBeEnabled()
  await click("Review delivery")
  await screen.findByText(/could not check delivery/i)
  expect(button("Send message")).toBeEnabled()
  lookup = () => {
    data.unresolved = []
    return Response.json(receipt)
  }
  await click("Check delivery")
  await screen.findByText(/delivery uncertain/i)
  await waitFor(() => expect(location.hash).toBe("#/p/q/t/off-page"))
  expect(lookups).toEqual([receipt.opId, receipt.opId])
  expect(posts).toHaveLength(0)
  await open(/Existing/)
  expect(input()).toHaveValue("another task")
})

it.each(["accepted", "uncertain"] as const)("keeps local drafts separate from a remote %s first send", async state => {
  vi.stubGlobal("URL", class extends URL {
    static override createObjectURL(file: File) { return "blob:" + file.name }
    static override revokeObjectURL() {}
  })
  const attach = (name: string) => fireEvent.change(screen.getByLabelText("Choose images"), {
    target: { files: [new File(["local"], name, { type: "image/png" })] },
  })
  const receipt = { opId: crypto.randomUUID(), ...target, firstSend: true, state: "uncertain" as const }
  data.unresolved = [receipt]
  lookup = () => {
    data.unresolved = []
    turns = [{ id: "remote", state: "completed", items: [{ type: "userMessage", id: "m", text: "original" }] }]
    return Response.json({ ...receipt, state })
  }
  render(<App />)
  if (state === "uncertain") {
    await open(/Existing/)
    type("existing draft")
    attach("existing.png")
  }
  await open()
  type("local draft")
  attach("private.png")
  fireEvent.change(await screen.findByLabelText("Model"), { target: { value: "custom" } })
  await click("Review delivery")
  await screen.findByLabelText("Copy thread ID")
  expect(location.hash).toBe("#/p/p/t/old")
  expect(input()).toHaveValue(state === "accepted" ? "" : "existing draft")
  expect(screen.queryByAltText("private.png")).toBeNull()
  if (state === "uncertain") {
    expect(screen.getByAltText("existing.png")).toBeVisible()
    expect(screen.getByText(/delivery uncertain/i)).toBeVisible()
  }
  await open()
  expect(input()).toHaveValue("local draft")
  expect(screen.getByAltText("private.png")).toBeVisible()
  expect(await screen.findByLabelText("Model")).toHaveValue("custom")
  expect(button("Send message")).toBeEnabled()
  expect(posts).toHaveLength(0)
})

it("does not retarget a new draft to an empty remote first thread", async () => {
  const receipt = { opId: crypto.randomUUID(), ...target, firstSend: true, state: "uncertain" as const }
  data.unresolved = [receipt]
  lookup = () => {
    data.unresolved = []
    return Response.json(receipt)
  }
  render(<App />)
  await open()
  type("unrelated")
  await click("Review delivery")
  await screen.findByText(/delivery uncertain/i)
  await open()
  expect(input()).toHaveValue("unrelated")
  await click("Send message")
  await screen.findByLabelText("Copy thread ID")
  expect(posts).toEqual([{ projectId: "p", defaultReviewerRevision: 0, opId: expect.any(String), text: "unrelated" }])
})

const reviewer = () => screen.getByRole("checkbox", { name: "Approve for me" })
it("keeps reviewer choices in the originating draft and uses a mixed state until known", async () => {
  render(<App />)
  await open()
  expect(reviewer()).toBePartiallyChecked()
  fireEvent.click(reviewer())
  expect(reviewer()).toBeChecked()
  await open("New chat in Other")
  expect(reviewer()).toBePartiallyChecked()
  await open()
  type("start")
  enter()
  expect(posts[0].draftReviewer).toBe("auto_review")
  expect(preferences).toEqual([])
})

it("lets the owner explicitly uncheck an automatic project default", async () => {
  defaultReviewer = "auto_review"
  render(<App />)
  await open()
  await waitFor(() => expect(reviewer()).toBeChecked())
  fireEvent.click(reviewer())
  type("manual")
  enter()
  expect(posts[0].draftReviewer).toBe("user")
})

it("fences normal sends while saving and reconciles a lost response without replay", async () => {
  data.reviewer = { choice: "user", revision: 3, observed: null, availability: "unknown" }
  const pending = Promise.withResolvers<Response>()
  savePreference = () => pending.promise
  render(<App />)
  await open(/Existing/)
  type("retain")
  fireEvent.click(reviewer())
  expect(button("Send message")).toBeDisabled()
  enter()
  expect(posts).toHaveLength(0)
  data.reviewer = { ...data.reviewer, choice: "auto_review", revision: 4 }
  pending.reject(new Error("lost"))
  await waitFor(() => expect(reviewer()).toBeChecked())
  expect(input()).toHaveValue("retain")
  expect(preferences).toEqual([{ ...target, revision: 3, choice: "auto_review" }])
  expect(posts).toHaveLength(0)
  await click("Send message")
  expect(posts[0].reviewerRevision).toBe(4)
})

it("leaves steering usable during reviewer save and omits preference fields", async () => {
  turns = [active]
  savePreference = () => new Promise(() => {})
  render(<App />)
  await open(/Existing/)
  fireEvent.click(reviewer())
  type("steer")
  expect(button("Stop")).toBeEnabled()
  await click("Steer")
  expect(posts[0]).not.toHaveProperty("defaultReviewerRevision")
  expect(posts[0]).not.toHaveProperty("reviewerRevision")
  expect(posts[0]).not.toHaveProperty("draftReviewer")
})

it("supports deliberate recovery for a restricted empty first turn", async () => {
  data.reviewer = { choice: "auto_review", revision: 1, observed: null, availability: "restricted" }
  send = ({ opId }) => Response.json({ opId, state: "rejected", threadId: "empty" })
  render(<App />)
  await open()
  fireEvent.click(reviewer())
  type("keep")
  enter()
  await screen.findByRole("button", { name: "Retry" })
  await waitFor(() => expect(reviewer()).toBeDisabled())
  savePreference = async () => Response.json({ ...data.reviewer, choice: null, revision: 2 })
  await click("Approval choices")
  expect(screen.getByRole("menuitemradio", { name: "Ask for approval" })).toBeDisabled()
  fireEvent.click(screen.getByRole("menuitemradio", { name: /Use Settings default/ }))
  await waitFor(() => expect(button("Retry")).toBeEnabled())
  expect(preferences).toEqual([{ projectId: "p", threadId: "empty", choice: null, revision: 1 }])
  expect(posts).toHaveLength(1)
  await click("Retry")
  expect(posts[1]).toMatchObject({ threadId: "empty", reviewerRevision: 2 })
  expect(posts[1]).not.toHaveProperty("draftReviewer")
})

it("keeps the send fence after accepted Steer while a reviewer save is pending", async () => {
  const calls = vi.spyOn(globalThis, "fetch")
  turns = [active]
  const pending = Promise.withResolvers<Response>()
  savePreference = () => pending.promise
  send = input => { turns = []; return accepted(input) }
  render(<App />)
  await open(/Existing/)
  fireEvent.click(reviewer())
  type("steer")
  await click("Steer")
  await screen.findByRole("button", { name: "Send message" })
  type("next")
  enter()
  expect(posts).toHaveLength(1)
  expect(button("Send message")).toBeDisabled()
  pending.resolve(Response.json({ revision: 1, choice: "auto_review", availability: "unknown", observed: null }))
  await waitFor(() => expect(button("Send message")).toBeEnabled())
  expect(input()).toHaveValue("next")
  enter()
  expect(posts[1]).toMatchObject({ reviewerRevision: 1, text: "next" })
  expect(calls.mock.calls.filter(([url]) => url === "/api/answers")).toHaveLength(0)
})

it("preserves text and images after a stale save and reads the new revision after restart", async () => {
  vi.stubGlobal("URL", class extends URL {
    static override createObjectURL() { return "blob:test" }
    static override revokeObjectURL() {}
  })
  data.reviewer = { choice: "user", revision: 1, availability: "unknown", observed: null }
  savePreference = async () => {
    data.reviewer = { choice: "auto_review", revision: 2, availability: "unknown", observed: null }
    return fail(409)
  }
  render(<App />)
  await open(/Existing/)
  type("stay")
  fireEvent.change(screen.getByLabelText("Choose images"), {
    target: { files: [new File(["local"], "image.png", { type: "image/png" })] },
  })
  fireEvent.click(reviewer())
  await waitFor(() => expect(reviewer()).toBeChecked())
  data.runtime.generation = "restarted"
  data.reviewer = { ...data.reviewer, choice: "user", revision: 3 }
  fireEvent(window, new Event("focus"))
  await waitFor(() => expect(reviewer()).not.toBeChecked())
  expect(input()).toHaveValue("stay")
  expect(button("Remove image.png")).toBeEnabled()
  expect(posts).toHaveLength(0)
})

it("omits a manual inherited default and never replays an uncertain explicit submission", async () => {
  defaultReviewer = "user"
  send = () => Promise.reject(new Error("lost"))
  lookup = opId => Response.json({ opId, state: "uncertain" })
  render(<App />)
  await open()
  await waitFor(() => expect(reviewer()).not.toBePartiallyChecked())
  expect(reviewer()).not.toBeChecked()
  fireEvent.click(reviewer())
  type("one")
  enter()
  await screen.findByRole("button", { name: "Retry" })
  expect(posts).toHaveLength(1)
  expect(posts[0].draftReviewer).toBe("auto_review")
  await open("New chat in Other")
  type("two")
  enter()
  expect(posts[1]).not.toHaveProperty("draftReviewer")
})

it("retains the draft and requires a deliberate send after an inherited reviewer conflict", async () => {
  data.preferences!.reviewer = { choice: "user", revision: 5 }
  data.reviewer = { choice: null, revision: 2, observed: "auto_review", availability: "supported" }
  send = () => {
    data.preferences!.reviewer = { choice: "auto_review", revision: 6 }
    return fail(409)
  }
  render(<App />)
  await open(/Existing/)
  expect(reviewer()).not.toBeChecked()
  type("keep me")
  enter()
  await waitFor(() => expect(reviewer()).toBeChecked())
  expect(input()).toHaveValue("keep me")
  expect(posts).toHaveLength(1)
  expect(posts[0]).toMatchObject({ reviewerRevision: 2, defaultReviewerRevision: 5 })
  send = accepted
  await click("Retry")
  expect(posts[1]).toMatchObject({ reviewerRevision: 2, defaultReviewerRevision: 6 })
})

it("requires a refresh for unknown inherited preferences", async () => {
  delete data.preferences
  render(<App />)
  await open()
  type("keep me")
  expect(button("Send message")).toBeDisabled()
  enter()
  expect(posts).toHaveLength(0)
  expect(input()).toHaveValue("keep me")
  expect(screen.getByText(/Refresh.*reviewer/)).toBeVisible()
})

it("omits the global revision for an explicit matching choice", async () => {
  data.preferences!.reviewer = { choice: "user", revision: 5 }
  data.reviewer = { choice: "user", revision: 2, observed: null, availability: "unknown" }
  render(<App />)
  await open(/Existing/)
  await click("Approval choices")
  expect(screen.getByRole("menuitemradio", { checked: true })).toHaveTextContent("Ask for approval")
  fireEvent.keyDown(document.activeElement!, { key: "Escape" })
  expect(button("Approval choices")).toHaveFocus()
  type("send me")
  enter()
  expect(posts[0]).toMatchObject({ reviewerRevision: 2 })
  expect(posts[0]).not.toHaveProperty("defaultReviewerRevision")
})

it("distinguishes inherited next-turn routing from a different active reviewer", async () => {
  turns = [active]
  data.preferences!.reviewer = { choice: "auto_review", revision: 5 }
  data.reviewer = { choice: null, revision: 2, observed: "user", availability: "supported" }
  render(<App />)
  await open(/Existing/)
  expect(reviewer()).toBeChecked()
  expect(reviewer()).toHaveAccessibleDescription(/Last reported by Codex: manual/)
})

it("keeps explicit matching overrides and confirms only entry into global automatic review", async () => {
  const user = userEvent.setup()
  const confirm = vi.fn(() => false)
  vi.stubGlobal("confirm", confirm)
  render(<App />)
  await open()
  const checkbox = reviewer()
  expect(checkbox).toBePartiallyChecked()
  await user.click(checkbox)
  await user.click(checkbox)
  expect(checkbox).not.toBeChecked()
  await user.click(button("Approval choices"))
  const menuItems = screen.getAllByRole("menuitemradio")
  expect(menuItems).toHaveLength(3)
  expect(menuItems[0]).toHaveTextContent(/Use Settings default.*Codex default/)
  expect(menuItems[1]).toHaveFocus()
  await user.keyboard("{ArrowDown}{Enter}")
  expect(checkbox).toBeChecked()
  expect(confirm).not.toHaveBeenCalled()
  await click("Settings")
  await click("Permissions")
  expect(screen.getByText(/Current conversation.*Approve for me.*explicit/i)).toBeVisible()
  await user.click(screen.getByRole("radio", { name: "Approve for me" }))
  expect(confirm).toHaveBeenCalledOnce()
  expect(preferences).toEqual([])
})

it.each(["stale", "lost"])("refreshes a %s global preference save once without replay", async failure => {
  savePreference = async () => {
    data.preferences!.reviewer = { choice: "user", revision: 1 }
    if (failure === "lost") throw new TypeError("fetch failed")
    return fail(409)
  }
  render(<App />)
  await open(/Existing/)
  await click("Settings")
  await click("Permissions")
  expect(screen.getByText(/Current conversation.*Settings default.*Codex default/i)).toBeVisible()
  fireEvent.click(screen.getByRole("radio", { name: "Ask for approval" }))
  await waitFor(() => expect(screen.getByRole("radio", { name: "Ask for approval" })).toBeChecked())
  expect(screen.getByRole("alert")).toHaveTextContent(/could not confirm/i)
  expect(preferences).toEqual([{ key: "reviewer", choice: "user", revision: 0 }])
})

it("clears a draft override using the keyboard and follows Settings again", async () => {
  data.preferences!.reviewer = { choice: "user", revision: 5 }
  render(<App />)
  await open()
  fireEvent.click(reviewer())
  expect(reviewer()).toBeChecked()
  const user = userEvent.setup()
  await user.click(button("Approval choices"))
  expect(screen.getAllByRole("menuitemradio", { checked: true })).toHaveLength(1)
  await user.keyboard("{ArrowDown}")
  expect(document.activeElement).toHaveTextContent(/Use Settings default.*Ask for approval/)
  await user.keyboard("{Enter}")
  expect(reviewer()).not.toBeChecked()
  expect(button("Approval choices")).toHaveFocus()
  type("inherit")
  enter()
  expect(posts[0]).toMatchObject({ defaultReviewerRevision: 5 })
  expect(posts[0]).not.toHaveProperty("draftReviewer")
})

it("keeps next-turn guidance in the checkbox description without a visible reminder", async () => {
  turns = [active]
  data.reviewer = { choice: "auto_review", revision: 1, observed: null, availability: "unknown" }
  render(<App />)
  await open(/Existing/)
  expect(reviewer()).toBeChecked()
  expect(reviewer()).toHaveAccessibleDescription(/Next turn.*Active work keeps its current reviewer/)
  expect(screen.queryByText(/Current turn unchanged/)).not.toBeInTheDocument()
})

it("leaves Tab navigation unchanged and keeps generation out of unsent drafts", async () => {
  data.titlesAvailable = true
  render(<App />)
  await open()
  type("Draft")
  input().focus()
  await userEvent.tab()
  expect(input()).not.toHaveFocus()
  expect(input()).toHaveValue("Draft")
  expect(screen.queryByLabelText("Rename conversation")).toBeNull()
  expect(posts).toHaveLength(0)
})

it("requests a prediction deliberately, ignores late output and accepts with Tab without sending", async () => {
  turns = [{ id: "last", state: "completed", items: [] }]
  data.titlesAvailable = true
  data.selectedName = { ...target, title: "Existing", nativeName: null }
  data.preferences!.predictions.enabled = true
  const late = Promise.withResolvers<Response>()
  const generate = vi.fn(() => late.promise)
  prediction = generate
  render(<App />)
  await open(/Existing/)
  expect(generate).not.toHaveBeenCalled()
  await click("Suggest prompt")
  type("My draft")
  await act(async () => late.resolve(Response.json({ status: "suggested", text: "Late" })))
  expect(input()).toHaveValue("My draft")
  type("")
  expect(screen.queryByLabelText("Accept suggested prompt")).toBeNull()
  prediction = async () => Response.json({ status: "suggested", text: "Could you add tests?" })
  await click("Suggest prompt")
  await screen.findByLabelText("Accept suggested prompt")
  fireEvent.keyDown(input(), { key: "Tab" })
  expect(input()).toHaveValue("Could you add tests?")
  expect(posts).toHaveLength(0)
})
