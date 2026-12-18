# DIRECTIVE.md — file-manager v0.4.0

## 1. Goal & User Story

The `file-manager` plugin gives the dashboard a Windows-11-style file explorer
over this desktop's filesystem: the user opens the **Fichiers** tab and can
browse, organize (cut/copy/paste/rename/delete/drag-and-drop), import files
from their computer, download files, and preview common types (images, video,
audio, PDF, text/code) by extension.

**This revision (v0.4.0)** adopts the new file-extension API so files flow
between apps by extension:

- **Receive for visualization (`dashboard.fileHandlers`, mode `open`)** — the
  plugin registers its viewer for every extension it can preview. When a file
  with a declared extension is opened from another app (Media, chat, another
  plugin), "Ouvrir dans Fichiers" hands a resource copy to this plugin and the
  existing viewer window previews it. No workspace write is involved.
- **Share a copy out (`dashboard.resources: ["share"]`)** — a new **Partager**
  toolbar button and "Partager une copie" context-menu item send a copy of the
  selected workspace file to the dashboard's share flow, so any app that
  registered the same extension can visualize it.

The user request was "update the plugin for the new file extension API — other
apps can visualize by extensions". Both directions (receive-to-preview,
share-to-others) are that API; everything else stays at v0.3.0 parity.

## 2. Clarified Decisions & Scope

