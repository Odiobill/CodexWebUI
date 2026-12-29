import { expect, type Page, type Request } from "@playwright/test"
import { pwdScope } from "../fixtures/approval"
import { device, select, signIn, start, syntheticTitles, test, type Fixture } from "./fixture"

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
const root = "chat-1"

async function spawn(fixture: Fixture, childId: string, nickname: string, threadId = root) {
  const child = fixture.app.runtime.current!
  await child.call("fixture/spawn", { threadId, childId, nickname, activity: threadId !== root })
}

async function ask(fixture: Fixture, threadId: string) {
  expect(await fixture.app.runtime.current!.call("fixture/approval", { threadId, scope: pwdScope })).toBe(true)
}

async function replies(fixture: Fixture) {
  const activity = await fixture.app.runtime.current!.call("fixture/activity", {}) as { nativeReplies: unknown[] }
  return activity.nativeReplies
}

test("answers a waiting worker once after closing desktop and reopening on phone", async ({ browser, fixture }) => {
  const desktop = await device(browser, fixture, 1190)
  await start(desktop, "Gateway", "Handoff")
  await spawn(fixture, "worker-a", "Atlas")
  await ask(fixture, "worker-a")
  await expect(button(desktop, "Allow once")).toBeVisible()
  await desktop.close()

  const phone = await device(browser, fixture, 389)
  await select(phone, /^Handoff/)
  await expect(phone.getByText("Allow once", { exact: true })).toHaveCount(1)
  await button(phone, "Allow once").tap()
  await expect.poll(() => replies(fixture)).toEqual([{ threadId: "worker-a", decision: "accept" }])
  await phone.reload()
  await expect(phone.getByRole("heading", { name: "Handoff" })).toBeVisible()
  await expect(button(phone, "Allow once")).toHaveCount(0)
  const nativeReplies = await replies(fixture)
  expect(nativeReplies).toHaveLength(1)
  await phone.close()
})

async function complete(fixture: Fixture, threadId = root, text = "Updated backup retention rules") {
  expect(await fixture.app.runtime.current!.call("fixture/complete", { threadId, text })).toBe(true)
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}

test("answers siblings in reverse order across a parent follow-up and a competing device", async ({ browser, fixture }) => {
  const desktop = await device(browser, fixture, 1190)
  await start(desktop, "Gateway", "Parallel")
  const phone = await device(browser, fixture, 320)
  await select(phone, /^Parallel/)
  await button(desktop, "Settings").click()
  await desktop.getByLabel("Appearance").selectOption("dark")
  await spawn(fixture, "worker-a", "Atlas")
  await ask(fixture, "worker-a")
  await expect(phone.getByText("1 request awaiting your input")).toBeVisible()
  await spawn(fixture, "worker-b", "Nova")
  await ask(fixture, "worker-b")
  await expect(desktop.getByText("Codex needs input (2)")).toBeVisible()
  await button(desktop, "Review").click()
  await desktop.getByRole("button", { name: /^2\. Parallel/ }).click()
  await expect(desktop.getByRole("button", { name: /^Agent 2/ })).toHaveAttribute("aria-expanded", "true")
  await fits(desktop)
  await fits(phone)
  await button(desktop, "Allow once").press("Enter")
  await expect(phone.getByText("1 request awaiting your input")).toBeVisible()
  await expect.poll(() => replies(fixture)).toEqual([{ threadId: "worker-b", decision: "accept" }])
  await complete(fixture)
  await expect(phone.getByText("Main task completed")).toBeVisible()
  await phone.getByLabel("Message Codex").fill("Follow up")
  await button(phone, "Send message").tap()
  await expect(desktop.getByText("Main task working")).toBeVisible()

  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await phone.route("**/api/answers", async route => {
    held.resolve()
    await release.promise
    await route.continue()
  })
  const response = phone.waitForResponse("**/api/answers")
  await button(phone, "Allow once").tap()
  await held.promise
  await button(desktop, "Allow once").click()
  await expect(button(desktop, "Allow once")).toHaveCount(0)
  release.resolve()
  expect((await response).status()).toBe(409)
  await expect(button(phone, "Allow once")).toHaveCount(0)
  expect(await replies(fixture)).toEqual([
    { threadId: "worker-b", decision: "accept" }, { threadId: "worker-a", decision: "accept" },
  ])
  await Promise.all([desktop.close(), phone.close()])
})

