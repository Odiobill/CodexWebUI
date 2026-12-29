import type { Nodes } from "mdast"
import remarkGfm from "remark-gfm"
import remarkParse from "remark-parse"
import { unified } from "unified"
import { z } from "zod"
import { markerSchema, previewRequest } from "./preview.js"

export const artifactRequest = previewRequest.extend({
  kind: z.enum(["file", "preview"]),
  expectedDigest: z.string().regex(/^[0-9a-f]{64}$/),
})
export type ArtifactRequest = z.infer<typeof artifactRequest>
export const artifactId = z.string().regex(/^[A-Za-z0-9_-]{32}$/)
export const artifactResolution = z.strictObject({ id: artifactId })
export const artifactOpen = z.strictObject({ html: z.string() })
const name = z.string().min(1)
export const artifactView = z.discriminatedUnion("kind", [
  z.strictObject({ name, kind: z.enum(["markdown", "text"]), text: z.string() }),
  z.strictObject({ name, kind: z.literal("image"), dataUrl: z.string().regex(/^data:image\/(png|jpeg|webp);base64,/) }),
  z.strictObject({ name, kind: z.enum(["download", "preview"]) }),
])
export type ArtifactView = z.infer<typeof artifactView>

export type FileLink = { start: number; end: number; occurrence: number; target: string }
const parser = unified().use(remarkParse).use(remarkGfm)
const directory = /^(?:node_modules|vendor|bower_components|venv)$/i
const sensitive = /(?:^|\.)(?:credentials|secrets|id_rsa|id_ed25519)(?:\.|$)/i
const keyExtension = /\.(?:pem|key|p12|pfx)(?:\.|$)/i

export function classify(target: string): "markdown" | "text" | "image" | "download" | null {
  if (/^[a-z][a-z\d+.-]*:|[\\?#%\p{Cc}\p{Cf}\p{Cs}]/iu.test(target)) return null
  const parts = target.replace(/^\//, "").split("/")
  if (parts.some(part => !part || part.startsWith(".") || directory.test(part) || sensitive.test(part) || keyExtension.test(part))) return null
  const ext = /\.([a-z]+)$/i.exec(parts.at(-1)!)?.[1].toLowerCase()
  switch (ext) {
    case "md": case "markdown": return "markdown"
    case "txt": return "text"
    case "png": case "jpg": case "jpeg": case "webp": return "image"
    case "pdf": case "html": case "htm": case "csv": case "zip": return "download"
    default: return null
  }
}

function canonicalPath(url: string): string | null {
  const path = url.split("#", 1)[0]
  if (/%2f|%5c/i.test(path)) return null
  try {
    const decoded = decodeURIComponent(path)
    const target = decoded.replace(/^(?:\.\/)+/, "")
    if (target.startsWith("/") && !decoded.startsWith("/")) return null
    return classify(target) ? target : null
  } catch {
    return null
  }
}

export function fileLinks(text: string): FileLink[] {
  const root = parser.parse(text)
  const definitions = new Map<string, string>()
  const links: Extract<Nodes, { type: "link" | "linkReference" }>[] = []
  function collect(node: Nodes) {
    if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url)
    if (node.type === "link" || node.type === "linkReference") links.push(node)
    else if ("children" in node) node.children.forEach(collect)
  }
  collect(root)
  const result: FileLink[] = []
  for (const link of links) {
    const url = link.type === "link" ? link.url : definitions.get(link.identifier)
    const target = url && canonicalPath(url)
    const start = link.position?.start.offset
    const end = link.position?.end.offset
    if (target && start != null && end != null) result.push({ start, end, occurrence: result.length, target })
  }
  return result
}

export async function targetDigest(kind: ArtifactRequest["kind"], target: string): Promise<string> {
  const canonical = kind === "preview" ? JSON.stringify(markerSchema.parse(JSON.parse(target))) : target
  const bytes = new TextEncoder().encode(JSON.stringify([kind, canonical]))
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("")
}
