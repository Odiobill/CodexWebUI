// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { Composer } from "../../src/web/Composer"
import { Conversation } from "../../src/web/Conversation"
import type { Workspace } from "../../src/web/workspace"

const target = { projectId: "p", threadId: "t" }
const workspace: Workspace = {
  connection: "connected", refresh: vi.fn(), loadTurns: vi.fn(), loadThreads: vi.fn(),
  snapshot: { generation: "g", seq: 1, target, pending: [], summaries: [], partials: [], unread: [],
    reviewer: { choice: null, revision: 0, observed: null, availability: "unknown" },
    preferences: { reviewer: { choice: null, revision: 0 }, predictions: { enabled: false, revision: 0 }, naming: { enabled: false, revision: 0 } },
    runtime: { generation: "g", message: "" }, warning: null, turns: { items: [], next: null }, next: {}, notices: [],
    projects: [{ id: "p", name: "Kit", path: "/test", available: true }] },
}
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAE0lEQVQImWP4z8DwnwGM/zMwAAAf7gP9qS/A4gAAAABJRU5ErkJggg=="
const file = (name: string, type = "image/png") => new File([Uint8Array.from(atob(png.split(",")[1]), ch => ch.charCodeAt(0))], name, { type })
const input = () => screen.getByLabelText("Message Codex")
const send = () => screen.getByRole("button", { name: "Send message" })
const posts: FormData[] = []
const revoke = vi.fn()
beforeEach(() => {
  posts.length = 0
  revoke.mockClear()
  vi.stubGlobal("URL", class extends URL {
    static override createObjectURL(blob: File) { return "blob:" + blob.name }
    static override revokeObjectURL = revoke
  })
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url !== "/api/turns") return Response.json({}, { status: 503 })
    const form = init.body as FormData
    posts.push(form)
    if (posts.length === 1) return Response.json({ message: "Invalid image" }, { status: 415 })
    return Response.json({ opId: JSON.parse(String(form.get("send"))).opId, state: "accepted", threadId: "t" })
  })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear() })

it("previews pasted, dropped, gallery and camera files locally and revokes removed and unmounted URLs", () => {
  const view = render(<Composer projectId="p" workspace={workspace} onCreated={vi.fn()} />)
  fireEvent.paste(input(), { clipboardData: { files: [file("paste")] } })
  fireEvent.drop(input(), { dataTransfer: { files: [file("drop")] } })
  const gallery = screen.getByLabelText("Choose images")
  const camera = screen.getByLabelText("Take photo")
  expect(gallery).toHaveAttribute("multiple")
  expect(camera).toHaveAttribute("capture", "environment")
  fireEvent.change(gallery, { target: { files: [file("gallery")] } })
  fireEvent.change(camera, { target: { files: [file("camera")] } })
  expect(screen.getAllByRole("img").map(img => img.getAttribute("src"))).toEqual(["blob:paste", "blob:drop", "blob:gallery", "blob:camera"])
  expect(send()).toBeDisabled()
  expect(posts).toHaveLength(0)
  fireEvent.drop(input(), { dataTransfer: { files: [file("extra")] } })
  expect(screen.getByRole("alert")).toHaveTextContent(/4/)
  fireEvent.click(screen.getByRole("button", { name: "Remove drop" }))
  expect(revoke).toHaveBeenCalledWith("blob:drop")
  fireEvent.paste(input(), { clipboardData: { files: [file("fake", "image/svg+xml")] } })
  expect(screen.getByRole("alert")).toHaveTextContent(/PNG.*JPEG.*WebP/)
  view.unmount()
  for (const name of ["paste", "gallery", "camera"]) expect(revoke).toHaveBeenCalledWith("blob:" + name)
})