test("stops only a nested worker and drops stale confirmations on both devices", async ({ browser, fixture }) => {
  const desktop = await device(browser, fixture, 1190)
  await start(desktop, "Gateway", "Nested")
  await spawn(fixture, "worker-a", "Atlas")
  await spawn(fixture, "nested", "Nova", "worker-a")
  const phone = await device(browser, fixture, 389)
  await select(phone, /^Nested/)
  for (const page of [phone, desktop]) {
    await page.getByText("2 agents still active").click()
    await expect(page.getByText(/via Agent 1/)).toBeVisible()
    await fits(page)
    await button(page, "Stop Agent 2").click()
    await expect(page.getByRole("dialog", { name: "Stop Agent 2?" })).toBeVisible()
  }
  await button(phone, "Stop agent").tap()
  await expect(desktop.getByRole("dialog")).toHaveCount(0)
  await expect(desktop.getByText("Stopping…")).toBeVisible()
  await complete(fixture, "nested")
  for (const page of [phone, desktop]) {
    await expect(page.getByText("1 agent still active")).toBeVisible()
    await expect(button(page, "Stop Agent 1")).toBeEnabled()
    await expect(button(page, "Stop Agent 2")).toHaveCount(0)
  }
  expect(await fixture.app.runtime.current!.call("fixture/optional", {})).toMatchObject({
    optionalCalls: [{ method: "turn/interrupt", params: { threadId: "nested", turnId: "nested-turn" } }],
  })
  expect(await replies(fixture)).toEqual([])
  await Promise.all([desktop.close(), phone.close()])
})

test("keeps an inherited multipart draft through a conflict and retries under the latest default", async ({ browser, fixture }) => {
  const desktop = await device(browser, fixture, 1190)
  const phone = await device(browser, fixture, 389)
  await select(phone, /^New chat in Gateway/)
  const reviewer = phone.getByRole("checkbox", { name: "Approve for me" })
  const editor = phone.getByLabel("Message Codex")
  await editor.fill("Draft with image")
  await phone.getByLabel("Choose images").setInputFiles("public/icon-192.png")
  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const revisions: number[] = []
  await phone.route("**/api/turns", async route => {
    const request = route.request()
    const form = await new Response(Uint8Array.from(request.postDataBuffer()!), { headers: request.headers() }).formData()
    revisions.push(JSON.parse(String(form.get("send"))).defaultReviewerRevision)
    expect(form.get("image")).toBeTruthy()
    if (revisions.length === 1) {
      held.resolve()
      await release.promise
    }
    await route.continue()
  })
  const conflict = phone.waitForResponse("**/api/turns")
  await button(phone, "Send message").tap()
  await held.promise
  await button(desktop, "Settings").click()
  await button(desktop, "Permissions").click()
  desktop.once("dialog", dialog => dialog.accept())
  await desktop.getByRole("radio", { name: "Approve for me" }).click()
  await expect(reviewer).toBeChecked()
  release.resolve()
  expect((await conflict).status()).toBe(409)
  await expect(button(phone, "Retry")).toBeEnabled()
  await expect(editor).toHaveValue("Draft with image")
  await expect(button(phone, "Remove icon-192.png")).toBeVisible()
  expect(await fixture.app.runtime.current!.call("fixture/status", {})).toMatchObject({ starts: 0 })
  await desktop.getByRole("radio", { name: "Ask for approval" }).click()
  await expect(reviewer).toHaveAccessibleDescription(/Settings default · Ask for approval/)
  await button(phone, "Retry").tap()
  await expect(button(phone, "Steer")).toBeVisible()
  expect(revisions).toEqual([0, 2])
  expect(await fixture.app.runtime.current!.call("fixture/status", {})).toMatchObject({ starts: 1 })
  await reviewer.tap()
  await expect(reviewer).toHaveAccessibleDescription(/Explicit choice · Approve for me/)
  await desktop.getByRole("radio", { name: "Use Codex default" }).click()
  await button(phone, "Approval choices").tap()
  await expect(phone.getByRole("menuitemradio", { name: /Use Settings default.*Use Codex default/ })).toHaveAttribute("aria-checked", "false")
  await expect(phone.getByRole("menuitemradio", { name: "Approve for me" })).toHaveAttribute("aria-checked", "true")
  await Promise.all([desktop.close(), phone.close()])
})

