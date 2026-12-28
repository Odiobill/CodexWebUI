import { createHash } from "node:crypto"
import { constants as fs } from "node:fs"
import { lstat, open, realpath, type FileHandle } from "node:fs/promises"
import { markerSchema, previewLimit, threadComponent, type PreviewMarker } from "../shared/preview.js"
import type { Registration } from "./projects.js"

export class PreviewError extends Error {
  constructor(readonly code: "changed" | "oversized" | "invalid" | "unavailable" = "unavailable") {
    super("Preview " + code)
  }
}

export async function readPreview(root: Registration, threadId: string, marker: PreviewMarker): Promise<string> {
  const handles: { path: string; handle: FileHandle }[] = []
  async function pin(name: string, directory = true) {
    const parent = handles.at(-1)
    const path = parent ? "/proc/self/fd/" + parent.handle.fd + "/" + name : name
    const handle = await open(path, fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK | (directory ? fs.O_DIRECTORY : 0))
    handles.push({ path, handle })
    return handle
  }
  try {
    if (process.platform !== "linux" || !threadComponent.safeParse(threadId).success ||
      !markerSchema.safeParse(marker).success || await realpath(root.source) !== root.path) throw new PreviewError()
    const base = await pin(root.path)
    const info = await base.stat({ bigint: true })
    if (String(info.dev) !== root.device || String(info.ino) !== root.inode) throw new PreviewError()
    for (const name of [".local", "visualizations", threadId]) await pin(name)
    const file = await pin(marker.file, false)
    const before = await file.stat({ bigint: true })
    if (!before.isFile() || before.nlink !== 1n) throw new PreviewError()
    if (before.size > previewLimit) throw new PreviewError("oversized")
    const buffer = Buffer.alloc(Math.min(previewLimit, Number(before.size)) + 1)
    let size = 0
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size, size)
      if (!bytesRead) break
      size += bytesRead
    }
    if (size > previewLimit) throw new PreviewError("oversized")
    const bytes = buffer.subarray(0, size)
    if (size !== Number(before.size) || createHash("sha256").update(bytes).digest("hex") !== marker.sha256) {
      throw new PreviewError("changed")
    }
    // A rename must not authorize bytes from a detached subtree. Never reopen the file to serve it.
    for (const { path, handle } of handles.toReversed()) {
      const entry = await lstat(path, { bigint: true })
      const pinned = await handle.stat({ bigint: true })
      if (entry.dev !== pinned.dev || entry.ino !== pinned.ino) throw new PreviewError()
      if (handle === file && (pinned.nlink !== 1n || pinned.ctimeNs !== before.ctimeNs)) throw new PreviewError("changed")
    }
    if (await realpath(root.source) !== root.path) throw new PreviewError()
    try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) }
    catch { throw new PreviewError("invalid") }
  } catch (error) {
    throw error instanceof PreviewError ? error : new PreviewError()
  } finally {
    await Promise.allSettled(handles.map(({ handle }) => handle.close()))
  }
}
