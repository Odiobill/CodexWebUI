import { fileLinks, type FileLink } from "../shared/artifacts"
import { ArtifactLink } from "./ArtifactLink"
import { parsePreviews, type PreviewBlock, type PreviewRequest } from "../shared/preview"
import { PreviewCard, PreviewScope } from "./Preview"
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react"
import Markdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"
import { Check, Copy, Terminal } from "lucide-react"

const source = createContext("")
const plugins = [remarkGfm]
export function tableSource(text: string, start: number, end: number) {
  return text.slice(start, end)
}

const MarkdownTable: NonNullable<Components["table"]> = ({ node, children }) => {
  const text = useContext(source)
  const region = useRef<HTMLDivElement>(null)
  const [more, setMore] = useState(false)
  const start = node?.position?.start.offset
  const end = node?.position?.end.offset
  useLayoutEffect(() => {
    const el = region.current!
    const update = () => setMore(el.scrollWidth > el.scrollLeft + el.clientWidth + 1)
    update()
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null
    observer?.observe(el)
    if (el.firstElementChild) observer?.observe(el.firstElementChild)
    el.addEventListener("scroll", update, { passive: true })
    return () => { observer?.disconnect(); el.removeEventListener("scroll", update) }
  }, [text])
  return <div className="md-table">
    <div className="row">
      <small className="fill">{more && "Scroll for more →"}</small>
      {start != null && end != null && <CopyButton label="Copy table" text={tableSource(text, start, end)} />}
    </div>
    <div ref={region} className="table-scroll" role="region" aria-label="Scrollable table" tabIndex={0}>
      <table>{children}</table>
    </div>
  </div>
}

export function CopyButton({ label, text }: { label: string; text: string }) {
  const [status, setStatus] = useState("")
  useEffect(() => {
    if (!status) return
    const timer = window.setTimeout(() => setStatus(""), 2000)
    return () => window.clearTimeout(timer)
  }, [status])
  async function copy() {
    try { await navigator.clipboard.writeText(text); setStatus("Copied") }
    catch { setStatus("Copy failed") }
  }
  return <button type="button" className="copy" aria-label={label} title={label} onClick={copy}>
    {status === "Copied" ? <Check size={15} /> : <Copy size={15} />}
    <span aria-live="polite">{status || label}</span>
  </button>
}

type Message = Omit<PreviewRequest, "occurrence"> & { final: boolean }
const references = createContext<{ blocks: PreviewBlock[]; links: Map<number, FileLink>; message?: Message }>(
  { blocks: [], links: new Map() })
const components: Components = {
  p: ({ node, children }) => {
    const { blocks, message } = useContext(references)
    const controller = useContext(PreviewScope)
    const text = useContext(source)
    const block = blocks.find(b => b.start === node?.position?.start.offset && b.end === node.position?.end.offset)
    if (!block) return <p>{children}</p>
    if (!block.marker) return <p>Preview unavailable in this client</p>
    if (!controller || !message?.final) return <p>Preview available after the turn finishes.</p>
    const { final, ...target } = message
    return <PreviewCard text={text} input={{ ...target, occurrence: block.occurrence }} marker={block.marker} controller={controller} />
  },
  table: MarkdownTable,
  img: () => null,
  a: ({ node, href, children }) => {
    const { message, links } = useContext(references)
    if (href) return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    const start = node?.position?.start.offset
    const link = start != null && links.get(start)
    if (!message?.final || !link || link.end !== node?.position?.end.offset) return <>{children}</>
    const { final, ...input } = message
    return <ArtifactLink input={{ ...input, kind: "file", occurrence: link.occurrence }} target={link.target}>
      {children}
    </ArtifactLink>
  },
  pre: ({ node, children }) => {
    const code = node?.children[0]
    const value = code?.type === "element" && code.children[0]
    const language = code?.type === "element" && String(code.properties.className ?? "").replace(/^language-/, "")
    return <div className="term">
      <div className="row"><Terminal size={15} /><span className="fill cut">{language || "Code"}</span>
        <CopyButton text={value && value.type === "text" ? value.value : ""} label="Copy code" /></div>
      <pre>{children}</pre>
    </div>
  },
}

function safeUrl(url: string, attribute: string) {
  if (attribute !== "href" || !/^https?:\/\/[^/?#\\]/i.test(url) ||
    /[\\\s\u0000-\u001f\u007f]|%(?![\da-f]{2})/i.test(url)) return ""
  try {
    const parsed = new URL(url)
    return parsed.hostname && !parsed.username && !parsed.password ? url : ""
  } catch { return "" }
}

export function AssistantMarkdown({ text, message }: { text: string; message?: Message }) {
  const links = new Map<number, FileLink>()
  if (message?.final) for (const link of fileLinks(text)) links.set(link.start, link)
  return <references.Provider value={{ blocks: parsePreviews(text), links, message }}><source.Provider value={text}>
    <Markdown skipHtml components={components} remarkPlugins={plugins} urlTransform={safeUrl}>{text}</Markdown>
  </source.Provider></references.Provider>
}