test("keeps hidden results unread until Settings closes and preserves scroll and keyboard focus", async ({ browser, fixture }) => {
  const page = await device(browser, fixture, 1190)
  await start(page, "Gateway", "Hidden result")
  const child = fixture.app.runtime.current!
  const text = "Detailed review of the proposed change.\n\n".repeat(80)
  await child.call("fixture/stream", { threadId: root, delta: text })
  const article = page.getByRole("article")
  await expect.poll(() => article.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(500)
  await article.evaluate(el => { el.scrollTop = 100 })
  await button(page, "Settings").press("Enter")
  await button(page, "Conversations").click()
  await expect(page.getByLabel("Automatically name new conversations")).toBeDisabled()
  await expect(page.getByLabel("Prompt predictions")).toBeDisabled()
  await button(page, "Back to chat").click()
  await expect(button(page, "Settings")).toBeFocused()
  expect(await article.evaluate(el => el.scrollTop)).toBe(100)
  await article.evaluate(el => { el.scrollTop = el.scrollHeight })
  await button(page, "Settings").click()
  await complete(fixture, root, text)
  await expect.poll(async () => (await fixture.app.live.snapshot()).unread).toHaveLength(1)
  await button(page, "Permissions").click()
  await expect(page.getByText("Default approval behavior")).toBeVisible()
  expect((await fixture.app.live.snapshot()).unread).toHaveLength(1)
  const read = page.waitForResponse("**/api/read")
  await button(page, "Back to chat").click()
  expect((await read).ok()).toBe(true)
  await expect.poll(async () => (await fixture.app.live.snapshot()).unread).toHaveLength(0)
  await page.close()
})

async function settleRequest(page: Page, request: Request) {
  // Follow this exact browser request, even if a refresh uses the same URL.
  // An abort before headers resolves response() with null.
  const response = await request.response()
  if (response) await response.finished()
  else expect(request.failure()).not.toBeNull()
  // Let the fetch continuation run and React commit before inspecting the dialog.
  await page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
}

test("suggests for an old chat and ignores a late result after an external rename", async ({ browser, fixture }) => {
  const page = await device(browser, fixture, 1190)
  const samples = syntheticTitles(fixture)
  await page.reload()
  await select(page, /^Backup dry run/)
  await button(page, "Rename conversation").click()
  const title = page.getByLabel("Title", { exact: true })
  await title.fill("Local changes")
  await button(page, "Generate title").click()
  await expect.poll(() => samples.length).toBe(1)
  samples[0].resolve("Review backup retention")
  await expect(title).toHaveValue("Review backup retention")
  await button(page, "Undo").click()
  await expect(title).toHaveValue("Local changes")
  const regeneration = page.waitForRequest("**/api/threads/suggest-title")
  await button(page, "Regenerate").click()
  await expect.poll(() => samples.length).toBe(2)
  await fixture.app.runtime.current!.call("thread/name/set", { threadId: "backup", name: "Remote changes" })
  await expect(page.getByLabel("Your title")).toHaveValue("Local changes")
  samples[1].resolve("Late synthetic title")
  await settleRequest(page, await regeneration)
  await expect(button(page, "Save over newer name")).toBeVisible()
  await expect(page.getByLabel("Your title")).toHaveValue("Local changes")
  await button(page, "Cancel").click()
  await expect(page.getByRole("heading", { name: "Remote changes" })).toBeVisible()
  expect(await fixture.app.runtime.current!.call("fixture/status", {})).toMatchObject({ starts: 0 })
  await page.close()
})

test("limits automatic suggestions to the first three exchanges and saves a fresh chat once", async ({ browser, fixture }) => {
  const page = await device(browser, fixture, 1190)
  const samples = syntheticTitles(fixture)
  await page.reload()
  await button(page, "Settings").click()
  await button(page, "Conversations").click()
  const saved = page.waitForResponse("**/api/preferences")
  await page.getByLabel("Automatically name new conversations").click()
  expect((await saved).ok()).toBe(true)
  await expect(page.getByLabel("Automatically name new conversations")).toBeChecked()
  await button(page, "Back to chat").click()
  await start(page, "Gateway", "Review backup retention")
  for (let i = 0; i < 4; i++) {
    if (i) {
      await page.getByLabel("Message Codex").fill("Check retention rule " + i)
      await button(page, "Send message").click()
      await expect(button(page, "Steer")).toBeVisible()
    }
    await complete(fixture)
    if (i < 3) {
      await expect.poll(() => samples.length).toBe(i + 1)
      samples[i].resolve(null)
    }
    await expect(button(page, "Send message")).toBeVisible()
  }
  await start(page, "Gateway", "Build incremental backups")
  await complete(fixture, "chat-2")
  await expect.poll(() => samples.map(sample => sample.turn)).toEqual(["turn-1", "turn-2", "turn-3", "turn-5"])
  samples[3].resolve("Build incremental backups safely")
  await expect(page.getByRole("heading", { name: "Build incremental backups safely" })).toBeVisible()
  expect(await fixture.app.runtime.current!.call("fixture/status", {})).toMatchObject({ starts: 5 })
  await page.close()
})

test("coordinates one blocked alert across tabs and stays silent when the pending request reloads", async ({ browser, fixture }) => {
  const context = await browser.newContext({ viewport: { width: 1190, height: 814 }, serviceWorkers: "block" })
  const page = await context.newPage()
  let attempts = 0
  await context.exposeFunction("attemptedPlayback", () => { attempts++ })
  await context.addInitScript(() => {
    Object.defineProperty(window, "AudioContext", { value: class {
      constructor() {
        void (window as Window & typeof globalThis & { attemptedPlayback(): Promise<void> }).attemptedPlayback()
        throw new DOMException("Blocked", "NotAllowedError")
      }
    } })
  })
  await signIn(page, fixture)
  await start(page, "Gateway", "Overlapping tabs")
  const other = await context.newPage()
  await other.goto(page.url())
  await expect(button(other, "Steer")).toBeVisible()
  for (const tab of [page, other]) {
    await button(tab, "Settings").click()
    await button(tab, "Notifications").click()
  }
  const sound = (tab: Page) => tab.getByRole("combobox", { name: "Sound" })
  await expect(sound(page)).toHaveValue("none")
  await expect(sound(page).locator("option[value=boop]")).toBeEnabled()
  await sound(page).selectOption("boop")
  await expect(sound(other)).toHaveValue("boop")
  await button(page, "Preview").click()
  await expect(page.getByText(/Sound couldn’t play/)).toBeVisible()
  await expect.poll(() => attempts).toBe(1)
  await button(other, "Back to chat").click()
  await spawn(fixture, "worker-a", "Atlas")
  await ask(fixture, "worker-a")
  await expect(button(other, "Allow once")).toBeEnabled()
  await expect(button(page, "Review")).toBeVisible()
  await expect.poll(() => attempts).toBe(2)
  fixture.offline(true)
  await expect(button(other, "Allow once")).toBeDisabled()
  fixture.offline(false)
  await expect(button(other, "Allow once")).toBeEnabled()
  await other.reload()
  await expect(button(other, "Allow once")).toBeEnabled()
  // Observe longer than the cue election and fallback vote windows.
  await other.waitForTimeout(800)
  expect(attempts).toBe(2)
  await button(other, "Allow once").click()
  await expect(button(page, "Review")).toHaveCount(0)
  await expect.poll(() => replies(fixture)).toEqual([{ threadId: "worker-a", decision: "accept" }])
  await context.close()
})

test("keeps a delegated warning explanation after dismissal and reload", async ({ browser, fixture }) => {
  const page = await device(browser, fixture, 320)
  await start(page, "Gateway", "Warnings")
  await spawn(fixture, "worker-a", "Atlas")
  await fixture.app.runtime.current!.call("fixture/approval", {
    threadId: "worker-a", scope: { ...pwdScope, availableDecisions: undefined },
  })
  await expect(button(page, "Dismiss warning")).toBeVisible()
  await button(page, "Dismiss warning").tap()
  await expect(button(page, "Dismiss warning")).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole("article").getByText(/Codex didn’t specify which decisions are available/)).toBeVisible()
  await expect(button(page, "Allow once")).toHaveCount(0)
  expect(await replies(fixture)).toEqual([{ threadId: "worker-a", error: -32601 }])
  await page.close()
})

