// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { RenameConversation } from "../../src/web/RenameConversation"

const target = { projectId: "p", threadId: "t" }
const value = { ...target, title: "Backups", nativeName: "Backups" }
const newer = { ...target, title: "From phone", nativeName: "From phone" }
const props = { value, ready: true, titlesAvailable: true, close: vi.fn(), refresh: vi.fn() }
const button = (name: string) => screen.getByRole("button", { name })
const click = (name: string) => fireEvent.click(button(name))
const input = () => screen.getByRole("textbox")
const edit = (value: string) => fireEvent.change(input(), { target: { value } })
const save = vi.fn()
const cancel = vi.fn()
const suggest = vi.fn()

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    if (path === "/api/threads/rename") {
      save(body)
      return Response.json({ status: "saved", current: value })
    }
    if (path === "/api/threads/cancel-title") {
      cancel(body)
      return new Response(null, { status: 204 })
    }
    if (path === "/api/threads/suggest-title") return Response.json(await suggest(body, init.signal))
    throw new Error("Unexpected request")
  })
  suggest.mockResolvedValue({ status: "suggested", title: "Suggested" })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks() })

it("preserves a typed suggestion when another device renames and Enter is pressed", async () => {
  const view = render(<RenameConversation {...props} />)
  click("Generate title")
  await screen.findByDisplayValue("Suggested")
  edit("My edit")
  view.rerender(<RenameConversation {...props} value={newer} />)
  fireEvent.keyDown(input(), { key: "Enter" })
  expect(input()).toHaveValue("My edit")
  expect(save).not.toHaveBeenCalled()
  expect(screen.getByText("Save over newer name")).toBeVisible()
  click("Use newer name")
  expect(input()).toHaveValue("From phone")
  expect(button("Save")).toBeEnabled()
  expect(save).not.toHaveBeenCalled()
  view.rerender(<RenameConversation {...props} />)
  click("Save over newer name")
  await screen.findByText("Save over newer name")
  expect(save).toHaveBeenCalledWith({ ...target, expectedName: "Backups", name: "From phone" })
})

it("regenerates deliberately, restores the previous edit once and saves only on demand", async () => {
  render(<RenameConversation {...props} />)
  expect(screen.getByText(/usage/i)).toBeVisible()
  click("Generate title")
  await screen.findByDisplayValue("Suggested")
  edit("Previous edit")
  suggest.mockResolvedValueOnce({ status: "suggested", title: "Fresh suggestion" })
  click("Regenerate")
  await screen.findByDisplayValue("Fresh suggestion")
  expect(suggest.mock.calls[0][0]).toEqual({ ...target, expectedName: "Backups", requestId: expect.any(String) })
  expect(suggest.mock.calls[1][0].requestId).not.toBe(suggest.mock.calls[0][0].requestId)
  click("Undo")
  expect(input()).toHaveValue("Previous edit")
  expect(screen.queryByText("Undo")).toBeNull()
  expect(save).not.toHaveBeenCalled()
  click("Save")
  await vi.waitFor(() => expect(props.close).toHaveBeenCalledOnce())
  expect(save).toHaveBeenCalledWith({ ...target, expectedName: "Backups", name: "Previous edit" })
})

it.each(["typing", "switch", "cancel", "rename"])("ignores late replies after %s", async reason => {
  const late = Promise.withResolvers<unknown>()
  suggest.mockReturnValueOnce(late.promise)
  const view = render(<RenameConversation {...props} />)
  click("Generate title")
  expect(screen.getByText(/Generating/)).toBeVisible()
  const [body, signal] = suggest.mock.calls[0]
  if (reason === "typing") edit("Typed")
  if (reason === "switch") view.unmount()
  if (reason === "cancel") click("Cancel generation")
  if (reason === "rename") view.rerender(<RenameConversation {...props} value={newer} />)
  expect(signal.aborted).toBe(true)
  expect(cancel).toHaveBeenCalledWith({ ...target, requestId: body.requestId })
  await act(async () => late.resolve({ status: "suggested", title: "Late" }))
  expect(screen.queryByDisplayValue("Late")).toBeNull()
  if (reason !== "switch") expect(input()).toHaveValue(reason === "typing" ? "Typed" : "Backups")
  expect(save).not.toHaveBeenCalled()
})

it.each(["abstained", "unavailable", "busy", "stale", "error"])("preserves the edit on %s", async status => {
  suggest.mockResolvedValueOnce({ status })
  render(<RenameConversation {...props} />)
  edit("Keep")
  click("Generate title")
  await screen.findByText(/not enough context|unavailable|busy|changed|couldn’t/i)
  expect(input()).toHaveValue("Keep")
  expect(button("Save")).toBeEnabled()
  if (status === "stale") expect(props.refresh).toHaveBeenCalledOnce()
})
