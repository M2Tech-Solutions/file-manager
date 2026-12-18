# DIRECTIVE.md — file-manager v0.3.0

## 1. Goal & User Story

The `file-manager` plugin gives the dashboard a Windows-11-style file explorer
over this desktop's filesystem: the user opens the **Fichiers** tab and can
browse, organize (cut/copy/paste/rename/delete/drag-and-drop), import files
from their computer, download files, and preview common types (images, video,
audio, PDF, text/code) by extension.

**This revision (v0.3.0)** migrates the page server from raw `Bun.serve` to the
host-provided `@open-bot/plugin-server` framework (the user's explicit request:
"update the plugin to use the open-bot framework") and prepares the plugin for
marketplace publication. **No user-facing behavior changes** — feature parity
with v0.2.1 is the acceptance bar.

## 2. Clarified Decisions & Scope

Decisions taken (request was unambiguous; no product forks):

- Migrate to `@open-bot/plugin-server` (`definePluginServer` + `servePlugin` +
  hermetic `selfTest`), declare `compatibility.minApiVersion: "1.1.0"`.
- Keep every v0.2.1 feature, route, response shape and error string identical —
  the browser app (`app.ts`, `viewer.ts`, `styles.css`, `index.html`) and the
  guided tour are unchanged except where the framework requires it.
- All routes are owner-only (framework default `"owner"`). The old
  page-token-reachable `/api/ping` + `/api/info` convenience is dropped: a page
  token alone never touches the server (least privilege; the dashboard proxy
  always injects the owner token for the user).
- Root resolution unchanged: explicit `FILE_MANAGER_ROOT` env override (tests)
  wins, then `settings.root` from the plugin config (read fresh per request via
  `ctx.config.read()`), then `/home/agent/workspace`. Candidates may not be the
  filesystem root or the home directory.
- `repo` manifest field set to the real GitHub repository
  (`M2Tech-Solutions/file-manager`); version bumped to `0.3.0`.

**Out of Scope:** multi-root workspaces, file editing inside the preview,
search across subfolders, sharing/permissions, any new API route, any new
manifest surface (no new tabs, tools, cron, personas, vault keys). No UI
redesign. No database (`dashboard.database` stays out — the filesystem is the
store).

## 3. Chosen Shape & Surfaces

Shape: **app page** (`kind: "app"` dashboard tab) with a page server — the
explorer needs a real UI and filesystem APIs; a lighter shape cannot deliver it.
Surfaces:

- `dashboard.pages` entry `server.ts` + UI `server/index.html`.
- `dashboard.tabs`: one `kind: "app"` tab `files` titled "Fichiers".
- `dashboard.tours`: bilingual guided tour `fm-tour` (`tour.json`,
  `trigger: "first-open"`) + `dashboard.tourTargets[]` describing each control.
- `configs[]`: single string setting `root` (default `/home/agent/workspace`).
- No vault keys, no permissions beyond defaults, no setup commands, no cron,
  no skills, no personas, no MCP.

## 4. Architecture, Navigation Map & File Plan

Files (repo root): `open-bot.plugin.json` (updated), `DIRECTIVE.md` (this
file, NOT in `files[]`), `tsconfig.json` (NEW, repo-root, kept out of
`files[]`, strict, paths → `/opt/open-bot/node_modules/@open-bot/plugin-server`),
`server/server.ts` (migrated), `server/index.html` + `server/app.ts` +
`server/viewer.ts` + `server/styles.css` (unchanged), `tour.json` (unchanged),
`smoke.test.ts` (reworked), `server.test.ts` (reworked), `paths.test.ts`
(unchanged), `README.md`, `CONFIG.md`.

`server/server.ts` structure:

- Exact bare import: `import { definePluginServer, HttpError, servePlugin } from "@open-bot/plugin-server"`.
- Exported pure helpers (unchanged, imported by `paths.test.ts`):
  `ROOT_FALLBACK`, `MAX_LIST`, `MAX_TEXT`, `MAX_UPLOAD`, `sanitizeName`,
  `safeJoin`, `resolveUnder`, `uniqueName`, `pickRoot`.
- `export const app = definePluginServer({ ... })`; `if (import.meta.main) await servePlugin(app)`.
  No secondary listener, no synthetic env in production code, no env mutation.
- `ui: { routes: ["/"], html: () => import("./index.html") }` — the framework
  handles the frozen `OPEN_BOT_PAGE_UI` branch, `development: false`, port from
  `OPEN_BOT_PAGE_PORT`, all-interface binding, CORS, `/healthz`, auth
  (constant-time token checks, `401` anonymous / `403` page-only on owner
  routes), and secret scrubbing.
- Routes (all default `"owner"` auth; every filesystem operation stays
  owner-only):

| Route | Behavior |
| --- | --- |
| `GET /api/ping` | `{pong}` liveness |
| `GET /api/info` | `{ok, lang, root, maxUpload, maxText}` — `lang` from `ctx.lang` (`en` prefix → en, else fr); `root` is the basename of the resolved root |
| `GET /api/list` | sorted entries (`name, dir, size, mtime`), `MAX_LIST` cap + `truncated` flag |
| `GET /api/read` | text file content, `MAX_TEXT` cap + `truncated` flag |
| `GET /api/raw` | file bytes inline, `content-security-policy: sandbox`, nosniff |
| `GET /api/download` | file bytes as attachment |
| `POST /api/mkdir` | one sanitized name in one dir; `409` on collision |
| `POST /api/rename` | rename in place; refuses renaming the root; `409` on collision |
| `POST /api/delete` | recursive delete of a path list; refuses the root |
| `POST /api/transfer` | copy/move into a target dir; Windows-style collision names (" - Copie", " (1)"); refuses moving a dir into itself |
| `POST /api/upload` | multipart upload of a file list, `MAX_UPLOAD` per file, collision-safe names |