test("discards a delayed search response after an external rename", async ({ browser, fixture }) => {
  const page = await device(browser, fixture, 389)
  const child = fixture.app.runtime.current!
  await select(page, /^Search chats$/)
  const held = Promise.withResolvers<Request>()
  const release = Promise.withResolvers<void>()
  const delivered = Promise.withResolvers<void>()
  await page.route("**/threads/search", async route => {
    const response = await route.fetch()
    expect(await response.json()).toMatchObject({ items: [{ threadId: "backup" }] })
    held.resolve(route.request())
    await release.promise
    await route.fulfill({ response })
    delivered.resolve()
  }, { times: 1 })
  await page.getByRole("searchbox").fill("Backup")
  const original = await held.promise
  await child.call("thread/name/set", { threadId: "backup", name: "Remote changes" })
  await expect(page.getByText("No matching chats")).toBeVisible()
  release.resolve()
  await delivered.promise
  await settleRequest(page, original)
  await expect(page.getByRole("searchbox")).toHaveValue("Backup")
  await expect(page.getByText("No matching chats")).toBeVisible()
  await expect(page.getByRole("dialog").getByRole("button", { name: /^Backup/ })).toHaveCount(0)
  await page.getByRole("searchbox").fill("Remote")
  await expect(page.getByRole("dialog").getByText("Remote changes")).toBeVisible()
  await page.close()
})

