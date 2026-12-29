import { extname } from "node:path"
import { imageBytes } from "../shared/api.js"
import { classify } from "../shared/artifacts.js"
import { ImageError, validateImage } from "./images.js"
import { PreviewError, readPinned } from "./preview-file.js"
import type { Registration } from "./projects.js"

export class ArtifactFileError extends Error {
  constructor(readonly statusCode: 404 | 413 | 415 = 404) {
    super("Artifact unavailable")
  }
}

function validateText(bytes: Buffer) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  if (text.includes("\0") || /-----BEGIN [^\r\n]{0,80}PRIVATE KEY-----/i.test(text)) throw new ArtifactFileError(415)
}

// Sharp may decode only the default PNG frame. Inspect chunk types, never compressed pixel data.
function validateStaticPng(bytes: Buffer) {
  let offset = 8
  while (offset < bytes.length) {
    const type = bytes.toString("latin1", offset + 4, offset + 8)
    if (["acTL", "fcTL", "fdAT"].includes(type)) throw new ArtifactFileError(415)
    offset += 12 + bytes.readUInt32BE(offset)
    if (type === "IEND") {
      if (offset === bytes.length) return
      throw new ArtifactFileError(415)
    }
  }
  throw new ArtifactFileError(415)
}

// Accept single-disk ZIPs with a conventional central directory. Never decompress entries.
function validZip(data: Buffer) {
  const u16 = (at: number) => data.readUInt16LE(at)
  const u32 = (at: number) => data.readUInt32LE(at)
  let end = data.length - 22
  const earliest = Math.max(0, end - 65535)
  while (end >= earliest && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== data.length)) end--
  if (end < earliest || u32(end + 4) !== 0 || u16(end + 8) !== u16(end + 10)) return false
  const start = u32(end + 16)
  if (start + u32(end + 12) !== end) return false
  const entries = u16(end + 10)
  let pos = start
  const ranges: { local: number; next: number }[] = []
  for (let i = 0; i < entries; i++) {
    if (pos + 46 > end || u32(pos) !== 0x02014b50 || u16(pos + 34) !== 0) return false
    const nameSize = u16(pos + 28)
    const local = u32(pos + 42)
    if (!nameSize || local + 30 > start || u32(local) !== 0x04034b50 ||
      u32(pos + 8) !== u32(local + 6) || u16(local + 26) !== nameSize) return false
    const payload = local + 30 + nameSize + u16(local + 28)
    if (payload + u32(pos + 20) > start ||
      !data.subarray(pos + 46, pos + 46 + nameSize).equals(data.subarray(local + 30, local + 30 + nameSize))) return false
    // The CRC and sizes live in the header or a descriptor immediately following the payload.
    let next = payload + u32(pos + 20)
    let fields = local + 14
    if (u16(pos + 8) & 8) {
      fields = next + (u32(next) === 0x08074b50 ? 4 : 0)
      next = fields + 12
    }
    if (next > start || !data.subarray(pos + 16, pos + 28).equals(data.subarray(fields, fields + 12))) return false
    ranges.push({ local, next })
    pos += 46 + nameSize + u16(pos + 30) + u16(pos + 32)
  }
  let cursor = 0
  for (const { local, next } of ranges.sort((a, b) => a.local - b.local)) {
    if (local !== cursor) return false
    cursor = next
  }
  return cursor === start && pos === end
}

function downloadMime(ext: string, bytes: Buffer) {
  if (ext === ".pdf") {
    if (!/^%PDF-\d\.\d[\r\n]/.test(bytes.toString("latin1", 0, 10)) ||
      !/[\r\n]%%EOF\s*$/.test(bytes.subarray(-1024).toString("latin1"))) throw new ArtifactFileError(415)
    return "application/pdf"
  }
  if (ext === ".zip") {
    if (!validZip(bytes)) throw new ArtifactFileError(415)
    return "application/zip"
  }
  validateText(bytes)
  return ext === ".csv" ? "text/csv" : "text/html"
}

export async function readArtifact(root: Registration, target: string): Promise<{ name: string; mime: string; bytes: Buffer }> {
  const prefix = root.path === "/" ? "/" : root.path + "/"
  if (target.startsWith("/") && !target.startsWith(prefix)) throw new ArtifactFileError()
  const relative = target.startsWith("/") ? target.slice(prefix.length) : target
  const kind = classify(relative)
  if (!kind || relative.startsWith("/")) throw new ArtifactFileError()
  const parts = relative.split("/")
  const basename = parts.at(-1)!
  const name = basename.replace(/[<>:"|*\u2028\u2029]/g, "_")
  const ext = extname(basename).toLowerCase()
  const limit = kind === "image" ? imageBytes : (kind === "download" ? 25 : 2) * 1024 * 1024
  const bytes = await readPinned(root, parts, limit).catch(error => {
    throw new ArtifactFileError(error instanceof PreviewError && error.code === "oversized" ? 413 : 404)
  })
  try {
    let mime: string
    if (kind === "image") {
      const format = await validateImage(bytes)
      if (ext !== "." + format && !(ext === ".jpg" && format === "jpeg")) throw new ArtifactFileError(415)
      if (format === "png") validateStaticPng(bytes)
      mime = "image/" + format
    } else if (kind === "download") mime = downloadMime(ext, bytes)
    else {
      validateText(bytes)
      mime = kind === "markdown" ? "text/markdown" : "text/plain"
    }
    return { name, mime, bytes }
  } catch (error) {
    if (error instanceof ArtifactFileError) throw error
    throw new ArtifactFileError(error instanceof ImageError ? error.statusCode : 415)
  }
}