- Path safety: every client-supplied relative path goes through
  `resolveUnder` (symlink-realpath checked under the real root); every created
  name through `sanitizeName`. Errors keep the v0.2.1 strings the client
  maps to localized toasts (`path refused`, `not found`, `exists`,
  `invalid path or name`, …) via `HttpError`.
- Config: `ctx.config.read().settings.root` read fresh per request — never
  cached, no vault usage.
- selfTest(t) — hermetic (no filesystem reads, no network, no subprocesses):
  owner `200` on `/api/ping`, anonymous `401`, page-token `403` on owner
  routes, plus pure-helper traversal assertions.

Navigation Map (in-dashboard): single tab `app:files`; internal navigation is
client-state only — breadcrumbs, quick-access sidebar, back/forward/up
history, inline rename, rubber-band selection, context menus, view toggle.
No root-absolute navigation anywhere in `app.ts` (all fetches are relative
`api/…`).

## 5. User Experience, Responsiveness & States

Unchanged from v0.2.1: Windows-11 look (CSS variables with dark-mode override,
system-ui), loading ("Chargement…"), empty ("Ce dossier vide" / no-results),
error toasts (localized fr/en via the dashboard language header), upload
progress toast, delete confirmation dialog (in-page, never `window.confirm`),
guarded `localStorage`, drag-and-drop overlay, keyboard support
(Ctrl+X/C/V/A, F2, F5, Delete, arrows, Backspace, Enter, Esc).
Responsiveness: flexible grid/list layouts, toolbar wraps, sidebar collapses
cleanly at mobile (`390x844`) and narrow split-pane (~400px) widths with zero
horizontal overflow. Anti-loop safeguards: the client performs one `list`
request per navigation/render cycle, no retry loops on errors (single toast),
no polling, no `location.reload()`.

## 6. Guided Tour Plan (kind: "app" tab — REQUIRED)

`tour.json` (`id: "fm-tour"`, `version: 1`, shipped in `files[]` with
`exec: false`, referenced by `dashboard.tours[]` with `trigger: "first-open"`):
bilingual `{en, fr}` main title and per-step `title`/`description`; steps on
`page: "app:files"` targeting stable `data-ob-tour` controls — `pane.files`,
`pane.sidebar`, `toolbar.new-folder`, `toolbar.upload`, `toolbar.download`,
`address.search` — all observe-only or with a registered safe action; unique
step slugs. The manifest's `dashboard.tourTargets[]` documents **every**
`data-ob-tour` control the UI ships — the six tour steps plus `toolbar.rename`,
`address.crumbs` and `toolbar.view` — each with purpose/behavior/risk. An
in-app replay control (statusbar button `#btn-tour`, localized
"Revoir la visite / Replay tour", feature-checked
`window.openbot?.tours?.offer?.("fm-tour")`) lets the user relaunch the tour
after dismissal. No opt-out: the tour ships (no `DIRECTIVE.md` opt-out
recorded).

## 7. Verification & Live Landing Plan

1. `smoke.test.ts`: manifest well-formed; every `files[]` source exists; entry
   declared in `files[]`; `verifyPluginServer(app)` passes (framework contract
   + `selfTest`); harness auth boundaries (`401` anonymous, `403` page-only,
   `200` owner); bilingual tour assertions (id, `version >= 1`, `{en, fr}`
   title/descriptions, `page: "app:files"`, unique slugs, manifest refs);
   tour-step/tourTargets ↔ `data-ob-tour` consistency against `index.html`;
   the feature-checked replay control present in the shipped UI.
2. `server.test.ts` (zero-port harness, temp `FILE_MANAGER_ROOT`, env restored,
   temp dir asserted under `tmpdir()` before cleanup): listing, traversal
   refusal (`../..`, absolute, symlink escape via `paths.test.ts`), mkdir
   collision + pathy name, multipart upload + collision-safe names + traversal
   dir refusal, copy/move collision naming + move-into-itself refusal, read/
   raw/download headers, delete + root-delete refusal, language mapping.
3. `paths.test.ts` (unchanged): pure path-safety helpers.
4. Ladder: sandboxed `tsc --noEmit -p tsconfig.json` + `bun test`;
   `ob-plugin compat-test`; `ob-plugin test`; `ob-plugin validate`;
   `ob-plugin doctor` (repo/tag checks may fail until the GitHub push, all
   local gates must be clean).
5. Live gates with `ob-plugin dev`: clean landing + 3–5 s settle (zero console
   errors, zero unexpected 4xx/5xx, zero escaped requests/loop warnings);
   every navigation control clicked with real view transitions; negative auth
   (`public`, `expired`) shows calm errors without retry loops; desktop +
   mobile + split-pane zero-overflow with inspected light/dark captures; every
   `data-ob-tour` target matches exactly one visible element.
6. Install locally (`ob-plugin install --path`), then installed-server checks
   (`/healthz` 200, tab HTML without dev markers, `compat-test` on the
   installed payload) and a 3–5 case stress test (happy path, default config,
   hostile names, oversized/failed upload, repeat operations without state
   corruption).

## 8. Privacy & Safety Constraints

Zero secrets, zero API keys, zero personal information in any file (source,
tour, tests, docs, this directive). Everything stays on this desktop: the
server only touches paths inside the configured root (symlink-escape proof),
requires the owner token for every operation, and serves no public endpoint.
Tests run against throwaway temp directories outside 4740–4759 and restore the
environment. Placeholders only in examples.
