import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { constants, linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { open } from "node:fs/promises"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { parsePreviews, previewLimit } from "../../src/shared/preview.js"
import { readPreview } from "../../src/server/preview-file.js"
import type { Registration } from "../../src/server/projects.js"

vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>()
  return { ...fs, open: vi.fn(fs.open) }
})

const html = "<h1>Example 👋</h1>"
const digest = (data: string | Buffer) => createHash("sha256").update(data).digest("hex")
const marker = { v: 1 as const, file: "table-01.html", sha256: digest(html), title: 'Workspace "draft"' }
const wrap = (value: string) => "[[codex-web-ui-preview:" + value + "]]"
const reference = wrap(JSON.stringify(marker))
const legacy = '\uE200visualize\uE202{"path":"/example/preview.html","mode":"wide"}\uE201'
let path: string, dir: string, file: string, root: Registration
beforeEach(() => {
  path = mkdtempSync(join(tmpdir(), "preview-"))
  dir = join(path, ".local", "visualizations", "t")
  mkdirSync(dir, { recursive: true })
  file = join(dir, marker.file)
  const { dev, ino } = statSync(path, { bigint: true })
  root = { id: "p", name: "Kit", source: path, path, device: String(dev), inode: String(ino) }
})
afterEach(() => rmSync(path, { recursive: true, force: true }))

it("recognizes complete root paragraphs by original offsets and never resolves legacy paths", () => {
  const text = ["intro 👋", reference, legacy, reference].join("\r\n\r\n")
  const blocks = parsePreviews(text)
  expect(blocks.map(b => text.slice(b.start, b.end))).toEqual([reference, legacy, reference])
  expect(blocks.map(b => b.occurrence)).toEqual([0, 1, 2])
  expect(blocks[0].marker).toEqual(marker)
  expect(blocks[1].marker).toBeNull()
  expect(JSON.stringify(blocks)).not.toContain("/example")
  for (const example of [reference, legacy]) {
    for (const source of ["~~~\n" + example + "\n~~~", "> " + example, "    " + example, "text " + example,
      "- " + example, "<div>\n" + example + "\n</div>", "[" + example + "](https://example.test)",
      example.slice(0, -1), example + " trailing", "| a |\n| --- |\n| " + example + " |"]) {
      expect(parsePreviews(source)).toEqual([])
    }
  }
  expect(parsePreviews("\\uE200visualize\\uE202{}\\uE201")).toEqual([])
})

it("rejects extra, repeated, escaped and unsafe marker fields", () => {
  const json = JSON.stringify(marker)
  for (const raw of [json.replace('"v":1', '"v":1,"v":1'), json.replace('"v":1', '"\\u0076":1,"v":1'),
    ...[{ file: "../a.html" }, { file: "a%2fb.html" }, { file: "-a.html" }, { file: "a.HTML" },
      { v: 2 }, { title: "x\u0000" }, { title: "x".repeat(121) }, { title: " " }, { path: "a" },
      { sha256: "A".repeat(64) }].map(patch => JSON.stringify({ ...marker, ...patch }))]) {
    expect(parsePreviews(wrap(raw))).toEqual([])
  }
})

it("reads exact verified UTF-8 bytes with a hard size bound", async () => {
  expect(previewLimit).toBe(5242880)
  writeFileSync(file, html)
  expect(await readPreview(root, "t", marker)).toBe(html)
  await expect(readPreview(root, "t", { ...marker, sha256: "0".repeat(64) })).rejects.toMatchObject({ code: "changed" })
  const exact = "a".repeat(previewLimit)
  writeFileSync(file, exact)
  expect((await readPreview(root, "t", { ...marker, sha256: digest(exact) })).length).toBe(previewLimit)
  writeFileSync(file, exact + "x")
  await expect(readPreview(root, "t", marker)).rejects.toMatchObject({ code: "oversized" })
  const invalid = Buffer.from([255])
  writeFileSync(file, invalid)
  await expect(readPreview(root, "t", { ...marker, sha256: digest(invalid) })).rejects.toMatchObject({ code: "invalid" })
})

it("rejects special files, links, replaced directories, unsafe IDs and mismatched registrations", async () => {
  execFileSync("mkfifo", [file])
  await expect(readPreview(root, "t", marker)).rejects.toMatchObject({ code: "unavailable" })
  rmSync(file)
  writeFileSync(file, html)
  await expect(readPreview({ ...root, device: "0" }, "t", marker)).rejects.toThrow()
  for (const id of ["..", "/tmp", "t/../t", "t%2f", "t\\x"]) await expect(readPreview(root, id, marker)).rejects.toThrow()
  linkSync(file, join(dir, "second"))
  await expect(readPreview(root, "t", marker)).rejects.toThrow()
  rmSync(file)
  symlinkSync("second", file)
  await expect(readPreview(root, "t", marker)).rejects.toThrow()
  rmSync(file)
  writeFileSync(file, html)
  renameSync(dir, dir + "-old")
  symlinkSync(dir + "-old", dir)
  await expect(readPreview(root, "t", marker)).rejects.toThrow()
})

it("rejects a detached parent even when the replacement has the same bytes", async () => {
  writeFileSync(file, html)
  const handle = await open(file, "r")
  const prototype = Object.getPrototypeOf(handle)
  await handle.close()
  const read = prototype.read
  const spy = vi.spyOn(prototype, "read").mockImplementationOnce(function (this: unknown, ...args: unknown[]) {
    renameSync(dir, dir + "-old")
    mkdirSync(dir)
    writeFileSync(file, html)
    return read.apply(this, args)
  })
  try {
    await expect(readPreview(root, "t", marker)).rejects.toMatchObject({ code: "unavailable" })
    expect(spy).toHaveBeenCalled()
  } finally { spy.mockRestore() }
  await expect(readPreview(root, "t", { ...marker, file: "absent.html" })).rejects.toThrow()
})

it.each(["directory", "fifo"])("rejects a substitution just before opening the %s", async kind => {
  writeFileSync(file, html)
  const real = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")
  let swapped = false, nonblocking = false
  vi.mocked(open).mockImplementation(async (name, flags, mode) => {
    if (String(name).endsWith(kind === "directory" ? "/t" : "/table-01.html")) {
      swapped = true
      if (kind === "directory") {
        renameSync(dir, dir + "-old")
        symlinkSync(dir + "-old", dir)
      } else {
        rmSync(file)
        execFileSync("mkfifo", [file])
        nonblocking = !!(Number(flags) & constants.O_NONBLOCK)
        if (!nonblocking) throw new Error("Blocking FIFO open")
      }
    }
    return real.open(name, flags, mode)
  })
  try {
    await expect(readPreview(root, "t", marker)).rejects.toMatchObject({ code: "unavailable" })
    expect(swapped).toBe(true)
    if (kind === "fifo") expect(nonblocking).toBe(true)
  } finally { vi.mocked(open).mockReset() }
})
