# Conversation assistance implementation plan

**Goal** — Offer automatic titles and on-demand prompt predictions through the Codex subscription. The owner has chosen experimental opt-in with disclosure of the unresolved risks in the [research](../../research/conversation-assistance.md). This supersedes its recommendation to defer. Leave both off on install and upgrade.

**Architecture** — Share the existing bounded sample lifecycle on one App Server. Keep native prediction requests disabled. Restrict generation to ChatGPT and OpenAI threads. Expose independent owner settings with model inheritance and no API fallback. Scope a prediction to its requesting composer and never submit it.

**Stack** — SQLite, Fastify, Zod, React, Vitest and Playwright.

- [ ] Exercise disabled defaults, stale changes, model selection, withdrawal and upgrade in server tests. Migrate settings and merge live updates by revision.
- [ ] Test subscription gating, override forwarding, cancellation, stale turns and invalid output. Extend the existing sampling path with a private authenticated prediction route. Keep real sends and approvals independent.
- [ ] Test opt-ins, risk copy, editable suggestions and dismissal. Add model controls, a composer action and documentation. Verify npm check, test, build and both browser projects using fixtures only.

**Review focus** — No unexpected generation, provider changes, automatic retries, late insertion or unintended approvals. Check model availability and permissions across reconnects.
