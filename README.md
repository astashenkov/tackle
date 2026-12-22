# tackle
Tackle is a lightweight issue tracker built for small teams and early-stage startups. You get the essentials (tasks, a board and simple sprints) without the setup, permission schemes and endless settings of enterprise tools. Open it, add your work, and start tackling it.

![Board](docs/screenshots/board.png)

<table>
  <tr>
    <td><img src="docs/screenshots/task-dark.png" alt="Task panel in dark mode"></td>
    <td><img src="docs/screenshots/sprints.png" alt="Sprint with burndown chart"></td>
  </tr>
</table>

## Why Tackle

- **Instant.** The whole workspace is loaded into the browser once; filtering, grouping and navigation never wait for the network. Every change is applied optimistically and synced in the background.
- **Live.** Teammates see each other's changes immediately (Server-Sent Events), no refresh needed.
- **Keyboard-first.** `⌘K` command menu, `C` to create, `J`/`K` to move, `S` `P` `A` `R` `L` `E` `D` to change properties of the selected or open task. Works with any keyboard layout, including Cyrillic.
- **Tiny to run.** One Node.js process and one SQLite file. The production server is a single bundled file with zero runtime dependencies; the client is ~60 KB gzipped.
- **Opinionated, not configurable to death.** Sensible defaults for statuses, priorities and labels — change them if you need to, ignore them if you don't.

## Features

