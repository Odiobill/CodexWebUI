import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, type BrowserContext, type Page } from "@playwright/test"
import { select, signIn, test, type Fixture } from "./fixture"

function observe(context: BrowserContext, logs: string[]) {
  context.on("console", event => logs.push(event.text()))
  context.on("weberror", event => logs.push(event.error().message))
  context.on("request", request => logs.push(request.url()))
}

async function history(page: Page, fixture: Fixture, active = false) {
  const leakedReferrers: string[] = []
  fixture.app.server.on("request", request => {
    const referrer = request.headers.referer
    if (referrer?.includes("/artifacts/") || (request.method === "POST" && referrer && referrer !== fixture.origin + "/")) {
      leakedReferrers.push(referrer)
    }
  })
  const root = join(fixture.root, "gateway")
  const dir = join(root, ".local", "visualizations", "backup")
  mkdirSync(dir, { recursive: true })
  const html = '<script>document.write("PrivateMockup")</script>'
  const file = "private-revision.html"
  writeFileSync(join(dir, file), html)
  const marker = { v: 1, file, sha256: createHash("sha256").update(html).digest("hex"), title: "Mockup" }
  writeFileSync(join(fixture.root, "fake-codex.mjs.artifacts"),
    "[Read design](private-design.md#scope) and [Read plan](private-plan.md)\n\n[[codex-web-ui-preview:" + JSON.stringify(marker) + "]]")
  const design = join(root, "private-design.md")
  const plan = join(root, "private-plan.md")
  writeFileSync(design, "# Design\n\n[PrivateNotes](private-plan.md)\n\n- [x] Reviewed")
  writeFileSync(plan, "# Plan\n\nPrivateSteps")
  await signIn(page, fixture)
  await select(page, /^Backup dry run/)
  if (active) {
    await page.getByLabel("Message Codex").fill("Active task")
    await page.getByRole("button", { name: "Send message" }).click()
    await expect(page.getByRole("button", { name: "Steer" })).toBeVisible()
    await page.reload()
    await expect(page.getByRole("article").getByText("Active task")).toBeVisible()
  }
  const older = page.getByRole("button", { name: "Load older turns" })
  await expect(older).toBeVisible()
  await older.click()
  await expect(page.getByRole("button", { name: "Read design" })).toBeVisible()
  return { design, plan, leakedReferrers, preview: join(dir, file) }
}

async function open(page: Page, name: string) {
  const popup = page.waitForEvent("popup")
  await page.getByRole("button", { name, exact: true }).press("Enter")
  const reader = await popup
  await expect(reader).toHaveURL(/\/artifacts\/[\w-]{32}$/)
  expect(await reader.evaluate(() => window.opener === null)).toBe(true)
  return reader
}

