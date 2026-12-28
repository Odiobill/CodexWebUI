import {
  imageBytes, imageLimit, imageTypes, operationIdSchema, pageSchema, receiptSchema, turnSchema,
  type Choice, type Receipt, type Send, type Target,
} from "../shared/api"
import { reviewerState, type Preference, type ReviewerState, type Reviewer } from "../shared/reviewer"
import { ApiError, message, request } from "./client"
import type { Workspace } from "./workspace"

export type ComposerProps = {
  projectId: string
  threadId?: string
  activeTurnId?: string
  workspace: Workspace
  onReviewer?(state?: ReviewerState): void
  onCreated(target: Target): void
  onDraft?(projectId: string): void
}

type Draft = {
  text: string
  files: File[]
  imageError?: string
  choice?: Choice
  draftReviewer?: Reviewer
  defaultReviewer?: Reviewer | null
  unsupportedReviewer?: boolean
  savedRouting?: ReviewerState
  routingBusy?: boolean
  routingError?: string
  retryEpoch?: number
  saving?: boolean
  touched?: string
  notice?: string
  retry?: boolean
  retryThread?: string
  missingThread?: boolean
  reviewThread?: string
  stopping?: boolean
}
type Operation = {
  opId: string
  remote?: boolean
  key?: string
  origin?: string
  input?: Send
  posting?: boolean
  disconnected?: boolean
  checking?: boolean
  timer?: number
  failed?: boolean
}

const keyOf = (projectId: string, threadId?: string) => JSON.stringify([projectId, threadId])
const deliveryWarnings = {
  missing: "The original chat could not be found. Check history first. A new chat could duplicate your message.",
  uncertain: "Delivery uncertain. Check history before retrying. A retry could duplicate your message.",
}
const storageKey = "operations"
function outstanding(): Operation[] {
  try {
    const ids = operationIdSchema.array().parse(JSON.parse(sessionStorage.getItem(storageKey) ?? "[]"))
    return [...new Set(ids)].map(opId => ({ opId }))
  } catch { return [] }
}

export function saveOutstanding(operations: Operation[]) {
  try {
    const local = operations.filter(op => !op.remote).map(op => op.opId)
    if (local.length) sessionStorage.setItem(storageKey, JSON.stringify(local))
    else sessionStorage.removeItem(storageKey)
  } catch { /* Private browsing can restrict storage. Keep tracking in memory. */ }
}

function receipt(opId: string, data: unknown) {
  const result = receiptSchema.parse(data)
  if (result.opId !== opId || (result.state === "accepted" && !result.threadId)) throw new Error("Missing acknowledgement")
  return result
}

export async function sendDraft(input: Send, files: File[] = []): Promise<Receipt> {
  const metadata = JSON.stringify(input)
  let body: string | FormData = metadata
  if (files.length) {
    body = new FormData()
    body.append("send", metadata)
    for (const file of files) body.append("image", file)
  }
  const result = await request("/api/turns", {
    method: "POST", body, signal: AbortSignal.timeout(60000),
  })
  return receipt(input.opId, result)
}

