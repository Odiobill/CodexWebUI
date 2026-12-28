import { unified } from "unified"
import remarkParse from "remark-parse"
import remarkGfm from "remark-gfm"
import { z } from "zod"

export const previewLimit = 5 * 1024 * 1024
export const threadComponent = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)
export const markerSchema = z.strictObject({
  v: z.literal(1),
  file: z.string().max(128).regex(/^[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?\.html$/),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  title: z.string().refine(value => !!value.trim() && Array.from(value).length <= 120 &&
    !/[\p{Cc}\p{Cs}\p{Cf}]/u.test(value)),
})
export type PreviewMarker = z.infer<typeof markerSchema>
export type PreviewBlock = { start: number; end: number; occurrence: number; marker: PreviewMarker | null }
const parser = unified().use(remarkParse).use(remarkGfm)
const prefix = "[[codex-web-ui-preview:"
// Constrain the wire grammar before JSON.parse can erase duplicate keys.
const ordered = /^\{\s*"v"\s*:\s*1\s*,\s*"file"\s*:\s*"[A-Za-z0-9_-]+\.html"\s*,\s*"sha256"\s*:\s*"[a-f0-9]{64}"\s*,\s*"title"\s*:\s*"(?:[^"\\]|\\.)*"\s*\}$/
const legacy = /^\uE200visualize\uE202(\{.*\})\uE201$/u
export function parsePreviews(text: string): PreviewBlock[] {
  const blocks: PreviewBlock[] = []
  if (!text.includes(prefix) && !text.includes("\uE200visualize")) return blocks
  for (const node of parser.parse(text).children) {
    if (node.type !== "paragraph") continue
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start == null || end == null || end - start > 1024) continue
    const line = text.slice(start, end)
    if (new TextEncoder().encode(line).length > 1024 || /[\r\n]/.test(line)) continue
    const range = { start, end, occurrence: blocks.length }
    try {
      if (line.startsWith(prefix) && line.endsWith("]]")) {
        const json = line.slice(prefix.length, -2)
        if (!ordered.test(json)) continue
        const marker = markerSchema.safeParse(JSON.parse(json)).data
        if (marker) blocks.push({ ...range, marker })
      } else {
        const old = legacy.exec(line)
        if (old && typeof JSON.parse(old[1]).path === "string") blocks.push({ ...range, marker: null })
      }
    } catch { /* Malformed references are plain Markdown. */ }
  }
  return blocks
}

const id = z.string().min(1).max(256)
export const previewRequest = z.strictObject({
  projectId: id, threadId: threadComponent, turnId: id, itemId: id, occurrence: z.int().nonnegative(),
})
export type PreviewRequest = z.infer<typeof previewRequest>
