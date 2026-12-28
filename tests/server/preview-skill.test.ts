import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, statSync, symlinkSync, readdirSync, mkdirSync, writeFileSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { afterEach, beforeEach, expect, it } from "vitest"
import { parsePreviews, previewLimit } from "../../src/shared/preview.js"
import { readPreview } from "../../src/server/preview-file.js"
const script = resolve("skills/codex-web-ui-visualizations/scripts/save-preview.mjs")
let root: string, cwd: string, outside: string
const html = "<!doctype html><h1>Test 👋</h1>"
function save(input: string | Buffer = html, id = "t", title = "Design") {
  return spawnSync(process.execPath, [script, title], { cwd, env: { CODEX_THREAD_ID: id, PRIVATE: "secret-sentinel" },
    input, encoding: "utf8", timeout: 5000 })
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "visualization-"))
  cwd = join(root, "project")
  outside = join(root, "outside")
  mkdirSync(cwd)
  mkdirSync(outside)
 })
afterEach(() => rmSync(root, { force: true, recursive: true }))

it("creates separate private revisions consumable by the verified reader", async () => {
  const { dev, ino } = statSync(cwd, { bigint: true })
  const root = { id: "p", name: "Kit", source: cwd, path: cwd, device: String(dev), inode: String(ino) }
  const first = save()
  expect(first.status).toBe(0)
  expect(first.stdout).not.toContain(cwd)
  expect(first.stdout).not.toContain("secret-sentinel")
  const original = parsePreviews(first.stdout)[0].marker!
  const revision = parsePreviews(save("changed").stdout)[0].marker!
  expect(original.file).not.toBe(revision.file)
  expect(await readPreview(root, "t", original)).toBe(html)
  expect(await readPreview(root, "t", revision)).toBe("changed")
  expect(statSync(join(cwd, ".local/visualizations/t", original.file)).mode & 0o077).toBe(0)
})

it("fails closed on missing identity, invalid text, oversized input and symlinks", () => {
  for (const attempt of [save(html, ""), save(html, "../other"), save(Buffer.from([255])), save(html, "t", "x\ny"),
    save("x".repeat(previewLimit + 1))]) {
    expect(attempt.status).toBe(1)
    expect(attempt.stdout).toBe("")
    expect(attempt.stderr).not.toContain(cwd)
  }
  expect(readdirSync(cwd)).toEqual([])
  symlinkSync(outside, join(cwd, ".local"))
  const failed = save()
  expect(failed.status).toBe(1)
  expect(failed.stderr).not.toContain("secret-sentinel")
  expect(readdirSync(outside)).toEqual([])
  expect(readdirSync(cwd)).toEqual([".local"])
})

it("does not overwrite a colliding revision", () => {
  const directory = join(cwd, ".local/visualizations/t")
  mkdirSync(directory, { recursive: true })
  const file = join(directory, "preview-00000000-0000-4000-8000-000000000000.html")
  writeFileSync(file, "previous")
  const mock = join(cwd, "mock.mjs")
  writeFileSync(mock, 'import crypto from "node:crypto"; import {syncBuiltinESMExports} from "node:module"; crypto.randomUUID = () => "00000000-0000-4000-8000-000000000000"; syncBuiltinESMExports()')
  const result = spawnSync(process.execPath, ["--import", mock, script, "Collision"], { cwd, input: html, env: { CODEX_THREAD_ID: "t" } })
  expect(result.status).toBe(1)
  expect(readFileSync(file, "utf8")).toBe("previous")
})

it.each(["directory", "file"])("rejects a move immediately after opening the %s", stage => {
  const mock = join(root, "move.mjs")
  writeFileSync(mock, `
    import fs from "node:fs/promises"
    import { syncBuiltinESMExports } from "node:module"
    const open = fs.open
    fs.open = async (path, ...args) => {
      const result = await open(path, ...args)
      if (path.endsWith(process.env.SUFFIX)) await fs.rename(".local/visualizations/t", "../outside/moved")
      return result
    }
    syncBuiltinESMExports()
  `)
  const result = spawnSync(process.execPath, ["--import", mock, script, "Moved"], {
    cwd, input: html, encoding: "utf8", env: { CODEX_THREAD_ID: "t", SUFFIX: stage === "directory" ? "/t" : ".html" }
  })
  expect(result.status).toBe(1)
  expect(result.stdout).toBe("")
  const moved = join(outside, "moved")
  const files = readdirSync(moved)
  expect(files).toHaveLength(stage === "directory" ? 0 : 1)
  for (const file of files) expect(statSync(join(moved, file)).size).toBe(0)
})
