import { useRef, useState } from "react"
import { ExternalLink } from "lucide-react"
import { artifactRequest, artifactResolution, targetDigest, type ArtifactRequest } from "../shared/artifacts"
import { ApiError, request } from "./client"

const loading = "/artifacts/loading"

function openPlaceholder() {
  try {
    const tab = window.open(loading, "_blank")
    if (!tab || tab === window || tab.closed) return
    tab.opener = null
    if (tab.opener !== null) return
    const initial = tab.document
    return (href?: string) => {
      try {
        if (tab.closed) return false
        const url = tab.location.href
        if (url !== location.origin + loading && !(url === "about:blank" && tab.document === initial)) return false
        if (href) tab.location.replace(href)
        else tab.close()
        return true
      } catch { return false } // The tab may have moved to another origin.
    }
  } catch { return }
}

type Props = { input: Omit<ArtifactRequest, "expectedDigest">; target: string; children: React.ReactNode }

export function ArtifactLink(props: Props): React.JSX.Element {
  // A replaced occurrence must never inherit an earlier bookmark or error.
  return <Control key={JSON.stringify([props.input, props.target])} {...props} />
}

function Control({ input, target, children }: Props) {
  const resolving = useRef(false)
  const [pending, setPending] = useState(false)
  const [fallback, setFallback] = useState("")
  const [error, setError] = useState("")
  async function open() {
    if (resolving.current) return
    resolving.current = true
    const finish = openPlaceholder()
    setPending(true)
    setFallback("")
    setError("")
    try {
      const expectedDigest = await targetDigest(input.kind, target)
      const body = JSON.stringify(artifactRequest.parse({ ...input, expectedDigest }))
      const { id } = artifactResolution.parse(await request<unknown>("/api/artifacts/resolve", {
        method: "POST", body, signal: AbortSignal.timeout(20000),
      }))
      const href = "/artifacts/" + id
      if (!finish?.(href)) setFallback(href)
    } catch (e) {
      finish?.()
      setError(e instanceof ApiError && e.status === 413 ? "Artifact is too large."
        : e instanceof ApiError && e.status === 415 ? "Unsupported artifact."
        : "Could not verify this artifact. Try again.")
    } finally {
      resolving.current = false
      setPending(false)
    }
  }
  return <>
    <button className="artifact-link" type="button" disabled={pending} title="Open in new tab" onClick={open}>
      {children}<ExternalLink size={14} aria-hidden="true" />
    </button>
    {fallback && <> <a href={fallback} target="_blank" rel="noopener noreferrer">Open artifact</a></>}
    {error && <span role="alert"> {error}</span>}
  </>
}
