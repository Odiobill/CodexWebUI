import { expect, type Page } from "@playwright/test"
import { pwdScope, sessionScope } from "../fixtures/approval"
import { device, select, start, test } from "./fixture"

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
const reviewer = (page: Page) => page.getByRole("checkbox", { name: "Approve for me" })
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}

test("Settings preserves work and a phone answers pwd once after every browser closes", async ({ browser, fixture }) => {
  const desktop = await device(browser, fixture, 1190)
  await start(desktop, "Gateway", "Handoff")
  const child = fixture.app.runtime.current!
  const threadId = "chat-1"
  const phone = await device(browser, fixture, 389)
  await select(phone, /^Handoff/)
  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await phone.route("**/api/reviewer", async route => {
    held.resolve()
    await release.promise
    await route.continue()
  }, { times: 1 })
  const response = phone.waitForResponse("**/api/reviewer")
  await reviewer(phone).click()
  await held.promise
  const saved = desktop.waitForResponse("**/api/reviewer", { timeout: 5000 })
  await reviewer(desktop).click()
  expect((await saved).status()).toBe(200)
  await expect(reviewer(desktop)).toBeChecked()
  await expect(desktop.getByText(/Current turn unchanged/)).toHaveCount(0)
  release.resolve()
  expect((await response).status()).toBe(409)
  await expect(phone.getByText(/Could not confirm the change/)).toBeVisible()
  await expect(reviewer(phone)).toBeChecked()
  await desktop.getByLabel("Message Codex").fill("Unsent follow-up")
  await desktop.getByLabel("Choose images").setInputFiles({
    name: "draft.png", mimeType: "image/png", buffer: await desktop.screenshot()
  })
  await button(desktop, "Settings").click()
  await desktop.getByLabel("Appearance").selectOption("dark")
  await expect(phone.locator("html")).toHaveAttribute("data-theme", "system")
  await button(desktop, "Back to chat").click()
  await expect(button(desktop, "Settings")).toBeFocused()
  await expect(desktop.getByLabel("Message Codex")).toHaveValue("Unsent follow-up")
  await expect(button(desktop, "Remove draft.png")).toBeVisible()
  await button(desktop, "Settings").click()
  expect(await child.call("fixture/approval", { threadId, simulate: true, scope: pwdScope })).toBe(true)
  await expect(desktop.getByText("Codex needs input")).toBeVisible()
  await button(desktop, "Review").click()
  await expect(button(desktop, "Allow once")).toBeVisible()
  await phone.close()
  await desktop.close()
  expect(await child.call("fixture/status", {})).toMatchObject({ receivedDecisions: [] })
  const next = await device(browser, fixture, 320)
  await select(next, /^Handoff/)
  await expect(reviewer(next)).toBeChecked()
  await fits(next)
  await button(next, "Allow once").tap()
  await expect(button(next, "Allow once")).toHaveCount(0)
  await next.reload()
  await expect(next.getByRole("article").locator("summary").filter({ hasText: "pwd" })).toHaveCount(1)
  expect(await child.call("fixture/status", {})).toMatchObject({ starts: 1, receivedDecisions: [{ decision: "accept" }] })
  expect(await child.call("fixture/activity", {})).toMatchObject({ completedCommands: ["pwd"] })
  await next.close()
})

