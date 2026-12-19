# DIRECTIVE.md — file-manager v0.6.1

## 1. Goal & User Story

The `file-manager` plugin gives the dashboard a Windows-11-style file explorer
over this desktop's filesystem: the user opens the **Fichiers** tab and can
browse, organize, import, download, and preview files by extension. v0.4.0
adopted the file-extension API (open handlers + share a copy).

**Revision v0.5.0 (shipped):** completes the Windows 11 opening experience:

- An **"Ouvrir avec ›" context submenu** on files — like Windows 11: the app
  list ("Visualisateur intégré", then compatible apps) plus **"Choisir une
  autre application…"**, which opens the picker. Choosing an app opens the
  file with it once.
- A **Windows-11-style picker dialog** — "Comment voulez-vous ouvrir ce
  fichier ?" — with a radio app list, **Toujours** and **Une seule fois**
  buttons, and **"Ne plus utiliser par défaut"** when a default exists.
- **Per-extension defaults stored in the plugin's synced database** — every
  file with that extension then opens with the default app on every device
  that uses open-bot (the dashboard mirrors this database on each of them).
- Open routing: double-click / Enter / "Ouvrir" consults the default; the
  built-in viewer is the implicit default for previewable extensions.

**This revision (v0.5.1)** closes the loop the user actually hit: "the plugin
can't find the .zip reader". The companion **archive-viewer** plugin now
registers as the dashboard's archive reader (`fileHandlers` + a synced
Open-with/Send-to destination), so the platform share dialog lists
**Archives** for `.zip`/`.tar`/… files. Inside File Manager, the missing
piece was the hand-off gesture: double-clicking a file the built-in viewer
cannot preview (archives, `.7z`, disk images…) silently fell through to the
viewer's bare download offer. v0.5.1 intercepts that case: the open action
shows the Windows-analog **"no built-in app" dialog** — file name, one-line
explanation, and three actions: **"Partager vers une application…"**
(the existing `openbot.resources.share` flow, which now offers Archives),
**"Télécharger"** and **"Annuler"**. No undocumented registry calls: the
hand-off uses only the shipped share resource, exactly like the context
menu's "Partager une copie".

**This revision (v0.6.0)** adopts the now-documented `openbot.apps`
hand-off API (plugin-creator `apps-handoff.md` + the `intent` skill),
closing the platform gap that shaped v0.5.0:

- **Discovery** — `openbot.apps.list({ extension })` enumerates installed
  apps that handle an extension (the host merges `fileHandlers` into the
  registry), sorted with the user's preferred app first. The v0.5.0
  "registry not visible to plugins" limitation is gone.
- **Direct open** — `openbot.apps.open({ app, params: { file: "filepath:<abs>"
  } })` opens the receiving app in a split pane with the file (host-verifies
  the path first); when the target is already open it delivers live via
  `apps.onOpen` (`status: "already_open"`, no reload).
- **Inline preview** — `openbot.apps.render(container, { app, params })`
  embeds the receiving app in an iframe inside Fichiers; it reuses an
  already-open split pane instead (`already_open`) and `handle.destroy()`
  cleans up on close.

The user experience: double-clicking a file the built-in viewer cannot
preview now shows an **archive preview modal** embedding the compatible app
(default: Archives) on the file itself, with **"Ouvrir en panneau"** to pop
it into a split pane; the v0.5.1 no-app dialog (share/download) remains the
fallback when no app handles the type. The "Ouvrir avec ›" submenu and the
picker now list the really discovered apps, and a stored default whose
target is a `"plugin:tab"` id is invoked directly with `apps.open` (the
Windows default-app behavior v0.5.0 designed for). Server change: one line
— `GET /api/list` now returns the absolute `root` so the client can build
host-verified `filepath:` references.

**This revision (v0.6.1)** is a repackaging release only: version bump, no
code change. The marketplace's archive/manifest binding for v0.6.0 came out
inconsistent (install refused with a 409 manifest mismatch despite a passing
review; filed upstream via ob-improve), so v0.6.1 reissues the exact
approved v0.6.0 code under a fresh tag.

