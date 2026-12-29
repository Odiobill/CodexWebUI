# Codex Web UI roadmap after 0.5.0

**0.5.0 includes experimental conversation assistance.** Both features start off. AS1 is complete. Keep stdio pending stronger recovery evidence. Voice transcription is shelved by owner choice to keep the service lightweight. IM1 remains eligible.

Baseline recorded 2026-12-29 at `39bd803` · Web UI 0.4.0 · SQLite schema 9 · target Codex CLI 0.172.0. The owner confirmed 0.4.0 is running. Check the current checkout and installed CLI before starting each slice.

## One chat per slice

Copy the prompt under the chosen ID into a new chat in this repository. Read [AGENTS.md](../AGENTS.md) first. Use the same ID across chats even if the release order changes. Each chat owns one outcome. For substantial implementation, agree on the design and plan before building. An investigation ends with evidence and a decision. A proposed version does not authorize a release, push or deployment.

At the end, update the row below with the outcome and a relative link to the evidence, design or implementation. Record the tested revision, outstanding risks and next eligible ID in the [handoff log](#handoff-log). If a chat ends early, record the branch, last verified step and remaining work. Resume that ID before starting its dependents.

## Proposed sequence

Priorities reflect the owner's choices. Versions and slice boundaries are proposals. Group slices under one minor release when they deliver a usable feature together. Reserve 0.5.x for maintenance. Move an independent feature forward if another is blocked.

| ID | Priority | Candidate | Outcome | Requires | Status |
| --- | --- | --- | --- | --- | --- |
| [AS1](#as1) | P0 | Research | Restart feasibility decision | 0.4.0 | [No-go for AS2](research/app-server-lifecycle.md) |
| [CC1](superpowers/plans/2026-12-29-compact-commands.md) | Maintenance | 0.4.1 | Compact long commands in chat | 0.4.0 | [Implemented](../src/web/Conversation.tsx) |
| [CA1](superpowers/plans/2026-12-29-conversation-assistance.md) | Feature | 0.5.0 | Experimental Conversation Assistance | 0.4.1 | [Implemented](../src/web/Settings.tsx) |
| [VO1](#vo1) | P1 | Research | Transcription route and privacy decision | 0.4.0 | [Research complete, shelved](research/voice-transcription.md) |
| [VO2](#vo2) | Deferred | Unscheduled | Dictate an editable draft | Owner reopens VO1 | Shelved |
| [IM1](#im1) | P1 | 0.6.0 | See linked project images inline | 0.4.0 | Ready |
| [IM2](#im2) | P1 | 0.6.0 optional | See supported native image outputs | IM1 and verified CLI support | Waiting |
| [FI1](#fi1) | P1 | 0.7.0 | Read linked source files at a line | 0.4.0 | Ready |
| [DI1](#di1) | P1 | Research | Determine reliable turn diff sources | 0.4.0 | Ready |
| [DI2](#di2) | P1 | 0.8.0 | Review changes inside a turn | DI1 viable | Waiting |
| [PN1](#pn1) | P2 | Research | Device support and delivery decision | 0.4.0 | Ready |
| [PN2](#pn2) | P2 | 0.9.0 | Opt into private background alerts | PN1 viable | Waiting |
| [AS2](#as2) | P2 | 0.10.0 candidate | Optional independent transport and recovery | AS1 viable | Blocked by AS1 |
| [AS3](#as3) | P2 | 0.10.0 candidate | Rehearse service lifecycle and rollback | AS2 verified | Conditional |

AS1 does not block the P1 work. IM1 remains the next candidate for 0.6.0. FI1 and DI2 are separate because today's file and a historical patch can disagree. Neither requires a Git panel. The independent service stays P2 even if AS1 succeeds.

## Starting points and acceptance criteria

### AS1

**Can work survive a web service restart?**

> Read docs/roadmap.md and investigate AS1 only. Produce a reproducible feasibility report with a go, conditional go or no-go decision. Keep production and the running conversation untouched.

Today Fastify owns a stdio child. Closing browsers already works. Compare that baseline with a separately supervised App Server using a private local transport supported by the installed CLI. Check CLI help and generated schemas first. Inspect `src/server/codex/transport.ts`, `requests.ts`, `agents.ts`, `src/server/operations.ts`, `src/server/live.ts` and `tests/e2e/continuity.spec.ts`.

- Distinguish browser disconnect, web process exit, upstream exit and host reboot. Identify which process owns each pending request, operation receipt and subscription.
- Use isolated temporary state, synthetic events and disposable processes. Compare graceful shutdown with abrupt loss during streaming, steering, question or approval, delegated work and a lost acknowledgement. Reconnect from a second client. Record turn identity, visible output, which controls remain valid, and counts of sends and replies.
- Separate direct CLI observations, fixture results and unverified assumptions. A live upstream process alone proves little about recoverable work. If the installed CLI cannot demonstrate recovery without a live account, document the gap and a separately authorized staging procedure.
- Save findings in `docs/research/app-server-lifecycle.md`. Include versions, commands, results by scenario, security boundary, fallback and what would change the verdict. Require evidence of safe recovery without duplicate actions before recommending AS2. Keep stdio if the result is inconclusive.

### VO1

**Choose a transcription route**

> Read docs/roadmap.md and investigate VO1 only. Compare supported transcription paths for desktop and phone, then recommend one or document why to defer.

Check native CLI capabilities before considering browser, local or external services. Inspect `src/web/Composer.tsx`, `src/web/drafts.ts` and `src/server/routes.ts`. Compare microphone permissions, mobile recording formats, audio destination, retention, cost, credentials and cancellation. Do not assume subscription coverage or transmit real recordings. Save the evidence and required owner choices in `docs/research/voice-transcription.md`. A path needing a new provider, credentials or expense needs explicit agreement before VO2.

### VO2

**Shelved by owner choice.** Revisit only if the owner reopens dictation.

**Dictate into the composer**

> Read docs/roadmap.md and the VO1 findings. Work on VO2 only. Design and implement editable dictation with the agreed transcription route.

Support start, stop, cancel and retry with visible recording state. Preserve typed text and attachments. Insert the transcript into the originating draft for review. Never send or steer automatically. Stop microphone tracks on every exit. Test denied permission, loss of focus, switching chats during transcription, offline failure and late results with synthetic audio. Verify typing still works without a microphone. Record any physical phone checks still outstanding.

### IM1

**Preview linked images in chat**

> Read docs/roadmap.md and work on IM1 only. Extend the existing artifact reader so a completed answer can show a safe project image inline and open it at full size.

0.4.0 already handles uploads and zoomable linked PNG, JPEG and WebP files. Start with `src/web/AssistantMarkdown.tsx`, `src/shared/artifacts.ts`, `src/server/artifacts.ts` and `src/web/ArtifactReader.tsx`. Define explicit Markdown image handling separately from ordinary file links. Preserve alt text, layout and the normal reader fallback. Bound work for long histories. Verify old and new replies, missing files, project revocation and phone zoom. Never fetch arbitrary remote images or place bytes in live replay.

### IM2

**Handle native image results where supported**

> Read docs/roadmap.md and work on IM2 only. Verify native image result types against the target CLI, then integrate only the cases with safe, recoverable access.

Trace live events and history through `src/server/codex/history.ts`, `src/server/live.ts` and `src/web/Conversation.tsx`. Distinguish assistant output from user attachments and local path placeholders. Verify reconnect produces one image per result and inaccessible files stay unavailable. Do not widen project access. If native references cannot be verified, record unsupported cases and ship IM1 independently.

### FI1

**Read source at a referenced line**

> Read docs/roadmap.md and work on FI1 only. Extend the authenticated reader with read-only source viewing and safe line navigation.

Start with [artifact access and retention](operations.md#artifact-access-and-retention). Agree on a narrow language allowlist and handling of line ranges. The existing parser strips fragments. Keep line selection separate from file identity and never put a filesystem path in a URL. Provide line numbers, safe highlighting and a plain-text fallback. Test long lines, large files, secret names, binary content, changed files and invalid ranges on desktop and phone. No editing or directory browsing.

### DI1

**Identify trustworthy historical changes**

> Read docs/roadmap.md and investigate DI1 only. Determine which exact patch data Codex can supply for a selected turn, live and after reconnect.

The current history adapter summarizes paths. Inspect native schemas, `src/server/codex/history.ts`, `src/server/codex/agents.ts` and `src/server/live.ts`. Compare completed and partial changes, renames, additions, deletions, binary files and concurrent threads in one directory. Document provenance, limits and missing cases in `docs/research/turn-diffs.md`. Never attribute the current working tree to a historical turn. Recommend DI2 only for reliably attributable changes.

### DI2

**Review a turn's patch**

> Read docs/roadmap.md and the DI1 findings. Work on DI2 only. Add a read-only, on-demand diff to a conversation's file-change summary.

Reuse existing project and thread authorization. Keep patch bodies out of the replay buffer. Show additions and deletions with accessible markers, collapsible files and phone-friendly scrolling. Distinguish unavailable, partial and oversized changes. Verify later edits and a second thread cannot alter the historical attribution. Preserve approval and steering behavior. No staging, reverting or repository-wide Git panel.

### PN1

**Decide how background notifications should work**

> Read docs/roadmap.md and investigate PN1 only. Document a private, opt-in notification design and a device test matrix before implementing delivery.

Existing sounds require an open browser. Inspect `public/sw.js`, `src/web/notifications.ts` and `src/web/NotificationSettings.tsx`. Verify current installed-PWA and browser support on the target devices. Identify infrastructure, keys, subscription ownership, expiry, logout and what an intermediary or locked screen can see. Record supported cases and physical-device verification steps in `docs/research/push-notifications.md`. No subscription enrollment or external sends during research.

### PN2

**Deliver private alerts with the app closed**

> Read docs/roadmap.md and the PN1 findings. Work on PN2 only. Implement device-specific opt-in alerts for completion and work needing attention.

Require a user gesture. Offer disable and revocation. Use generic wording, deduplicate against open tabs and existing sounds, and reauthenticate before showing details. Tapping an alert must never approve anything. Test stale requests, duplicate delivery, logout, revoked subscriptions and offline devices with a fake push service. Record separate real-device checks before claiming closed-app delivery.

### AS2

**Reconnect to an independent App Server**

> Read docs/roadmap.md and the AS1 decision. Work on AS2 only if its prerequisites are satisfied. Add an opt-in transport with safe recovery and retain the current default.

Keep the upstream private and isolate protocol details in `src/server/codex/`. Restore authoritative thread state and pending work after reconnect. Reject stale controls and show uncertain outcomes explicitly. Avoid starting a competing child when the configured upstream is unavailable. Repeat the AS1 scenario matrix with synthetic fixtures across both transports. Block AS3 if continuity or exactly-once answers cannot be demonstrated.

### AS3

**Rehearse operations before rollout**

> Read docs/roadmap.md and the AS1 and AS2 evidence. Work on AS3 only. Prepare service examples, a recovery runbook and an isolated rehearsal. Do not change production.

Use `deploy/codex-web-ui.service` and [operations](operations.md) as the baseline. Verify private socket permissions, startup order, health checks, independent restarts, stale socket recovery and rollback to stdio without competing owners. Document which failures can still interrupt work. Record separate evidence for an active turn, a pending request and delegated work. Production deployment requires its own approval and independent SSH session.

## Shared completion rules

- For research, record the evidence, uncertainty, decision and next eligible slice. No release bump is needed.
- For code, follow the repository workflow. Use Node.js 24 and synthetic fixtures. Run `npm run check`, `npm test`, `npm run build` and then `npm run test:e2e` with Chromium and mobile WebKit. Record skipped checks and physical-device gaps.
- Keep secrets and conversation content out of logs, URLs and offline caches. Preserve project membership checks, CLI settings, agent handling and the rule against replaying uncertain actions.
- Before a release, reconcile the version, migration and rollback guidance, and [release checks](operations.md). Track implementation, merge and deployment separately.
- Outside this roadmap for now are saved prompts and quick actions, a Git changes panel, integrated terminal and embedded browser. Use normal browser tabs for web content.

## Handoff log

| Date | Slice | Outcome and evidence | Remaining risk or next step |
| --- | --- | --- | --- |
| 2026-12-29 | Baseline | 0.4.0 running per owner. [Artifact design](superpowers/specs/2026-12-29-artifact-urls-design.md) implemented. | Start AS1. Web service restarts can interrupt active work. |
| 2026-12-29 | AS1 | [No-go for AS2](research/app-server-lifecycle.md) at `69cf189`, CLI 0.172.0. Unix reconnect preserved synthetic turns. Keep stdio. | Worker recovery and duplicate-free approval delivery across web restarts remain unverified. Next eligible is VO1. |
| 2026-12-29 | VO1 | [Prefer offline server transcription](research/voice-transcription.md) at `69cf189`, CLI 0.172.0. No standalone draft transcription RPC found. | VO2 deferred pending owner agreement, physical phone checks and performance evidence. IM1 next eligible. |
| 2026-12-29 | VO1 follow-up | [Voice transcription shelved](research/voice-transcription.md) by owner choice. | Keep the architecture lightweight. No whisper.cpp integration or VO2 work planned. |
| 2026-12-29 | CC1 | [Compact command display](../tests/e2e/compact-commands.spec.ts) for 0.4.1 based on `69cf189`. Command text and output expand independently. | Physical phone unverified. Deployment is separate. IM1 remains eligible. |
| 2026-12-29 | CA1 | [Experimental conversation assistance](research/conversation-assistance.md) for 0.5.0 at `8697f60`. Automatic titles and on-demand prompt predictions use the Codex subscription. | Schema 10 requires a pre-upgrade backup. Tool isolation and quota savings remain unverified. Deployment and physical device checks are separate. IM1 is next. |