test("keeps activity and long conversation labels readable in both themes", async ({ browser, fixture }) => {
  const page = await device(browser, fixture, 1190)
  await start(page, "Gateway", "Review " + "LongConversationTitle".repeat(10))
  await spawn(fixture, "worker-a", "Atlas")
  await ask(fixture, "worker-a")
  await page.getByText("1 agent still active").click()
  for (const theme of ["light", "dark"]) {
    await button(page, "Settings").click()
    await page.getByLabel("Appearance").selectOption(theme)
    await button(page, "Back to chat").click()
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme)
    for (const width of [320, 389, 1190]) {
      await page.setViewportSize({ width, height: 814 })
      await fits(page)
      await expect(page.getByText("Waiting", { exact: true })).toBeVisible()
      await expect(button(page, "Review Agent 1")).toBeInViewport()
      await expect(button(page, "Stop Agent 1")).toBeInViewport()
      await expect(page.getByText("1 request awaiting input", { exact: false }).last()).toBeVisible()
    }
  }
  await page.close()
})

test("opts into on-demand predictions and taps to edit without sending", async ({ browser, fixture }) => {
  const page = await device(browser, fixture, 1190)
  const samples = syntheticTitles(fixture)
  await page.reload()
  await button(page, "Settings").click()
  await button(page, "Conversations").click()
  await expect(page.getByText(/experimental features/i)).toBeVisible()
  await expect(page.getByLabel("Prompt predictions")).not.toBeChecked()
  await page.getByLabel("Prediction model").selectOption("astra")
  await expect(page.getByLabel("Prediction model")).toHaveValue("astra")
  // Controlled inputs reflect the committed preference after the live event.
  await page.getByLabel("Prompt predictions").click()
  await expect(page.getByLabel("Prompt predictions")).toBeChecked()
  await button(page, "Back to chat").click()
  await page.close()
  const phone = await device(browser, fixture, 389)
  await select(phone, /^Backup dry run/)
  await expect(button(phone, "Suggest prompt")).toBeVisible()
  expect(samples).toHaveLength(0)
  await button(phone, "Suggest prompt").tap()
  await expect.poll(() => samples.length).toBe(1)
  samples[0].resolve("Can you test the backup?")
  await button(phone, "Accept suggested prompt").tap()
  await expect(phone.getByLabel("Message Codex")).toHaveValue("Can you test the backup?")
  expect(await fixture.app.runtime.current!.call("fixture/status", {})).toMatchObject({ starts: 0 })
  await fits(phone)
  await phone.close()
})
