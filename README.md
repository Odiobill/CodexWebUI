# Codex Web UI

Start a Codex task on a Linux VPS, close your laptop, and pick up the conversation from your phone. Codex Web UI is a self-hosted web app for one developer and one server.

**Status — design approved.** This repository contains the design and a working user interface mockup. The application is still in development. There is no installable release yet.

![Desktop and mobile views of the same sample Codex conversation](docs/assets/workspace.png)

## Explore the design

Download the [interactive mockup](docs/superpowers/specs/2026-12-27-workspace-mockup.html) and open the HTML file in a browser. It works locally with sample data. Try starting a second chat in **Gateway**, answering a question in **Review Kit**, or switching the preview to dark mode.

Read the [first-release design](docs/superpowers/specs/2026-12-27-codex-web-ui-design.md) for the intended behavior and the [implementation plan](docs/superpowers/plans/2026-12-27-codex-web-ui.md) for the build sequence and release checks.

- Register a directory as a project and resume conversations started in the Codex CLI.
- Run several conversations at once, see which ones need attention and answer pending questions from another device.
- Send screenshots and choose a model and reasoning effort for each conversation.

## Hosting model

One systemd user service will run the web backend and Codex App Server behind your HTTPS reverse proxy. The browser can disconnect while the server keeps working. Restarting the service may interrupt active tasks.

Configure Codex, plugins and permissions over SSH. Anyone with access to the app can direct Codex with the permissions of your server account. The design includes a single owner password and revocable device sessions.

## License and credits

[MIT](LICENSE). The interactive mockup includes [Lucide](https://lucide.dev/) icons and their license notices.

Inspired by [Codex CLI UI](https://github.com/cruzyjapan/Codex-CLI-UI). This is an independent project with no affiliation with OpenAI.
