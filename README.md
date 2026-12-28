# Codex Web UI

Start a Codex task on a Linux VPS, close your laptop, and pick up the conversation from your phone. Codex Web UI is a self-hosted web app for one developer and one server.

[Install and operate the service](docs/operations.md) · [First-release design](docs/superpowers/specs/2026-12-27-codex-web-ui-design.md) · [Interactive design mockup](docs/superpowers/specs/2026-12-27-workspace-mockup.html)

![Desktop and mobile views of the design mockup](docs/assets/workspace.png)

## How it works

Register a server directory, open an existing Codex conversation or start a new one. Attach screenshots, select a model and reasoning effort per conversation, steer work in progress and answer questions from any signed-in device. Multiple threads can run in the same directory. Coordinate changes to shared files yourself.

A single systemd user service serves the app and runs Codex App Server over stdio. Closing every browser leaves work running. Restarting the service or rebooting the host can interrupt it. Codex owns the conversation history. Use **Copy thread ID** for sequential handoff to the CLI.

**Access grants the ability to direct Codex with the permissions of your Linux account.** Use a private listener behind one HTTPS origin. Set the owner password and manage device sessions over SSH. Configure Codex sign-in, project trust, plugins and permissions in the CLI.

## Build and test

Use Node.js 24 LTS with npm, OpenSSL and the Playwright browser dependencies on Linux. Run in a clean checkout.

```sh
npm ci
npm run check
npm test
npm run build
npx playwright install chromium webkit
npm run test:e2e
```

Tests use synthetic Codex responses and temporary state. The browser suite uses local HTTPS and WebSocket connections. The [operator guide](docs/operations.md) covers native CLI checks, device installation, backup and rollback. Building and testing leave deployment to the operator.

## License and credits

[MIT](LICENSE). The interactive mockup includes [Lucide](https://lucide.dev/) icons and their license notices.

Inspired by [Codex CLI UI](https://github.com/cruzyjapan/Codex-CLI-UI). This is an independent project with no affiliation with OpenAI.

## Optional interactive previews

An assistant can attach a self-contained HTML revision to a conversation. Read the text first and open only previews you trust. Scripts can run and the frame can navigate itself. The [optional visualization skill](skills/codex-web-ui-visualizations/SKILL.md) helps produce compatible revisions. Rendering requires no skill installation. See [preview operations](docs/operations.md#interactive-previews) for installation, limitations and retention.
