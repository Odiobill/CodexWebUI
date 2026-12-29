# Working on Codex Web UI

If `.local/AGENTS.md` exists in this checkout, read it first for host-specific setup and deployment notes. Keep that file private. For a linked worktree, check the main checkout for those notes as well.

## Start here

See the [roadmap](docs/roadmap.md) for proposed releases, slice IDs and handoffs between chats.

This is a self-hosted PWA for one developer on one Linux server. The first release is implemented. Its central use case is starting a task on desktop, closing every browser, then continuing the same conversation on a phone without repeating an action.

- [README](README.md) covers setup and test commands. [Operations](docs/operations.md) covers installation, release checks, upgrades and recovery.
- The [approved design](docs/superpowers/specs/2026-12-27-codex-web-ui-design.md) and [interactive mockup](docs/superpowers/specs/2026-12-27-workspace-mockup.html) explain the intended behavior and layouts.
- The [original plan](docs/superpowers/plans/2026-12-27-codex-web-ui.md) records the first implementation. Its unchecked boxes are historical. Check the current code, tests and Git history before planning new work.
- Push notifications, inline diffs, passkeys and TOTP were deferred. Native prompt suggestions are optional and disabled in production pending verification. Keep Codex configuration and plugin management in the CLI.

## Architecture and behavior to preserve

- `src/server/` contains the Fastify service and SQLite application state. It owns one persistent Codex App Server child over stdio. Keep native protocol handling in `src/server/codex/`. Check the target CLI's generated schemas before relying on new fields.
- Codex owns conversation history and execution. Preserve CLI settings, permissions and thread IDs. Hand off a thread between CLI and web sequentially. Never read or edit private Codex session files.
- `src/shared/` defines HTTP and live event contracts. Authenticate requests and WebSockets, verify project membership and keep the upstream private. Keep secrets and conversation content out of logs, URLs and offline caches.
- `src/web/` contains the React client. Every conversation belongs to a registered directory. Keep drafts in memory until a first send with nonblank text. Warn about simultaneous work in the same directory without blocking separate threads.
- Browser disconnects must leave work running. Reconcile snapshots and events on reconnect. Accept a pending answer once, expire stale controls and never automatically replay an uncertain submission or approval.

## Development workflow

For substantial changes, use Superpowers when available. Start with brainstorming, agree on the design, then write a plan. Use subagent-driven development when the owner requests delegation. For bugs, reproduce the failure and add a focused regression test before fixing it.

Use Node.js 24 LTS and npm. In a fresh checkout run `npm ci`. Follow the README for Playwright prerequisites. Run focused tests during development, then verify the affected paths before reporting results.

```sh
npm run check
npm test
npm run build
npm run test:e2e
```

Build before running Playwright. Check both Chromium and mobile WebKit. Use the synthetic Codex fixtures and temporary state for automated tests. Keep live accounts, operator data and production endpoints out of tests. Report any checks you could not run.

Development and deployment are separate. A service restart can interrupt the conversation doing the work. Finish active turns and perform an approved rollout from an independent SSH session using the operations guide.
