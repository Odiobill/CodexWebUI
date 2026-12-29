# Codex Web UI

Start a Codex task on a Linux VPS, close your laptop, and pick up the conversation from your phone. Codex Web UI is a self-hosted web app for one developer and one server.

[Install and operate the service](docs/operations.md) · [Roadmap and chat briefs](docs/roadmap.md) · [First-release design](docs/superpowers/specs/2026-12-27-codex-web-ui-design.md) · [Interactive design mockup](docs/superpowers/specs/2026-12-27-workspace-mockup.html)

![Desktop and mobile views of the design mockup](docs/assets/workspace.png)

## How it works

Register a server directory, open an existing Codex conversation or start a new one. Attach screenshots, select a model and reasoning effort per conversation, steer work in progress and answer questions from any signed-in device. Multiple threads can run in the same directory. Coordinate changes to shared files yourself.

A single systemd user service serves the app and runs Codex App Server over stdio. Closing every browser leaves work running. Restarting the service or rebooting the host can interrupt it. Codex owns the conversation history. Use **Copy thread ID** for sequential handoff to the CLI.

**Access grants the ability to direct Codex with the permissions of your Linux account.** Use a private listener behind one HTTPS origin. Set the owner password and manage device sessions over SSH. Configure Codex sign-in, project trust, plugins and permissions in the CLI.

## Using 0.4.1

- Choose **New chat** beside a project. After the first send, the header pencil renames that native conversation. Enter saves and Escape cancels. If another device changed the title, review both versions before saving yours.
- Expand **Usage** above the connection indicator for remaining limits and local reset times. **Settings → Subscription** shows the same data in detail. A reset triggers a check. Wait for fresh usage before assuming the limit has renewed.
- Open the **Settings** gear from the sidebar or phone drawer. Appearance stays on this device. Installed plugins shows the service profile’s inventory. About separates server connectivity from Codex availability. **Review** returns to pending work without answering it.
- Long or multiline commands show a one-line preview. Choose **Expand** to read the command and **Collapse** to fold it again. Open the status line separately to see available output. Approval prompts still show the full command.
- Scroll wide assistant tables sideways and use **Copy table** for the Markdown source.
- Open [project files](#project-files) from completed answers. Run [interactive previews](#optional-interactive-previews) only when you trust them.
- Review delegated agents and their pending requests in the parent conversation, including after switching devices. Review each decision individually. **Stop agent** interrupts the selected worker’s current turn. Wait for all workers to settle before handing the thread to the CLI.
- Choose an owner-wide default in **Settings → Permissions**. The composer checkbox sets an explicit per-conversation choice. Its menu offers **Use Settings default** to inherit again. A mixed checkbox means native routing is unknown. Changes apply on the next normal send. Codex may still ask for approval.
- In **Settings → Notifications**, select **Default** for a chime or **Boop** for a soft spoken notification and use **Preview** to check playback. Sounds start muted, apply to this browser and require the app to stay open. Background playback depends on the browser.
- **Settings → Conversations** has two experimental options, both off by default. Automatic naming can save a title during the first three successful exchanges in a new Web UI conversation. The header pencil still allows a one-time title request. Enable prompt predictions to use **Suggest prompt** after a reply. Tab or tap inserts the suggestion for editing. Send it yourself after review.
- Both options use Codex CLI 0.172.0 with ChatGPT sign-in and OpenAI threads. Each defaults to **Same as conversation**. A dedicated model may lose cached context and consume more quota. Generation inherits conversation context and project instructions. Generated text may reveal private details or be wrong, and tool or hook execution cannot be ruled out. See the [experiment results](docs/research/conversation-assistance.md).

Read the [0.3.0 design](docs/superpowers/specs/2026-12-28-codex-web-ui-0.3.0-design.md), [artifact URL design](docs/superpowers/specs/2026-12-29-artifact-urls-design.md) and [upgrade instructions](docs/operations.md#upgrade-and-rollback) before upgrading an existing installation.

## Project files

Select a supported file link in a completed assistant answer, including an older conversation. The reader opens in a new tab and leaves the chat and draft in place. If the browser blocks the tab, choose **Open artifact**. Use **Copy link** to reopen the same address on another device. Only the signed-in owner can read or download files. Signing in at a bookmark returns you to that file.

| File | Reader | Limit |
| --- | --- | --- |
| UTF-8 Markdown (`.md`, `.markdown`) and plain text (`.txt`) | Rendered Markdown with **Source** toggle, or plain text | 2 MiB |
| Static PNG, JPEG and WebP | Image with zoom | 10 MiB and 40 megapixels |
| PDF, HTML (`.html`, `.htm`), CSV and conventional single-disk ZIP | Download only. Open PDFs in your device viewer. | 25 MiB |
| Interactive preview card | **Open in new tab**, then **Open preview** for the verified revision | 5 MiB |

Reload an ordinary file to read its latest saved contents. **Download** also reads the current file. Heading and line references open the whole document. Local links inside a document are inactive. For a fixed preview, changing or deleting the file makes the bookmark unavailable. See [artifact access and retention](docs/operations.md#artifact-access-and-retention) for restrictions and troubleshooting.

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

## Public landing page

The static site in [landing/](landing/) introduces Codex Web UI. The PWA installation instructions apply to your own HTTPS workspace. The public page has no connection to your server.

Run `npm run build:pages` with Node.js 24 to create `dist/pages/`. The build only needs Node. To preview it on this machine with Python 3, run `python3 -m http.server 4173 --bind 127.0.0.1 --directory dist/pages` and open [localhost:4173](http://localhost:4173/). Serving over HTTP lets the browser load Boop on demand. After the usual app build, `npm run test:e2e -- tests/e2e/landing.spec.ts` checks the project path `/CodexWebUI/` in both browsers.

For an approved public release, first merge the site and workflow to `main`. Under **Settings → Pages**, choose **GitHub Actions** as the source. Under **Actions → Publish landing page**, choose **Run workflow** on `main`. Check the deployed URL in the workflow summary, including both sound buttons and the installation links. Only `dist/pages/` is uploaded. Publishing the page does not restart the self-hosted service.

## License and credits

[MIT](LICENSE). The interactive mockup includes [Lucide](https://lucide.dev/) icons and their license notices.

Inspired by [Codex CLI UI](https://github.com/cruzyjapan/Codex-CLI-UI). This is an independent project with no affiliation with OpenAI.

## Optional interactive previews

An assistant can attach a self-contained HTML revision to a conversation. Read the text first and open only previews you trust. Scripts can run and the frame can navigate itself. The [optional visualization skill](skills/codex-web-ui-visualizations/SKILL.md) helps produce compatible revisions. Rendering requires no skill installation. See [preview operations](docs/operations.md#interactive-previews) for installation, limitations and retention.
