# Codex Web UI landing page implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publishable static landing page matching the approved After hours and Touch grass mockup.

**Architecture:** Keep hand-authored HTML, CSS, SVG and JavaScript in `landing/`. A Node script copies an explicit file list into `dist/pages/`, separate from the PWA. Serve that output under `/CodexWebUI/` for browser tests.

**Tech Stack:** Node.js 24 LTS, npm, Playwright, Web Audio and GitHub Pages.

**Spec:** [Approved landing page design](../specs/2026-12-28-landing-page-design.md)

## Global constraints

Use relative paths, local assets, synthetic UI and no tracking. Keep the public page independent of the app, its service worker, private endpoints, session data and deployment. Keep any public rollout separate from local verification.

## Review focus

- Nested hosting must resolve every asset without falling back to the domain root.
- A 320 px viewport must keep controls readable without horizontal scrolling.
- Keyboard and reduced-motion users must be able to switch installation instructions.
- Rapid presses across both Boop buttons must restart one recording.
- Failed audio must leave a readable message and allow retry.

---

### Task 1 — Build the static page and verify its boundaries

**Files** — Create `landing/index.html`, `landing/site.css`, `landing/landscape.svg`, `landing/waves.svg`, `scripts/build-pages.mjs` and `tests/e2e/landing.spec.ts`. Add `build:pages` to `package.json`.

- [ ] Add a Playwright fixture routing only the staged files at `https://pages.test/CodexWebUI/`. Assert the headline, real GitHub and operations links, valid fragment targets, loaded images and `expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)` at project sizes and 320 px. Reject unexpected network requests.
- [ ] Run `npm run build && npm run test:e2e -- tests/e2e/landing.spec.ts` and confirm the missing page fails.
- [ ] Implement `npm run build:pages` with Node filesystem APIs. Clean only `dist/pages/`. Copy the named landing files plus `public/icon-192.png` and `docs/assets/workspace.png`. Include applicable icon attribution. Test the exact artifact file list.
- [ ] Build all six sections in spec order with responsive crops, a visible illustrative UI caption, supporting feature copy, accessible headings, focus styles and reduced-motion rules. Use the approved mockup as the visual reference. Point Get started to `https://github.com/Odiobill/CodexWebUI/blob/main/docs/operations.md`.
- [ ] Run `npm run build:pages && npm run test:e2e -- tests/e2e/landing.spec.ts`. Inspect desktop and phone screenshots. Commit only the named files.

### Task 2 — Device guide and spoken Boop

**Files** — Extend the page, build script and browser tests. Create `landing/site.js`.

- [ ] Test the four guide choices using keyboard activation and assert the pressed state and panel text. Test no autoplay, both buttons starting the real recording, immediate restart, a failed load and a successful retry. Run the focused suite and confirm missing interactions fail.
- [ ] Add `site.js` and `src/web/sounds/boop.wav` to the artifact list. Bind the four guide buttons to the operating guide’s instructions. Keep browser access and connection requirements visible. Provide useful instructions without JavaScript.
- [ ] On click resume one AudioContext, decode the relative WAV once, discard stale play requests and stop the previous source. Clear failed loads for retry. Announce playback errors near the initiating control. Keep the app’s sound preferences untouched.
- [ ] Rebuild and run the focused suite in Chromium and mobile WebKit. Confirm the real audio buffer starts, repeated clicks stop the previous source and reduced motion disables animation. Commit the interaction changes.

### Task 3 — Prepare a separate Pages release

**Files** — Create `.github/workflows/pages.yml` and update `README.md`.

- [ ] Build from a clean staging directory and verify the artifact test rejects any extra file, including `sw.js`.
- [ ] Add a manual GitHub Actions workflow for main. Run the Node 24 static build, upload only `dist/pages` and deploy through the github-pages environment with Pages write and OIDC permissions confined to the deployment job. Document local preview, the Pages source setting and manual release. Leave dispatch to the approved rollout.
- [ ] Check workflow syntax and run `npm run check`, `npm test`, `npm run build`, `npm run build:pages` and `npm run test:e2e`. Ensure the documented standard build and browser test sequence also works from a fresh checkout by building the static artifact in the landing test setup.
- [ ] Review the staged diff and commit the workflow and documentation. Report checks and any remaining remote setup.
