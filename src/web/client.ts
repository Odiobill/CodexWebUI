import type { AgentStop } from "../shared/agents"
import { titleResult, type TitleResult } from "../shared/names"
import type { Failure, Target } from "../shared/api"

let csrfToken: string | undefined
export function setNonce(token?: string) { csrfToken = token }

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryable: boolean) {
    super(message)
  }
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = csrfToken
  const headers = new Headers(init.headers)
  if (typeof init.body === "string" && !headers.has("content-type")) headers.set("content-type", "application/json")
  const method = init.method?.toUpperCase() ?? "GET"
  if (token && !["GET", "HEAD"].includes(method)) headers.set("x-csrf-token", token)
  // WebKit sends Origin: null on reader POSTs under the document's no-referrer policy.
  // Keep the required Origin while omitting the bookmark from Referer.
  const readerPost = method === "POST" && location.pathname.startsWith("/artifacts/")
  const response = await fetch(path, { ...init, ...(readerPost && { referrerPolicy: "strict-origin" }),
    headers, credentials: "same-origin", mode: "same-origin",
    cache: "no-store", redirect: "error" })
  if (!response.ok) {
    if (response.status === 401 && token && token === csrfToken) window.dispatchEvent(new Event("sessionexpired"))
    const error: Partial<Failure> = await response.json().catch(() => ({}))
    throw new ApiError(response.status, error.code ?? "request", error.message ?? "Request failed", !!error.retryable)
  }
  return response.status === 204 ? undefined as T : response.json()
}

export const message = (error: unknown) => error instanceof ApiError ? error.message : "Connection failed. Try again."

export function stopAgent(input: AgentStop): Promise<void> {
  return request("/api/agents/stop", { method: "POST", body: JSON.stringify(input) })
}

export async function suggestTitle({ projectId, threadId }: Target, expectedName: string | null,
  requestId: string, signal: AbortSignal): Promise<TitleResult> {
  return titleResult.parse(await request("/api/threads/suggest-title", {
    method: "POST", body: JSON.stringify({ projectId, threadId, expectedName, requestId }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  }))
}

export function cancelTitle({ projectId, threadId }: Target, requestId: string): Promise<void> {
  return request("/api/threads/cancel-title", {
    method: "POST", body: JSON.stringify({ projectId, threadId, requestId }), signal: AbortSignal.timeout(15000),
  })
}