**Tasks** — short ids per project (`WEB-42`), status, priority (urgent → low), assignee, reviewer, labels, story points, due date, sprint. Markdown descriptions with clickable checklists, task references (`WEB-12` becomes a link) and `@mentions`. File attachments: pick, drop or paste files; a screenshot pasted into a description or comment shows up right there. Full activity history (rapid edits are merged, so dragging a card around doesn't spam it) and comments.

**Views** — Kanban board with drag and drop (mouse and touch), list view grouped by status, assignee, priority, sprint or label, *My tasks* (assigned, to review, created) across all projects. Filters (status, assignee, reviewer, priority, label, sprint, text) and display options are remembered per view.

**Archive** — on the 1st of every month done and canceled tasks move to the project's *Archive*, grouped by the month they were closed in, so the Done and Canceled columns only show this month's work (sprint charts still count archived tasks). The archive button on the Done and Canceled columns moves their tasks there right away; reopening an archived task brings it back to the board. Canceled tasks are also tucked away from boards after two weeks.

**Sprints** — plan by dragging tasks between sprints and the backlog, start a sprint, track progress and a burndown chart, complete it and carry unfinished work over to the next sprint (or a new one, or the backlog) in one step.

**Team** — invite links (no email server needed), admin/member roles, password reset links, deactivating members. Inbox with notifications when you are assigned, asked to review, mentioned, or when someone comments on or moves your tasks.

**Telegram** — post to a team chat when a task moves to *In Review*, *Done* or *Canceled* (or any statuses you pick): the task number and title, its assignee and the assignee's latest comment, with "none" where something is missing. Set it up in *Settings → Integrations*: paste a token from [@BotFather](https://t.me/BotFather), add the bot to the group and press *Find* to pick it. A message goes out once a task has stayed in its new status for 10 seconds, so dragging a card back and forth posts nothing extra.

**API** — do from a script whatever you can do in the browser: list, create and change tasks as `WEB-42`, `In Review` and `@alex`, no internal ids needed. Create a personal token in *Settings → API*, read only or with full access; see **[docs/API.md](docs/API.md)**.

**Polish** — light and dark themes, English and Russian UI, bulk edit for multi-selected tasks, undo for deletions, copy task link / git branch name (`web-42-fix-login`), works on phones and can be added to the home screen.

## Quick start

Requires **Node.js 22.13+** (Tackle uses the built-in `node:sqlite`, so nothing needs compiling).

```bash
npm install
npm run build
npm start            # http://localhost:3000
```

Open the app and the setup wizard creates your workspace, admin account and first project.

Want to look around first? Load the demo workspace (sign in as `alex@tackle.dev` / `demo1234`):

```bash
npm run seed         # add -- --force to replace an existing database
```

Hosting on a Raspberry Pi or another small server? See **[docs/DEPLOY.md](docs/DEPLOY.md)**: measured resource usage, systemd service, HTTPS options and backups.

### Docker

```bash
docker compose up -d
```

The database and attached files live in the `tackle-data` volume (`/data/tackle.db` and `/data/attachments` inside the container).

### Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `HOST` | `0.0.0.0` | Interface to bind |
| `DATA_DIR` | `./data` | Directory for the database |
| `DATABASE_PATH` | `$DATA_DIR/tackle.db` | Full path to the SQLite file |
| `ATTACHMENTS_DIR` | `attachments` next to the database | Directory for files attached to tasks |
| `MAX_UPLOAD_MB` | `25` | Largest file that can be attached |
| `SECURE_COOKIES` | `auto` | `auto` marks the session cookie `Secure` when the request came over HTTPS (or `X-Forwarded-Proto: https`); `true`/`false` to force |
| `SESSION_DAYS` | `30` | Session lifetime |
| `TRUST_PROXY` | `false` | Use `X-Forwarded-For` for the client IP (sign-in rate limiting). Enable only behind a reverse proxy |
| `TZ` | system | Time zone whose midnight on the 1st starts a new month for the archive, e.g. `Europe/Moscow` |
| `TELEGRAM_API_URL` | `https://api.telegram.org` | Telegram Bot API address, for a [local Bot API server](https://github.com/tdlib/telegram-bot-api) or a proxy |

Put Tackle behind any reverse proxy (Caddy, nginx, Traefik) for HTTPS. Server-Sent Events need response buffering disabled for `/api/events` — Tackle sends `X-Accel-Buffering: no`, which nginx honours. nginx also limits request bodies to 1 MB by default: raise `client_max_body_size` to `MAX_UPLOAD_MB` so attachments get through.

### Backups

All data is in one SQLite file, and attached files are in the `attachments` folder next to it. `npm run backup` (or `node dist/server.mjs backup [file]`) writes a consistent copy of the database to `data/backups/` even while the server is running. Attached files never change once uploaded, so copying the folder alongside (`rsync -a data/attachments/ <backup>/attachments/`) is enough. A JSON export is available in *Settings → Data*; it lists attachments but doesn't include the files.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| `⌘K` / `Ctrl K` | Command menu: search tasks, run any action |
| `C` | Create task |
| `/` | Filter the current view |
| `J` `K` / `↑` `↓`, `←` `→` | Move between tasks / board columns |
| `Enter` | Open task |
| `X`, `⇧↑` `⇧↓`, `⌘A` | Select, extend selection, select all |
| `S` `P` `A` `R` `L` `E` `D` `⇧S` | Status, priority, assignee, reviewer, labels, estimate, due date, sprint |
| `I` | Assign to me |
| `⌘⌫` | Delete |
| `G` then `M` / `I` / `B` / `L` / `S` / `A` / `,` | My tasks, inbox, board, list, sprints, archive, settings |
| `?` | All shortcuts |

## Development

```bash
npm run dev          # API on :3000 with auto-reload + Vite on :5173
npm run typecheck
npm test             # unit + API tests (node:test)
npm run test:e2e     # end-to-end tests in Chromium (Playwright)
```

Project layout:

```
server/        Hono API, SQLite schema & migrations, auth, realtime hub, demo seed
shared/        Types and constants used by both sides
src/           Preact client
  store/       In-memory data (signals), optimistic actions, SSE sync
  lib/         Router, hotkeys, i18n, markdown, drag & drop, view logic
  components/  Board, list, task panel, pickers, command menu, dialogs…
  pages/       Project views, sprints, inbox, my tasks, settings, auth
tests/         unit/, api/, e2e/
```

See [docs/DESIGN.md](docs/DESIGN.md) for the reasoning behind the architecture and the products that inspired it, and [docs/PLAN.md](docs/PLAN.md) for the implementation plan and roadmap.

## License

[MIT](LICENSE)