test("reopen on phone without disturbing a draft or active work", async ({ page: desktop, browser, fixture, isMobile }) => {
  const logs: string[] = []
  observe(desktop.context(), logs)
  const { design, plan, leakedReferrers } = await history(desktop, fixture, true)
  const editor = desktop.getByLabel("Message Codex")
  await editor.fill("Unsent draft")

  const reader = await open(desktop, "Read design")
  await expect(reader.getByRole("heading", { name: "Design", exact: true })).toBeVisible()
  await expect(reader.getByText("PrivateNotes")).toBeVisible()
  await expect(reader.locator("article a, article button")).toHaveCount(0)
  expect(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await expect(reader.getByRole("checkbox")).toBeChecked()
  expect.soft(await reader.locator(".task-list-item").evaluate(item => getComputedStyle(item).listStyleType)).toBe("none")
  expect(await reader.locator("article").evaluate(article => article.clientWidth >= innerWidth - 20)).toBe(true)
  await reader.getByRole("button", { name: "Source" }).click()
  await expect(reader.locator("pre")).toHaveText(readFileSync(design, "utf8"))
  const pending = reader.waitForEvent("download")
  await reader.getByRole("link", { name: "Download" }).click()
  const download = await pending
  expect(download.suggestedFilename()).toBe("private-design.md")
  expect(readFileSync(await download.path(), "utf8")).toBe(readFileSync(design, "utf8"))
  writeFileSync(design, "# Design\n\nPrivateChanges")
  await reader.reload()
  await expect(reader.getByText("PrivateChanges")).toBeVisible()

  // Capture what Copy link writes without requiring host clipboard access.
  await reader.evaluate(() => Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async (text: string) => { document.body.dataset.copied = text } },
  }))
  await reader.getByRole("button", { name: "Copy link" }).click()
  const copied = await reader.locator("body").getAttribute("data-copied")
  expect(copied).toBe(reader.url())
  const phone = await browser.newPage({ viewport: { width: 389, height: 814 }, hasTouch: true })
  observe(phone.context(), logs)
  await phone.goto(copied!)
  await expect(phone.getByText("PrivateChanges")).toHaveCount(0)
  const password = phone.getByLabel("Owner password")
  await password.fill(fixture.password)
  await password.press("Enter")
  await expect(phone.getByRole("heading", { name: "Design", exact: true })).toBeVisible()
  await expect(phone.getByText("PrivateChanges")).toBeVisible()
  await expect(phone).toHaveURL(copied!)
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  const second = await open(desktop, "Read plan")
  await expect(second.getByText("PrivateSteps")).toBeVisible()
  await second.close()
  await desktop.evaluate(() => { window.open = () => null })
  await desktop.getByRole("button", { name: "Read plan" }).click()
  await expect(desktop.getByRole("link", { name: "Open artifact" })).toHaveAttribute("href", new URL(second.url()).pathname)
  unlinkSync(plan)
  const fallback = desktop.context().waitForEvent("page")
  await desktop.getByRole("link", { name: "Open artifact" }).click()
  const missing = await fallback
  await expect(missing.getByRole("alert")).toHaveText("Artifact unavailable")
  await expect(editor).toHaveValue("Unsent draft")
  await expect(desktop.getByRole("button", { name: "Steer" })).toBeVisible()
  expect(await fixture.app.runtime.current!.call("fixture/status", {})).toMatchObject({ starts: 1, active: ["Active task"] })

  if (isMobile) await desktop.getByRole("button", { name: "Projects and chats" }).click()
  await desktop.getByRole("button", { name: "Sign out" }).click()
  await expect(desktop.getByLabel("Owner password")).toBeVisible()
  await reader.reload()
  await expect(reader.getByLabel("Owner password")).toBeVisible()
  await expect(reader.getByText("PrivateChanges")).toHaveCount(0)
  await phone.waitForFunction(() => !!navigator.serviceWorker.controller)
  fixture.offline(true)
  await phone.reload()
  await expect(phone.getByText("Connection required")).toBeVisible()
  expect(await phone.evaluate(async () => {
    const keys = await Promise.all((await caches.keys()).map(async key => (await caches.open(key)).keys()))
    return keys.flat().map(key => key.url).filter(url => url.includes("/artifacts/"))
  })).toEqual([])
  await phone.close()
  expect(leakedReferrers).toEqual([])
  expect(logs.join("\n")).not.toMatch(/private-|PrivateChanges|PrivateSteps|PrivateNotes|Unsent draft|Active task/i)
})

test("require consent on every visit and refuse a replaced mockup", async ({ page, fixture }) => {
  const logs: string[] = []
  observe(page.context(), logs)
  const { preview, leakedReferrers } = await history(page, fixture)
  const newTab = page.getByRole("button", { name: "Open in new tab" })
  expect(await newTab.evaluate(button => button.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
  await expect(newTab).toHaveCSS("text-decoration-line", "none")
  const reader = await open(page, "Open in new tab")
  const consent = reader.getByRole("button", { name: "Open preview" })
  await expect(consent).toBeVisible()
  await expect(reader.locator("iframe")).toHaveCount(0)
  await consent.click()
  await expect(reader.frameLocator("iframe").getByText("PrivateMockup")).toBeVisible()
  await reader.reload()
  await expect(consent).toBeVisible()
  await expect(reader.locator("iframe")).toHaveCount(0)
  writeFileSync(preview, "<script>document.write('replacement')</script>")
  await consent.click()
  await expect(reader.getByRole("alert")).toHaveText("Artifact unavailable")
  await expect(reader.locator("iframe")).toHaveCount(0)
  expect(leakedReferrers).toEqual([])
  expect(logs.join("\n")).not.toMatch(/private-|PrivateMockup|replacement/i)
})