test("reviewer help keeps the checkbox under the pointer", async ({ browser, fixture }) => {
  const page = await device(browser, fixture, 1190)
  await start(page, "Gateway", "Pointer")
  const box = (await reviewer(page).boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  expect(await reviewer(page).evaluate((el, point) =>
    document.elementFromPoint(point.x, point.y) === el, { x, y })).toBe(true)
  await page.close()
})

test("off-page search follows native changes and concurrent title edits survive", async ({ browser, fixture }) => {
  const desktop = await device(browser, fixture, 1190)
  const child = fixture.app.runtime.current!
  await child.call("fixture/pages", {})
  const extra = { threadId: "extra-0" }
  expect(await child.call("thread/read", extra)).toMatchObject({ thread: { name: "Other 0" } })
  await child.call("thread/name/set", { ...extra, name: "Updated" })
  expect(await child.call("thread/resume", extra)).toMatchObject({ thread: { name: "Updated" } })
  await desktop.reload()
  const phone = await device(browser, fixture, 389)
  for (const page of [desktop, phone]) {
    await select(page, /^Search chats$/)
    await page.getByRole("searchbox").fill("Backup")
    await page.getByRole("dialog").getByRole("button", { name: /^Backup/ }).click()
    await button(page, "Rename conversation").click()
    await page.getByLabel("Title", { exact: true }).fill(page === desktop ? "River" : "Ocean")
  }
  await desktop.getByLabel("Title", { exact: true }).press("Enter")
  await expect(phone.getByLabel("Your title")).toHaveValue("Ocean")
  await expect(phone.getByRole("dialog")).toContainText("River")
  await phone.getByLabel("Your title").press("Enter")
  await expect(button(phone, "Save over newer name")).toBeVisible()
  await select(desktop, /^Search chats$/)
  await desktop.getByRole("searchbox").fill("River")
  await expect(desktop.getByRole("dialog").getByText("River")).toBeVisible()
  await button(phone, "Save over newer name").click()
  await expect(desktop.getByText("No matching chats")).toBeVisible()
  await desktop.keyboard.press("Escape")
  for (const page of [desktop, phone]) {
    await expect(page.getByRole("heading", { name: "Ocean" })).toBeVisible()
    await page.reload()
    await expect(page.getByRole("heading", { name: "Ocean" })).toBeVisible()
    await page.close()
  }
})

test("sparse usage reaches Settings and reset shares a single native read", async ({ browser, fixture }) => {
  const desktop = await device(browser, fixture, 1190)
  const phone = await device(browser, fixture, 389)
  const child = fixture.app.runtime.current!
  await select(phone, /^Usage/)
  await button(phone, "View subscription details").click()
  const meter = (page: Page) => page.getByRole("progressbar", { name: "5 hours remaining" })
  for (const page of [desktop, phone]) await expect(meter(page)).toHaveAttribute("aria-valuenow", "30")
  await child.call("fixture/usage", { usedPercent: 95 })
  for (const page of [desktop, phone]) {
    await expect(meter(page)).toHaveAttribute("aria-valuenow", "5")
    await expect(page.getByText("Standard", { exact: true }).last()).toBeVisible()
    await fits(page)
  }
  await child.call("fixture/usage", { usedPercent: 95, resetsAt: Math.floor(Date.now() / 1000) - 60 })
  for (const page of [desktop, phone]) await expect(meter(page)).toHaveAttribute("aria-valuenow", "30")
  expect(await child.call("fixture/activity", {})).toMatchObject({ usageReads: 2 })
  await child.call("fixture/pluginsFail", {})
  await button(phone, "Back to Settings").click()
  await button(phone, "Installed plugins").click()
  await expect(phone.getByText("Couldn’t load installed plugins")).toBeVisible()
  await expect(button(phone, "Retry")).toBeVisible()
  await desktop.close()
  await phone.close()
})

test("wide streaming tables retain scroll and pending session decisions", async ({ browser, fixture }) => {
  const page = await device(browser, fixture, 320)
  await start(page, "Gateway", "Stream")
  const child = fixture.app.runtime.current!
  const threadId = "chat-1"
  const stream = (delta: string) => child.call("fixture/stream", { threadId, delta })
  await stream("| Title | Value | B | C | D | E |\n| --- | :")
  await stream("---: | --- | --- | --- | --- |\n" + "| ok | value |\n".repeat(20) + "| **long** | " + "X".repeat(300))
  const table = page.getByRole("region", { name: "Scrollable table" })
  await expect(table).toBeVisible()
  await child.call("fixture/approval", { threadId, scope: sessionScope })
  const prompt = page.getByRole("group", { name: "Command approval" })
  await expect(prompt.getByRole("button")).toHaveText(["Decline and continue", "Allow for this session", "Allow once"])
  await fits(page)
  await table.evaluate(el => { el.scrollLeft = 64 })
  expect(await table.evaluate(el => el.scrollLeft)).toBe(64)
  const article = page.getByRole("article")
  await article.evaluate(el => { el.scrollTop -= 25 })
  await expect(prompt).toBeInViewport()
  const y = (await prompt.boundingBox())!.y
  await stream(" |\n| next | row |")
  await expect(table.getByText("next")).toBeAttached()
  expect(await table.evaluate(el => el.scrollLeft)).toBe(64)
  expect(Math.abs((await prompt.boundingBox())!.y - y)).toBeLessThan(3)
  for (const width of [389, 1190]) {
    await page.setViewportSize({ width, height: 814 })
    await fits(page)
  }
  await button(page, "Allow for this session").click()
  await expect(prompt).toHaveCount(0)
  expect(await child.call("fixture/status", {})).toMatchObject({ receivedDecisions: [{ decision: "acceptForSession" }] })
  await page.close()
})