it("accepts a pasted file from clipboard items and rejects a file above 10 MiB", () => {
  render(<Composer projectId="p" workspace={workspace} onCreated={vi.fn()} />)
  fireEvent.paste(input(), { clipboardData: { items: [{ kind: "file", getAsFile: () => file("paste") }] } })
  expect(screen.getByRole("img")).toHaveAttribute("src", "blob:paste")
  const tooBig = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "huge.png", { type: "image/png" })
  fireEvent.drop(input(), { dataTransfer: { files: [tooBig] } })
  expect(screen.getByRole("alert")).toHaveTextContent(/10 MiB/)
  expect(screen.getByRole("img")).toHaveAttribute("src", "blob:paste")
})

it("retains a failed upload with its draft and clears it only on successful retry", async () => {
  const created = vi.fn()
  render(<Composer projectId="p" workspace={workspace} onCreated={created} />)
  fireEvent.paste(input(), { clipboardData: { files: [file("private.png")] } })
  fireEvent.change(input(), { target: { value: "Review" } })
  fireEvent.click(send())
  expect(await screen.findByText("Invalid image")).toBeVisible()
  expect(input()).toHaveValue("Review")
  expect(screen.getByRole("img")).toBeVisible()
  expect((posts[0].get("image") as File).name).toBe("private.png")
  expect(JSON.parse(String(posts[0].get("send")))).toMatchObject({ text: "Review", defaultReviewerRevision: 0 })
  expect(JSON.stringify(sessionStorage)).not.toContain("private.png")
  fireEvent.click(screen.getByRole("button", { name: "Retry" }))
  await waitFor(() => expect(created).toHaveBeenCalledWith(target))
  expect(screen.queryByRole("img")).toBeNull()
  expect(revoke).toHaveBeenCalledWith("blob:private.png")
})

it("supports an image-only follow-up and never fetches transcript paths or remote images", () => {
  const images = [png, "/private/path", "https://bad", "data:image/svg+xml;base64,QQ==", null]
  const turns = { items: [{ id: "run", state: "completed" as const, items: [{ id: "u", type: "userMessage", text: "", images }] }], next: null }
  render(<><Conversation target={target} workspace={{ ...workspace, snapshot: { ...workspace.snapshot!, turns } }} />
    <Composer {...target} workspace={workspace} onCreated={vi.fn()} /></>)
  expect(screen.getByRole("img")).toHaveAttribute("src", png)
  expect(screen.getAllByText("Image unavailable")).toHaveLength(4)
  fireEvent.error(screen.getByRole("img"))
  expect(screen.getAllByText("Image unavailable")).toHaveLength(5)
  fireEvent.drop(input(), { dataTransfer: { files: [file("screenshot")] } })
  expect(send()).toBeEnabled()
})

it("retains the file, text and explicit intent when a reviewer check conflicts", async () => {
  const snapshot = { ...workspace.snapshot!, reviewer: {
    choice: "user" as const, revision: 2, observed: null, availability: "supported" as const,
  }, preferences: { ...workspace.snapshot!.preferences!, reviewer: { choice: "auto_review" as const, revision: 3 } } }
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/turns") posts.push(init.body as FormData)
    return Response.json({ message: "Approval reviewer changed" }, { status: 409 })
  })
  render(<Composer {...target} workspace={{ ...workspace, snapshot }} onCreated={vi.fn()} />)
  fireEvent.paste(input(), { clipboardData: { files: [file("draft.png")] } })
  fireEvent.change(input(), { target: { value: "keep me" } })
  fireEvent.click(send())
  await screen.findByRole("button", { name: "Retry" })
  expect(posts).toHaveLength(1)
  expect(JSON.parse(String(posts[0].get("send")))).toMatchObject({ reviewerRevision: 2 })
  expect(JSON.parse(String(posts[0].get("send")))).not.toHaveProperty("defaultReviewerRevision")
  expect(input()).toHaveValue("keep me")
  expect(screen.getByRole("img")).toBeVisible()
  expect(screen.getByRole("checkbox")).not.toBeChecked()
})