**Platform gap (verified, filed via ob-improve):** third-party apps cannot be
enumerated or invoked from a plugin today — the host's handler registry
(`/api/plugins/conflicts` / `overrides`) refuses page credentials (401
verified on this desktop) and no documented client bridge lists handlers for
an extension or delegates a resource to another app's declared handler
(`openbot.apps` intents are undocumented; every intent answers "Unsupported in
the local simulator"). The v0.5.0 app list therefore ships with the built-in
viewer; the storage, dialog, submenu and routing are complete and targets are
stored as `plugin:command` strings, so third-party apps appear in the list
automatically once the platform exposes the registry. The improvement is filed
upstream; no undocumented API is called.

## 2. Clarified Decisions & Scope

Decisions taken (the request maps one-to-one onto existing surfaces; no user
fork):

- Defaults live in **`dashboard.database`** — the plugin synced SQLite (a
  write from any frame replicates to every copy; backups include it). This is
  the platform's cross-device database, exactly as the user described. The
  host-level override store was rejected because plugins cannot authenticate
  to it (verified 401) and its semantics are agent-managed.
- Windows 11 semantics, faithfully: double-click uses the default; the
  built-in viewer is the implicit default for previewable extensions (no
  dialog for those unless the user chooses "Choisir une autre application…");
  "Ouvrir avec" submenu choice opens once; the picker's **Toujours** persists,
  **Une seule fois** does not; a stored default survives until "Ne plus
  utiliser par défaut".
- Non-previewable (binary) files keep today's download-offer window —
  Windows's "no app can open this" analog.
- The synced database is read with `openbot.db` and feature-checked everywhere;
  without the bridge (preview embed) the picker still works for the session
  with in-memory defaults — clear degradation, never a silent no-op.
- Zero server changes: defaults are read/written by the browser frame; the
  v0.4.0 route table, auth model, handlers, share and resources are untouched.
- Version `0.5.0`; `minApiVersion` stays `1.1.0`.

**v0.5.1 decisions (the request — "make zips open in Archives" — is clear;
no user fork):**

- The interception condition is purely client-side and reuses the shipped
  viewer classifier: `kindOf(name) === "binary"` (the built-in viewer has no
  inline preview for that extension) AND no stored default target for the
  extension. Previewable extensions and stored defaults keep the exact
  v0.5.0 routing.
- The dialog's share action calls the same one-shot share path as the
  context menu (`openbot.resources.share` with a ≤ 25 MiB copy fetched from
  `api/download`), refactored into one `shareFile(name)` helper used by both
  — no duplicated share logic, no new server routes, no new permissions.
- Download and Cancel reuse the existing strings/actions; the two new
  strings (`noBuiltInApp`, `shareToApp`) are bilingual.
- The "Ouvrir avec ›" submenu, the picker, the synced defaults and the
  v0.4.0 share/hand-off behavior are untouched ("Partager une copie" already
  covers the context-menu path).
- Version `0.5.1`; `minApiVersion` stays `1.1.0`.

**v0.6.0 decisions (the user approved "real Open-with + inline preview";
the design follows the documented API cards):**

- Discovery is user-action-driven: `apps.list` runs when a binary file is
  opened or its context menu/picker needs the list, cached per extension in
  session state (`S.appCache`), self-excluded (`pluginId === "file-manager"`
  dropped). No polling, no background refresh, no calls without a feature
  check (`openbot.supports("apps.list" | "apps.open" | "apps.render")`).
- Absolute `filepath:` refs are built from the new `root` field of
  `GET /api/list` (cached in `S.rootAbs` on first load): `filepath:` +
  root + "/" + relPath(name), POSIX-normalized. Missing/empty root → the
  hand-off features degrade to the v0.5.1 dialog (share/download).
- **Binary open flow** (`openEntry`, no stored default):
  `apps.list` → receivers found → `openArchivePreview(name, fileRef, apps)`
  modal (`.dialog preview-modal` on the existing modal pattern): a container
  element hosts `apps.render` of the FIRST descriptor; on `already_open`
  the container is hidden and a localized note says the file is shown in
  the open pane; footer = "Ouvrir en panneau" (`apps.open` split, same
  first app; hidden when `apps.open` unsupported) + Fermer;
  `handle.destroy()` on close. Zero receivers → the v0.5.1 no-app dialog
  unchanged. The modal body is untrusted-input-safe: only the host-verified
  `filepath:` string crosses the bridge, nothing is injected into DOM HTML.
- **Stored defaults become invocable**: a stored target that is not
  `"builtin"` is treated as a `"plugin:tab"` id and opened with
  `apps.open({ app: target, params })`; on typed error (unavailable/refused)
  the picker opens with the existing calm note — never a dead click.
- **appsFor(ext) gains real apps**: cached descriptors (label = title,
  available) are prepended to the list; the picker's "Une seule fois"/
  "Toujours" on a real app uses `apps.open` and stores the `"plugin:tab"`
  id as before. The submenu/picker structure, tour targets and v0.4.0
  share behavior are untouched.
- Anti-loop: `apps.render`/`apps.open`/`handle.update` are only called from
  explicit user actions, never from `apps.onOpen`/`onContext` listeners;
  the preview modal keeps ONE active handle (`S.embedHandle`), destroyed on
  close and before re-render.
- Manifest: version `0.6.0` only — the `apps.*` bridges are host
  capabilities, feature-checked at runtime, no new permissions.
- Out of scope (v0.6.0): intents (`data.*`) — `apps.open/render` covers the
  file hand-off without consent-dialog round-trips; sending data back to
  Fichiers from other apps stays on the existing resource path.

**Out of Scope:** invoking third-party apps (platform bridge — filed
upstream), host-registry integration, per-file (vs per-extension) overrides,
"Rechercher une application" store flow, editing the v0.4.0 share/hand-off
behavior, new server routes, new tabs, cron, tools, personas, vault keys. No
tour changes (no new `data-ob-tour` attributes; the six steps and
tourTargets stay exactly as validated).

## 3. Chosen Shape & Surfaces

Shape: unchanged app page; the explorer UI grows the Windows 11 opening
experience. Surfaces touched:

- `dashboard.database`: one table
  `file_defaults { ext TEXT PRIMARY KEY, target TEXT NOT NULL, updated_at
  INTEGER }` — `target` is `"builtin"` or a future `"plugin:command"`.
  Adding a table to a plugin without one is the documented forward migration.
- `server/index.html` + `server/app.ts` + `server/styles.css`: the submenu, the
  picker dialog, and the open routing (client-only).
- `configs[]`, `tabs[]`, `tours[]`, `tourTargets[]`, `commands`,
  `fileHandlers`, `resources`, `pages`: unchanged.

## 4. Architecture, Navigation Map & File Plan

Files (repo root): `open-bot.plugin.json` (version bump only),
`DIRECTIVE.md` (this file, NOT in `files[]`), `server/app.ts` (extended),
`smoke.test.ts` (extended); `server/viewer.ts`, `server/index.html`,
`server/styles.css`, `server/server.ts`, `tour.json`, `paths.test.ts`,
`server.test.ts`, `README.md`, `CONFIG.md`, `tsconfig.json` (unchanged —
the dialog reuses the existing `.dialog` styles like every other modal).

`server/app.ts` additions (v0.5.1):

- **Strings** — `noBuiltInApp` ("Aucune application intégrée n'ouvre ce type
  de fichier." / "No built-in app opens this file type."), `shareToApp`
  ("Partager vers une application…" / "Share to another app…").
- **`shareFile(name)`** — the body of the former `shareSel` (fetch
  `api/download`, cap check, `openbot.resources.share`, existing toasts);
  `shareSel` becomes a one-line wrapper over it.
- **`openNoAppDialog(name)`** — in-page modal on the existing `.dialog`
  pattern (textContent-only, `showModal`, Esc/overlay cancel): title = file
  name, body = `noBuiltInApp`, footer = "Partager vers une application…"
  (primary → close then `void shareFile(name)`), "Télécharger" (→
  `downloadRel`), "Annuler".
- **Open routing** — `openEntry` on a file with `kindOf(name) === "binary"`
  and no stored default opens `openNoAppDialog` instead of the viewer's
  bare download offer; every other path is byte-for-byte the v0.5.0 flow.

v0.6.0 file delta: `open-bot.plugin.json` (version), `server/server.ts`
(one field: `GET /api/list` returns `root: rootFor(ctx)` alongside
`ok/path/entries/truncated` — same route, same auth), `server/app.ts`
(hand-off client), `smoke.test.ts` (extended). All other files unchanged.

`server/app.ts` additions:

- **Defaults store** — `defaultsFor(ext)`: `SELECT target FROM file_defaults
  WHERE ext = ?` via `openbot.db.get` (feature-checked), cached in
  `S.defaults`; cache invalidated in `openbot.db.onChange` (invalidation only —
  no writes or navigation in the listener). Writes via `INSERT OR REPLACE INTO
  file_defaults (ext, target, updated_at) VALUES (?,?,?)` and cleared with
  `DELETE FROM file_defaults WHERE ext = ?`; without `openbot.db` a session
  `Map` backs the same functions. All SQL is on the one declared table.
- **Open routing** — `openEntry(file)`: default target = stored default, else
  implicit `"builtin"` for previewable kinds. `"builtin"` → the existing
  viewer; a stored `"plugin:command"` target that the platform cannot resolve
  yet → the picker opens with a calm "application indisponible" note (Windows
  "app missing" analog) — never a dead click.
- **Picker dialog** (in-page modal, existing `showModal`) — title = file name,
  heading "Comment voulez-vous ouvrir ce fichier ?" / "How do you want to open
  this file?", radio list of apps ("Visualisateur intégré" first, labelled
  "Par défaut" when it is the stored default; one row per registered app),
  buttons **Toujours** (upsert default + localized confirmation toast) /
  **Une seule fois** (open without storing) / **Annuler**; when a stored
  default exists for the extension, a **"Ne plus utiliser par défaut"** text
  button deletes it (and re-renders the list). Esc and overlay click cancel.
- **Context submenu** — `ctxForEntry` gains `"Ouvrir avec ›"` for files,
  rendered as a Windows-style flyout anchored to the item row (flips side near
  screen edges like the existing menu): "Visualisateur intégré", one row per
  app, separator, "Choisir une autre application…". Submenu choice = open
  once. Outer click / Esc / navigation closes it; only one flyout at a time.
- **Localization** — new fr/en strings only (`openWith`, `openWithPicker`,
  `always`, `justOnce`, `chooseAnotherApp`, `builtinViewer`, `defaultBadge`,
  `clearDefault`, `defaultSetToast`, `appUnavailable`); all other strings,
  icons and classes unchanged.

`server/styles.css`: `.ctx-row.has-sub` arrow state, `.ctx-sub` flyout
(same surface/border/radius tokens), and `.picker` dialog styles (radio rows,
default badge, muted footer button) — CSS variables only, dark-mode via the
existing tokens.

Navigation Map (in-dashboard): unchanged — single tab `app:files`, client-state
navigation only, relative fetches everywhere; the picker and flyout are
overlays, no routes.

## 5. User Experience, Responsiveness & States

Everything from v0.4.0 is preserved. New states:

- **Double-click a file** — opens with its default (built-in viewer unless a
  synced default says otherwise). No dialog for the common path.
- **Ouvrir avec › (context submenu)** — flyout next to the pointer row;
  "Visualisateur intégré" opens once in the viewer; "Choisir une autre
  application…" opens the picker. Works with keyboard Escape closing and does
  not trigger the document-level click-away of the parent menu while inside.
- **Picker** — Windows 11 look (same variables), radio rows, "Par défaut"
  badge, Toujours / Une seule fois / Annuler, "Ne plus utiliser par défaut"
  only when a default exists. Persisting shows one localized toast.
- **Bridge missing** (preview embed): defaults live in memory; picker and
  submenu still function for the session; one-time behaviors identical.
- **Anti-loop**: one `db.get` per open action with a cache; `onChange` only
  invalidates the cache; no polling, no reloads, no writes without an explicit
  Toujours / clear click.
- **No-app dialog (v0.5.1)**: one dialog per open action of a non-previewable
  file; its share button runs the same single-shot share as the context menu
  (bounded 25 MiB fetch → `resources.share`, one toast on result). No
  auto-retry, no listeners, no background work.
- **Archive preview modal (v0.6.0)**: the embedded app renders inside the
  modal container; `already_open` collapses to a localized note (the file
  lives in the open split pane). Closing destroys the embed handle exactly
  once. Modal is keyboard-escapable like every other dialog, and the split
  button follows `apps.open` support. In-app strings for the two new
  actions (`openInPane`, `shownInPane`) are bilingual.
- Responsiveness: the flyout and dialog position within viewport bounds
  (existing clamp math); desktop, split-pane (~400px) and mobile (390×844)
  stay overflow-free — verified live.

## 6. Guided Tour Plan (kind: "app" tab — REQUIRED)

Unchanged from v0.4.0 and still shipped: `tour.json` (`id: "fm-tour"`,
bilingual, `trigger: "first-open"`) with its six steps on the existing
`data-ob-tour` controls, the `tourTargets[]` list, and the replay button. The
new submenu and dialog intentionally carry no `data-ob-tour` attributes, so
tour/tourTargets/HTML consistency stays exactly as validated; no opt-out is
recorded.

## 7. Verification & Live Landing Plan

1. `smoke.test.ts`: all v0.4.0 checks **plus** — the manifest declares the
   synced database with exactly the `file_defaults` table (text primary key
   `ext`, `target` text not-null, `updated_at` integer); `app.ts` ships the
   picker (`always`/`justOnce` buttons), the submenu (`chooseAnotherApp`),
   upsert/clear SQL on the declared table only, `db` feature-checks with an
   in-memory fallback, and the open routing consults the stored default.
   v0.5.1 adds: `openEntry` routes `kindOf === "binary"` files (no stored
   default) to the no-app dialog carrying `noBuiltInApp` +
   `shareToApp` + a download action; `shareFile` is the single share
   implementation shared by the context menu and the dialog; both new
   strings are bilingual.
   v0.6.0 adds: `GET /api/list` returns the absolute `root` (auth
   unchanged); discovery is cached and self-excluding with feature checks
   before every `apps.list/open/render` call; `filepath:` refs build from
   the cached root; the preview modal keeps ONE embed handle destroyed on
   close (and immediately on `already_open`); a stored `plugin:tab` default
   opens with `apps.open`; file-manager never subscribes to `apps.onOpen`
   (caller only); `openInPane`/`shownInPane` are bilingual; the smoke test
   pins all of the above in source.
2. `server.test.ts` + `paths.test.ts`: unchanged and green (server untouched).
3. Ladder: sandboxed `tsc --noEmit` + `bun test`; `ob-plugin compat-test`;
   `ob-plugin test`; `ob-plugin validate`; `ob-plugin doctor` (local gates
   clean; repo/tag resolve at publish).
4. Live gates with `ob-plugin dev`: clean landing + settle (zero console
   errors, zero unexpected 4xx/5xx, zero loops); navigation clicks; desktop +
   mobile + split-pane zero-overflow with light/dark captures; tour targets
   still exactly one visible element each; **new-feature clicks**: open the
   submenu from a file's context menu, open the picker, pick "Toujours" on a
   test extension and confirm the toast + the row in the synced database
   (read back via the frame's `openbot.db`), reload the frame and confirm the
   default survives (synced copy), "Ne plus utiliser par défaut" clears it,
   and double-click still opens the viewer; negative auth (`public`,
   `expired`) stays calm.
5. Install locally, installed-server checks (`/healthz`, tab HTML, auth
   boundaries, `compat-test`), then a stress pass: repeated picker runs on the
   same extension (upsert, no duplicate rows), clear-then-set cycles, hostile
   extension strings via the dialog path, bridge-absent degradation, and the
   v0.4.0 share/hand-off regression spot-checks.
6. Publish `0.5.0` after council and stress pass.

## 8. Privacy & Safety Constraints

Zero secrets, zero API keys, zero personal information in any file. The synced
table stores extension strings and app target slugs only — never file names,
paths or content; write paths remain the v0.4.0 owner-only routes; the
database is the user's own plugin database on their account. Everything stays
on this desktop (plus the user's own open-bot sync). Placeholders only in
examples.