Decisions taken (the request named the API; the product split below follows
the docs' two halves and needs no new user-facing settings):

- `mode: "open"` only — no `send` handlers. The ask is visualization;
  importing from other apps already exists via OS drag-and-drop and the
  Importer button. A later revision can add `send` if the user wants it.
- One command, `open-file`, targeting the `files` app tab (thread-independent,
  as file handlers require). All seven handler entries reference it.
- Handlers mirror the viewer's extension lists exactly (see §4) — an extension
  is registered if and only if the viewer can already preview it; nothing new
  to preview, nothing declared that would render "no preview available".
- Shared-out copies are read through the existing `api/download` route and
  capped client-side at the dashboard's 25 MiB share limit with a localized
  toast. Incoming resources larger than the server's upload cap are refused
  with a toast, never rendered.
- Zero server changes: open-mode resources arrive as in-memory bytes through
  the client `openbot.onInput` bridge; share fetches an existing route. The
  v0.3.0 route table, auth model and error strings are untouched.
- Version bumped to `0.4.0`; `compatibility.minApiVersion` stays `"1.1.0"`;
  config, tour, tourTargets and tab are unchanged.

**Out of Scope:** `send` mode handlers, `pickFile`/`pickFolder` resources,
`openbot.resources.drag` drag-out support, editing inside the preview, new
server routes, new tabs, database, cron, tools, personas, vault keys. No UI
redesign beyond the one new toolbar button and one context-menu item.

## 3. Chosen Shape & Surfaces

Shape: unchanged — the existing app page (`kind: "app"` tab `files`) grows the
new client-side capability. Surfaces touched:

- `dashboard.commands[]`: one entry `{ id: "open-file", title: "Ouvrir dans
  Fichiers", tab: "files" }`.
- `dashboard.fileHandlers[]` (7 entries, all `{ command: "open-file", mode:
  "open" }`): images (9 ext), video (5), audio (8), pdf (1), text-docs (15),
  code-web (16), code-sys (11) — 65 distinct lowercase extensions, each group
  ≤16, matching the viewer's `kindOf` lists plus the bare-name text files are
  not expressible as extensions and stay undeclared.
- `dashboard.resources`: `["share"]`.
- `configs[]`, `tabs[]`, `tours[]`, `tourTargets[]`, `pages`: unchanged.

## 4. Architecture, Navigation Map & File Plan

Files (repo root): `open-bot.plugin.json` (updated), `DIRECTIVE.md` (this
file, NOT in `files[]`), `server/server.ts` (UNCHANGED), `server/viewer.ts`
(refactored), `server/app.ts` (extended), `server/index.html` (one button),
`server/styles.css` + `tour.json` + `paths.test.ts` + `server.test.ts`
(unchanged), `smoke.test.ts` (extended), `README.md` (updated), `CONFIG.md`,
`tsconfig.json` (kept out of `files[]`).

`server/viewer.ts` refactor (no behavior change for workspace files):

- New exported type `ViewerSpec = { rel: string; name: string } | { name:
  string; bytes: ArrayBuffer | Uint8Array; mime?: string }`; `openViewer(spec,
  lang, host)` replaces the positional `(rel, name, …)` signature.
- Bytes sources render through `URL.createObjectURL(new Blob([bytes], {type:
  mime}))` for image/video/audio/pdf; the blob mime is always derived from the
  file's extension via a small map — never from the mime a sharing app reports
  (defense in depth: a `*.pdf` claiming `text/html` cannot become an
  origin-inheriting HTML document). The preview iframe carries a `sandbox`
  attribute (no scripts, no same-origin) for byte and workspace sources alike.
  Object URLs are revoked when the modal closes (wired via
  `showModal(win, onClose)` — fires on every close path, Esc included).
- Bytes text previews decode client-side (`TextDecoder`, non-fatal) up to a
  2,000,000-byte cap mirroring the server's `MAX_TEXT`, with the existing
  truncated note beyond it.
- Bytes download button builds a transient blob URL with `download=<name>`,
  revoked on a 30 s timer, independent of the modal close revokes.
- `kindOf`, `fmtSize`, all class names, all fr/en strings: unchanged.

`server/app.ts` additions:

- `Window.openbot` typing grows `onInput?` and `resources?: { share? }`
  (feature-checked everywhere; the preview embed has no bridge).
- At the very start of `boot()`, register `openbot.onInput`: validate each
  input (`kind === "resource"`, non-empty string `name`, bytes is
  `ArrayBuffer`/`Uint8Array`), queue valid ones, drain only once the app is
  ready (info loaded, first listing rendered). Drain refuses any resource
  larger than the server-reported `maxUpload` with a localized toast, strips
  path segments from the display name, and opens the viewer with the bytes
  spec. One input at a time; no retry, no polling.
- `shareSel()` (toolbar button `btn-share` + context-menu item, files only,
  exactly one file selected — the context menu hides the item for
  multi-selections and the toolbar follows the same enablement rule as
  Télécharger): feature-check `openbot.resources.share`; fetch `api/download`
  for the selected file; cap at 25 MiB with a toast; call
  `share({ name, mime, bytes })`; success toast, calm failure toast (covers
  cancellation, review expiry, missing bridge, unavailable targets). Never
  throws into an unhandled rejection. The viewer's download callback is wired
  as `(rel, name) => downloadRel(rel, name)` so it always downloads the file
  being viewed, independent of the current selection.
- Localization: new fr/en strings (`share`, `shareCopy`, `shared`,
  `shareFailed`, `shareTooBig`, `sharedTooBig`) and one new stroke icon
  `share`. Navigation map unchanged: all fetches stay relative `api/…`.

`server/index.html`: one new toolbar button after Télécharger —
`<button class="cmdbtn" id="btn-share" data-t="share">` with icon + label. It
intentionally carries **no** `data-ob-tour` attribute, so the tour, the
`tourTargets[]` list and their smoke consistency checks are untouched.

`smoke.test.ts` additions: the manifest declares the command (title non-empty,
target `files`), every handler references the declared command, `mode:
"open"`, ≤16 extensions per group, `^\.[a-z0-9]{1,16}$`-valid, unique across
all groups, and every declared extension maps to a non-binary `kindOf` (the
viewer really previews what the manifest promises); `dashboard.resources` is
exactly `["share"]`.

Navigation Map (in-dashboard): unchanged — single tab `app:files`, client-state
navigation only, relative fetches everywhere.

## 5. User Experience, Responsiveness & States

Everything from v0.3.0 is preserved: Windows-11 look (CSS variables, dark-mode
override, system-ui), loading/empty/error states, localized toasts, upload
progress, in-page dialogs, guarded `localStorage`, drag-and-drop overlay,
keyboard support. New states:

- **Incoming file (open with Fichiers):** the viewer window opens with the
  file's name; oversized hand-offs show one localized toast and no modal;
  malformed or invalid payloads are dropped silently — no modal, no error
  noise. If the tab was already open, the viewer opens on top; if not, the
  queued resource is consumed right after first render.
- **Share:** while reading the file nothing changes (local fetch, fast);
  success shows "Copie partagée"; a refused/oversized/cancelled share shows
  one calm toast. The Partager button is disabled unless exactly one file is
  selected; folders never share.
- Anti-loop: `onInput` is registered once, resources are drained once; the
  share path performs a single fetch per click; no polling, no reloads.
- Responsiveness: at ≤640px the command bar wraps to a second row (`height:
  auto`, `flex-wrap: wrap`, the search field flexes to the remaining width)
  instead of overflowing — desktop, split-pane (~400px) and mobile (390×844)
  stay overflow-free — verified in the live gates.

## 6. Guided Tour Plan (kind: "app" tab — REQUIRED)

Unchanged from v0.3.0 and still shipped: `tour.json` (`id: "fm-tour"`,
`version: 1`, bilingual `{en, fr}`, `trigger: "first-open"`) with its six
steps on the existing `data-ob-tour` controls, the `tourTargets[]` list, and
the status-bar replay button. The new Partager control deliberately has no
`data-ob-tour` attribute, so tour/tourTargets/HTML consistency stays exactly
as validated; no opt-out is recorded.

## 7. Verification & Live Landing Plan

1. `smoke.test.ts`: all v0.3.0 checks (manifest well-formed, files[] present,
   framework contract via `verifyPluginServer`, owner-auth boundaries,
   bilingual tour + tourTargets consistency, replay control) **plus** the new
   file-extension API checks of §4.
2. `server.test.ts` + `paths.test.ts`: unchanged and expected green (server
   untouched).
3. Ladder: sandboxed `tsc --noEmit -p tsconfig.json` + `bun test`;
   `ob-plugin compat-test`; `ob-plugin test`; `ob-plugin validate`;
   `ob-plugin doctor` (local gates must be clean; repo/tag checks resolve at
   publish time).
4. Live gates with `ob-plugin dev`: clean landing + settle (zero console
   errors, zero unexpected 4xx/5xx, zero request/loop warnings); full
   navigation clicks; desktop + mobile + split-pane zero-overflow with
   light/dark captures; every `data-ob-tour` target still matches exactly one
   visible element; the new button renders, enables with a single selected
   file and stays disabled otherwise.
5. Install locally (`ob-plugin install --path`), then installed-server checks
   (`/healthz`, `compat-test` on the installed payload) and a stress pass
   covering: share of a small image and a large-than-25 MiB file, an incoming
   open hand-off (preview renders, no workspace write), invalid resource
   payloads ignored, and repeat operations without state corruption.
6. Publish `0.4.0` after the council and stress test pass.

## 8. Privacy & Safety Constraints

Zero secrets, zero API keys, zero personal information in any file (source,
tour, tests, docs, this directive). Incoming resources stay in memory —
open-mode hand-offs never touch the filesystem; the only write paths remain
the v0.3.0 owner-only routes. Share-out reads a workspace file the owner
already sees and hands it to the dashboard's own share flow (the person picks
the destination app); no new endpoint, no public surface, everything stays on
this desktop. Placeholders only in examples.