// One owner session. A pending action stays with its original draft even when
// the workspace changes selection. Only operation IDs can survive a reload.
export function createDrafts(render: () => void) {
  const drafts = new Map<string, Draft>()
  const reviewsByTarget = new Map<string, keyof typeof deliveryWarnings>()
  const operations = outstanding()
  let view: ComposerProps | undefined
  let recoveryNotice = ""
  const selected = () => view && keyOf(view.projectId, view.threadId)
  const ready = () => view?.workspace.connection === "connected" && !!view.workspace.snapshot?.runtime.generation
  const get = (key: string): Draft => drafts.get(key) ?? { text: "", files: [] }
  const empty = (key: string) => !get(key).text && !get(key).files.length
  const busy = (key: string) => get(key).stopping || operations.some(op => !op.key || op.key === key)

  function finish(op: Operation, result: Receipt, failure?: string, history?: "visible" | "missing") {
    if (!view || !operations.includes(op)) return
    window.clearTimeout(op.timer)
    const { state, threadId } = result
    const projectId = op.input?.projectId ?? result.projectId
    operations.splice(operations.indexOf(op), 1)
    saveOutstanding(operations)
    const registered = view.workspace.snapshot?.projects.some(p => p.id === projectId && p.available)
    if (!projectId || !registered) {
      recoveryNotice = "Could not reopen the submission. Check project availability and history."
      view.workspace.refresh()
      render()
      return
    }
    // A snapshot receipt belongs to a different submission. It can open
    // history, but never owns either of this device's drafts.
    if (op.remote) {
      const missing = !threadId || history === "missing"
      const target = keyOf(projectId, missing ? undefined : threadId)
      if (state !== "accepted") reviewsByTarget.set(target, missing ? "missing" : "uncertain")
      if (selected() !== op.origin) view.workspace.refresh()
      else if (missing) view.onDraft?.(projectId)
      else view.onCreated({ projectId, threadId })
      render()
      return
    }
    const key = op.key ?? keyOf(projectId, result.firstSend ? undefined : threadId)
    const draft = get(key)
    const current = selected() === key || (!op.input && selected() === op.origin)
    const first = op.input ? !!draft.retryThread || !op.input.threadId : result.firstSend
    if (state === "accepted" && threadId) {
      drafts.delete(key)
      if ((draft.text && draft.text !== op.input?.text) || (!op.input && draft.files.length)) {
        const destination = keyOf(projectId, threadId)
        const move = current && first && empty(destination)
        drafts.set(move ? destination : key, { text: draft.text, files: op.input ? [] : draft.files })
      }
      // Submission cleanup owns message content, never a concurrent preference save.
      if (!first && (draft.routingBusy || draft.saving || draft.savedRouting || draft.routingError)) {
        const { routingBusy, saving, savedRouting, routingError } = draft
        drafts.set(key, { ...get(key), routingBusy, saving, savedRouting, routingError })
      }
      if (current && (first || !op.input)) {
        view.onCreated({ projectId, threadId })
      } else view.workspace.refresh()
    } else {
      const destination = threadId && keyOf(projectId, threadId)
      const reviewThread = first && history === "visible" ? threadId : undefined
      const missingThread = first && history === "missing"
      const move = current && reviewThread && destination && !drafts.has(destination)
      if (move) drafts.delete(key)
      drafts.set(move ? destination : key, { ...draft,
        missingThread,
        retryEpoch: (draft.retryEpoch ?? 0) + 1,
        retryThread: first && !reviewThread && !missingThread ? threadId ?? draft.retryThread : undefined,
        reviewThread: move ? undefined : reviewThread, retry: true,
        notice: missingThread ? deliveryWarnings.missing
          : failure ?? (state === "rejected" ? "Message rejected. Review and retry." : deliveryWarnings.uncertain) })
      if (move && threadId) view.onCreated({ projectId, threadId })
      else if (current && !op.input && first) view.onDraft?.(projectId)
      else if (current && !op.input && threadId) view.onCreated({ projectId, threadId })
      else view.workspace.refresh()
    }
    render()
  }

  async function check(op: Operation) {
    if (!ready() || op.checking || op.timer !== undefined || op.failed || !operations.includes(op)) return
    const postingAtLookup = op.posting
    if (postingAtLookup && !op.disconnected) return
    op.origin ??= selected()
    op.checking = true
    try {
      const { opId, input } = op
      const signal = AbortSignal.timeout(30000)
      let result: Receipt
      try {
        result = receipt(opId, await request("/api/operations/" + opId, { signal }))
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 404)) throw e
        // The reconnect GET can overtake a POST before its ledger reservation.
        // Wait for that POST to settle, including if it settled during this GET.
        if (postingAtLookup) {
          op.disconnected = false
          if (!op.posting) queueMicrotask(() => void check(op))
          return
        }
        result = { opId, state: "uncertain", threadId: input?.threadId }
      }
      if (!view || !operations.includes(op)) return
      if (result.state === "pending") {
        if (!op.key && result.projectId) {
          op.key = keyOf(result.projectId, result.firstSend ? undefined : result.threadId)
          render()
        }
        op.timer = window.setTimeout(() => { op.timer = undefined; void check(op) }, 1000)
        return
      }
      // A lookup can remain uncertain after an earlier review. Check fresh
      // history by client ID, never by similar text or by timestamp.
      const projectId = input?.projectId ?? result.projectId
      const threadId = result.threadId ?? input?.threadId
      let historyState: "visible" | "missing" | undefined
      if (result.state === "uncertain" && projectId && threadId &&
        view.workspace.snapshot?.projects.some(p => p.id === projectId && p.available)) {
        const path = "/api/projects/" + encodeURIComponent(projectId) + "/threads/" + encodeURIComponent(threadId)
        try {
          const history = pageSchema(turnSchema).parse(await request(path, { signal }))
          if (history.items.some(t => t.items.some(i => i.type === "userMessage"))) historyState = "visible"
          const match = history.items.find(t => t.items.some(i => i.type === "userMessage" && i.clientId === opId))
          if (match) result = { ...result, threadId, turnId: match.id, state: "accepted" }
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 404)) throw e
          historyState = "missing"
        }
      }
      finish(op, result, undefined, historyState)
    } catch {
      op.failed = true
      if (view) render()
    } finally { op.checking = false }
  }

  function routingFor(draft: Draft, threadId?: string, snapshot = view?.workspace.snapshot): ReviewerState {
    const current = threadId ? snapshot?.reviewer : undefined
    if (threadId || draft.retryThread) {
      if (draft.savedRouting && draft.savedRouting.revision > (current?.revision ?? -1)) return draft.savedRouting
      return current ?? { revision: 0, choice: null, observed: null, availability: "unknown" }
    }
    return { choice: draft.draftReviewer ?? null, revision: 0, observed: draft.defaultReviewer ?? null,
      availability: draft.unsupportedReviewer ? "unsupported" : "unknown" }
  }

  async function submit(key: string, routing: ReviewerState, global: Preference | undefined) {
    if (!view || selected() !== key || !ready()) return
    const { projectId, threadId, activeTurnId } = view
    const draft = get(key)
    if ((!draft.text.trim() && !(threadId && draft.files.length)) || draft.reviewThread || draft.missingThread ||
        busy(key) || ((draft.saving || draft.routingBusy || (draft.retryThread && !draft.savedRouting)) && !activeTurnId)) return
    const opId = crypto.randomUUID()
    const input = { opId, projectId, threadId: threadId ?? draft.retryThread, expectedTurnId: activeTurnId, text: draft.text,
      ...(!activeTurnId && !routing.choice && { defaultReviewerRevision: global?.revision }),
      ...(!activeTurnId && (threadId || draft.retryThread
        ? { reviewerRevision: routing.revision } : { draftReviewer: routing.choice ?? undefined })),
      choice: threadId || activeTurnId ? undefined : draft.choice }
    const op: Operation = { opId, key, input, posting: true }
    operations.push(op)
    saveOutstanding(operations)
    drafts.set(key, { ...draft, retry: false, notice: undefined })
    render()
    try {
      const result = await sendDraft(input, draft.files)
      if (result.state === "accepted" || result.state === "rejected") return finish(op, result)
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
        // A pre-dispatch failure may have happened after creation of a verified native ID.
        if (!input.threadId && e.status === 409) {
          op.posting = false
          return void check(op)
        }
        return finish(op, { opId, state: "rejected" }, message(e), e.status === 404 ? "missing" : undefined)
      }
    }
    op.posting = false
    op.failed = false
    void check(op)
  }

  async function stop() {
    if (!view || !ready()) return
    const { projectId, threadId, activeTurnId: turnId } = view
    const key = keyOf(projectId, threadId)
    if (!threadId || !turnId || busy(key)) return
    drafts.set(key, { ...get(key), stopping: true })
    render()
    let notice = "Stop requested. Changes already made will remain."
    try {
      await request("/api/stop", { method: "POST", body: JSON.stringify({ projectId, threadId, turnId }),
        signal: AbortSignal.timeout(30000) })
    } catch (e) { notice = e instanceof ApiError ? message(e) : "Stop delivery uncertain. Check the conversation." }
    if (!view) return
    drafts.set(key, { ...get(key), stopping: false, notice })
    view.workspace.refresh()
    render()
  }

  return {
    sync(next: ComposerProps) {
      const reconnect = !ready()
      view = next
      for (const op of operations) {
        // A dropped socket can leave the POST hanging. On reconnect only
        // look up its ID. A late HTTP reply is safe to settle just once.
        if (next.workspace.connection === "offline") op.disconnected = true
        if (reconnect) op.failed = false
        void check(op)
      }
    },
    close() {
      view = undefined
      for (const op of operations) window.clearTimeout(op.timer)
    },
    read({ projectId, threadId, activeTurnId, workspace: { snapshot } }: ComposerProps) {
      const key = keyOf(projectId, threadId)
      const routing = routingFor(get(key), threadId, snapshot)
      const global = snapshot?.preferences?.reviewer
      const routingUnknown = !activeTurnId && ((!global && !routing.choice) || (!!threadId && !snapshot?.reviewer))
      function patch(update: Partial<Draft>) {
        drafts.set(key, { ...get(key), ...update })
        render()
      }
      async function readRetry() {
        const retry = get(key).retryThread
        if (!retry || get(key).routingBusy || !ready()) return
        patch({ routingBusy: true })
        try {
          const savedRouting = reviewerState.parse(await request("/api/reviewer/read", {
            method: "POST", body: JSON.stringify({ projectId, threadId: retry }), signal: AbortSignal.timeout(15000),
          }))
          if (get(key).retryThread === retry) patch({ savedRouting, routingBusy: false, routingError: undefined })
        } catch {
          if (get(key).retryThread === retry) patch({ routingBusy: false, savedRouting: undefined,
            routingError: "Could not check the reviewer. Check again before retrying." })
        }
      }
      async function setRouting(choice: Reviewer | null) {
        const draft = get(key)
        if (!ready() || draft.routingBusy || busy(key)) return
        const destination = threadId ?? draft.retryThread
        if (!destination) return patch({ draftReviewer: choice ?? undefined })
        patch({ routingBusy: true, routingError: undefined })
        try {
          const savedRouting = reviewerState.parse(await request("/api/reviewer", {
            method: "POST", signal: AbortSignal.timeout(15000),
            body: JSON.stringify({ projectId, threadId: destination, revision: routing.revision, choice }),
          }))
          patch({ savedRouting, routingBusy: false })
        } catch {
          patch({ routingBusy: false, savedRouting: undefined,
            routingError: "Could not confirm the change. Review the current selection." })
          if (draft.retryThread) await readRetry()
          else view?.workspace.refresh()
        }
      }
      const pending = operations.find(op => !op.key || op.key === key || (!op.input && op.origin === key))
      const reviewed = reviewsByTarget.get(key)
      const needsReview = !!reviewed || snapshot?.unresolved?.some(row => row.projectId === projectId &&
        (row.threadId === threadId || (!threadId && row.firstSend)))
      const reviews = (snapshot?.unresolved ?? []).flatMap(row => {
        const project = snapshot?.projects.find(p => p.id === row.projectId && p.available)
        if (!project || operations.some(op => op.opId === row.opId)) return []
        const destination = keyOf(project.id, row.firstSend ? undefined : row.threadId)
        const title = snapshot?.summaries.find(s => s.projectId === project.id && s.threadId === row.threadId)?.title
        const name = project.name + " · " + (title || row.threadId || "New chat")
        return [{ opId: row.opId, name, checkDelivery() {
          if (!ready() || busy(destination)) return
          const op: Operation = { opId: row.opId, key: destination, origin: selected(), remote: true }
          operations.push(op)
          void check(op)
          render()
        } }]
      })
      return {
        routing, global, routingUnknown, setRouting, readRetry,
        submit: () => { if (!routingUnknown && activeTurnId === view?.activeTurnId) return submit(key, routing, global) },
        defaultRouting(defaultReviewer?: Reviewer | null, unsupportedReviewer?: boolean) {
          if (!threadId && !get(key).retryThread) patch({ defaultReviewer, unsupportedReviewer })
        },
        draft: get(key), busy: busy(key), pending, stop, reviews, needsReview,
        recoveryNotice: reviewed ? deliveryWarnings[reviewed] : recoveryNotice,
        remoteMissing: reviewed === "missing",
        abandonRetry() {
          const draft = get(key)
          if ((!draft.reviewThread && !draft.missingThread) || busy(key)) return
          drafts.set(key, { text: draft.text, files: draft.files, choice: draft.choice })
          render()
        },
        review() {
          const draft = get(key)
          const threadId = draft.reviewThread
          if (!view || !threadId || !ready()) return
          const destination = keyOf(projectId, threadId)
          if (empty(destination) && !busy(destination)) {
            drafts.set(destination, { ...draft, reviewThread: undefined })
            drafts.delete(key)
          }
          view.onCreated({ projectId, threadId })
        },
        dismiss() {
          if (!reviewsByTarget.delete(key)) recoveryNotice = ""
          render()
        },
        select(choice?: Choice) { drafts.set(key, { ...get(key), choice }); render() },
        saving(saving: boolean) { drafts.set(key, { ...get(key), saving }); render() },
        touch(turnId?: string) {
          if (turnId && get(key).touched !== turnId) { drafts.set(key, { ...get(key), touched: turnId }); render() }
        },
        attach(files: File[]) {
          if (busy(key)) return
          const draft = get(key)
          const imageError = files.length > imageLimit ? "Attach up to 4 images."
            : files.some(file => !imageTypes.includes(file.type)) ? "Choose PNG, JPEG or WebP images."
            : files.some(file => file.size > imageBytes) ? "Choose images up to 10 MiB each." : undefined
          drafts.set(key, { ...draft, files: imageError ? draft.files : files, imageError })
          render()
        },
        edit(text: string) { drafts.set(key, { ...get(key), text }); render() },
        recheck() { if (pending) { pending.failed = false; void check(pending); render() } },
      }
    },
  }
}
