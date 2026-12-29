import { useLayoutEffect, useReducer, useRef, useState } from "react"
import { ArrowUp, Info, Square } from "lucide-react"
import { sameTarget, siblingWarning } from "../shared/events"
import { createDrafts, type ComposerProps } from "./drafts"
import { usePrediction } from "./usePrediction"
import { Attachments, Previews } from "./Attachments"
import { ReviewerControl } from "./ReviewerControl"
import { ModelPicker } from "./ModelPicker"

export type { ComposerProps } from "./drafts"

export function Composer(props: ComposerProps) {
  const { projectId, threadId, activeTurnId, workspace: { connection, snapshot } } = props
  const [, render] = useReducer(value => value + 1, 0)
  const [drafts] = useState(() => createDrafts(render))
  useLayoutEffect(() => drafts.sync(props))
  useLayoutEffect(() => drafts.close, [drafts])
  const { draft, busy, pending, recoveryNotice, submit, stop, edit, recheck, dismiss, review, reviews, abandonRetry,
    routing, global, routingUnknown, setRouting, defaultRouting, readRetry, touch, select, saving, attach, needsReview, remoteMissing } = drafts.read(props)
  const composing = useRef(false)
  const editor = useRef<HTMLTextAreaElement>(null)
  const project = snapshot?.projects.find(p => p.id === projectId)
  const visible = !!snapshot && !!project && (!threadId || sameTarget(snapshot.target, { projectId, threadId }))
  useLayoutEffect(() => {
    props.onReviewer?.(visible && (!threadId || snapshot?.reviewer) && (!draft.retryThread || draft.savedRouting)
      ? routing : undefined)
  }, [props.onReviewer, visible, projectId, threadId, !!snapshot?.reviewer, draft.retryThread, draft.savedRouting,
    routing.choice, routing.revision, routing.observed, routing.availability])
  const ready = project?.available && connection === "connected" && !!snapshot?.runtime.generation
  useLayoutEffect(() => {
    if (ready && draft.retryThread) void readRetry()
  }, [ready, projectId, threadId, draft.retryThread, draft.retryEpoch])
  const hasInput = !!draft.text.trim() || !!(threadId && draft.files.length)
  const canSend = ready && !routingUnknown && !busy && !needsReview && (!(draft.saving || draft.routingBusy || (draft.retryThread && !draft.savedRouting)) || activeTurnId) && !draft.reviewThread && !draft.missingThread && hasInput
  const warning = snapshot && siblingWarning(snapshot.summaries, { projectId, threadId: threadId ?? "" })
  const workers = snapshot?.activity?.some(a => a.target.projectId === projectId && a.agents.length &&
    (a.target.threadId !== threadId || (!activeTurnId && hasInput)))
  const latest = snapshot?.turns.items[0]
  const prediction = snapshot?.prediction
  const setting = snapshot?.preferences?.predictions
  const name = snapshot?.selectedName
  const canPredict = !!(ready && visible && setting?.enabled && snapshot?.titlesAvailable && !activeTurnId &&
    !busy && !needsReview && !draft.text && !draft.files.length && threadId && latest?.state === "completed" &&
    name && sameTarget(name, { projectId, threadId }) && !snapshot.pending.some(p => sameTarget(p, name)))
  const manual = usePrediction(canPredict && name && latest && setting ? {
    projectId, threadId: name.threadId, expectedName: name.nativeName, sourceTurnId: latest.id,
    revision: setting.revision, generation: snapshot!.runtime.generation!,
  } : undefined)
  const nativeSuggestion = ready && !activeTurnId && !busy && !draft.text && !draft.files.length && prediction && threadId &&
    sameTarget(prediction.target, { projectId, threadId }) && latest?.state === "completed" &&
    latest.id === prediction.sourceTurnId && latest.id !== draft.touched ? prediction.text : undefined
  const suggestion = manual.text ?? nativeSuggestion
  function accept() {
    if (!suggestion || composing.current) return
    manual.dismiss()
    touch(latest?.id)
    edit(suggestion)
    editor.current?.focus()
  }

  useLayoutEffect(() => { composing.current = false }, [projectId, threadId])
  useLayoutEffect(() => {
    const input = editor.current
    if (!input) return
    input.style.height = "auto"
    input.style.height = input.scrollHeight + "px"
  }, [draft.text, visible])

  const attachments = { files: draft.files, disabled: !!busy, onChange(files: File[]) { touch(latest?.id); attach(files) } }
  function add(data: DataTransfer, event: { preventDefault(): void }) {
    const files = data.files?.length ? [...data.files] : Array.from(data.items ?? [])
      .filter(item => item.kind === "file").map(item => item.getAsFile()).filter(file => file !== null)
    if (!files.length) return
    event.preventDefault()
    attachments.onChange([...draft.files, ...files])
  }
  const status = pending?.failed ? "Could not check delivery. Reconnect or check again."
    : pending && !pending.posting ? "Checking delivery…" : recoveryNotice || draft.notice
  if (!visible && !status && !reviews.length) return null
  return <footer className="wrap">
    {reviews.map(row => <div key={row.opId} className="row delivery" role="status">
      <span className="fill">Unconfirmed submission in {row.name}. Check history before retrying.</span>
      <button disabled={connection !== "connected" || !snapshot?.runtime.generation || busy}
        onClick={row.checkDelivery}>Review delivery</button>
    </div>)}
    {visible && (warning || workers) && <div className="row warning" role="status"><Info size={16} />
      <span>{warning}{warning && workers && " "}{workers && "Agents are still working in this directory. Wait before switching to the CLI."}</span>
    </div>}
    {status && <div className="row delivery" role="status">
      <span className="fill">{status}</span>
      {pending?.failed && <button disabled={connection !== "connected"} onClick={recheck}>Check delivery</button>}
      {!pending && recoveryNotice && <button onClick={dismiss}>{remoteMissing ? "Use new chat" : "Dismiss"}</button>}
      {!pending && !recoveryNotice && draft.reviewThread &&
        <button onClick={abandonRetry} title="Keep this text for a new chat">Abandon retry</button>}
    </div>}
    {visible && <div className="compose" onPaste={event => add(event.clipboardData, event)}
      onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault() }}
      onDrop={event => add(event.dataTransfer, event)}>
      {draft.imageError && <div className="delivery" role="alert">{draft.imageError}</div>}
      <Previews {...attachments} />
      {canPredict && !suggestion && <div className="row prompt-action">
        <button type="button" onClick={manual.pending ? manual.dismiss : () => {
          manual.generate()
          editor.current?.focus()
        }}>{manual.pending ? "Cancel prediction" : "Suggest prompt"}</button>
        <span role="status">{manual.pending ? "Thinking…" : manual.notice}</span>
      </div>}
      {suggestion && <button className="tip" aria-label="Accept suggested prompt" tabIndex={-1} onClick={accept}>
        <span className="cut">{suggestion}</span><kbd>Tab</kbd><kbd>Tap</kbd></button>}
      <textarea key={JSON.stringify([projectId, threadId])} ref={editor} aria-label="Message Codex"
        placeholder={suggestion ? "" : threadId ? "Ask for follow-up changes" : "Message Codex"} autoComplete="off"
        value={draft.text} rows={1} onChange={event => { touch(latest?.id); edit(event.target.value) }}
        onCompositionStart={() => { manual.dismiss(); composing.current = true; touch(latest?.id) }}
        onCompositionEnd={() => { composing.current = false }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229 || composing.current) return
          if (event.key === "Escape") { manual.dismiss(); touch(latest?.id) }
          if (event.key === "Tab" && !event.shiftKey && suggestion) { event.preventDefault(); accept(); return }
          if (event.key !== "Enter" || event.shiftKey || matchMedia("(max-width: 720px), (pointer: coarse)").matches) return
          event.preventDefault()
          if (canSend && !draft.retry && !event.repeat) void submit()
        }} />
      <div className="row composer-actions">
        <Attachments {...attachments} />
        <div className="row composer-options">
          <ModelPicker key={JSON.stringify([projectId, threadId])} projectId={projectId} threadId={threadId}
            update={snapshot?.choiceChange} local={threadId ? undefined : draft.choice} select={select} saving={saving}
            onDefaultReviewer={defaultRouting} ready={!!ready} busy={!!busy || !!draft.saving} />
          {routingUnknown && <div role="status" className="delivery picker-note">Refresh to check the approval reviewer before sending.</div>}
          <ReviewerControl key={JSON.stringify(["reviewer", projectId, threadId])} state={routing} global={global} ready={!!ready && !busy && (!draft.retryThread || !!draft.savedRouting)}
            active={!!activeTurnId} saving={!!draft.routingBusy} onChange={setRouting} />
          {draft.routingError && <div role="status" className="delivery picker-note">{draft.routingError}
            {draft.retryThread && !draft.savedRouting && <button disabled={!ready || draft.routingBusy}
              onClick={() => void readRetry()}>Check reviewer</button>}</div>}
        </div>
        {activeTurnId && <button className="stop" disabled={!ready || busy} onClick={stop}>
          <Square size={13} fill="currentColor" />Stop</button>}
        {draft.missingThread ? <button className="primary" disabled={!ready} onClick={abandonRetry}>Use new chat</button>
          : draft.reviewThread ? <button className="primary" disabled={!ready} onClick={review}>Review conversation</button>
          : <button className={"primary" + (activeTurnId || draft.retry ? "" : " send")} disabled={!canSend}
          aria-label={activeTurnId || draft.retry ? undefined : "Send message"}
          onClick={() => { if (!composing.current) void submit() }}>
          {activeTurnId ? "Steer" : draft.retry ? "Retry" : <ArrowUp size={20} />}
        </button>}
      </div>
    </div>}
  </footer>
}
