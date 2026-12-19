// Browser app: a Windows-11-style file explorer.
// Talks to the page server with relative fetches only ("api/…") — the
// dashboard proxies this page under /api/pages/<pluginId>/.

import { kindOf, openViewer, fmtSize } from "./viewer.ts"

/** The dashboard injects window.openbot on app pages; always feature-check. */
declare global {
  interface Window {
    openbot?: {
      tours?: {
        offer?: (id: string) => void
        simulate?: (id: string, stepId?: string) => void
      }
      onInput?: (listener: (input: unknown) => void) => (() => void) | void
      resources?: {
        share?: (file: { name: string; mime: string; bytes: ArrayBuffer | Uint8Array }) => Promise<unknown>
      }
      db?: {
        get(sql: string, params?: unknown[]): Promise<unknown>
        run(sql: string, params?: unknown[]): Promise<unknown>
        onChange(listener: () => void): (() => void) | void
      }
      /** Cross-plugin app hand-off (documented openbot.apps API). */
      system?: { info?: () => Promise<unknown> }
      supports?: (capability: string) => boolean
      context?: { embedded?: boolean; params?: Record<string, unknown> | null }
      apps?: {
        list?: (query: { extension?: string; format?: string }) => Promise<AppDescriptor[]>
        open?: (req: {
          app?: string
          path?: string
          params?: Record<string, unknown>
          extension?: string
          target?: string
        }) => Promise<{ status: string; title?: string }>
        render?: (
          container: HTMLElement,
          req: { app?: string; params?: Record<string, unknown> },
        ) => Promise<EmbedHandle>
      }
    }
  }
}

type AppDescriptor = {
  app?: string
  pluginId?: string
  tabId?: string
  title?: string
  pluginName?: string
}

type EmbedHandle = {
  status: string
  app?: string
  destroy(): void
  update(req: { params?: Record<string, unknown> | null }): Promise<void>
}

type Entry = { name: string; dir: boolean; size: number; mtime: number }
type Clip = { op: "copy" | "cut"; paths: string[] } | null

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T

const fmtSizeOf = (bytes: number) => fmtSize(bytes, S.lang)

const S = {
  cwd: "",
  entries: [] as Entry[],
  filtered: [] as Entry[],
  sel: new Set<string>(),
  clip: null as Clip,
  hidden: false,
  filter: "",
  view: "grid" as "grid" | "list",
  lang: "fr" as "fr" | "en",
  hist: [""] as string[],
  hi: 0,
  rootDirs: [] as string[],
  rootLabel: "workspace",
  rootAbs: "" as string,
  appCache: new Map<string, AppDescriptor[]>(),
  embedHandle: null as EmbedHandle | null,
  trunc: false,
  sortKey: "name" as "name" | "mtime" | "size",
  sortDir: 1 as 1 | -1,
  maxUpload: 100 * 1024 * 1024,
  defaults: new Map<string, string>(),
}

const store = {
  get(k: string): string | null {
    try {
      return localStorage.getItem(k)
    } catch {
      return null
    }
  },
  set(k: string, v: string) {
    try {
      localStorage.setItem(k, v)
    } catch {
      /* opaque-origin frame */
    }
  },
}

const L: Record<string, { fr: string; en: string }> = {
  appTitle: { fr: "Explorateur de fichiers", en: "File Explorer" },
  newFolder: { fr: "Nouveau dossier", en: "New folder" },
  cut: { fr: "Couper", en: "Cut" },
  copy: { fr: "Copier", en: "Copy" },
  paste: { fr: "Coller", en: "Paste" },
  rename: { fr: "Renommer", en: "Rename" },
  del: { fr: "Supprimer", en: "Delete" },
  download: { fr: "Télécharger", en: "Download" },
  upload: { fr: "Importer", en: "Upload" },
  search: { fr: "Rechercher", en: "Search" },
  items: { fr: "élément(s)", en: "item(s)" },
  selected: { fr: "sélectionné(s)", en: "selected" },
  empty: { fr: "Ce dossier est vide", en: "This folder is empty" },
  name: { fr: "Nom", en: "Name" },
  modified: { fr: "Modifié le", en: "Date modified" },
  size: { fr: "Taille", en: "Size" },
  type: { fr: "Type", en: "Type" },
  typeFolder: { fr: "Dossier", en: "Folder" },
  typeFile: { fr: "Fichier", en: "File" },
  confirmDel: { fr: "Supprimer définitivement ?", en: "Delete permanently?" },
  confirmDelHint: { fr: "Les éléments sélectionnés seront définitivement supprimés.", en: "The selected items will be permanently deleted." },
  errExists: { fr: "Un élément du même nom existe déjà.", en: "An item with this name already exists." },
  errPath: { fr: "Chemin refusé.", en: "Path refused." },
  errNotFound: { fr: "Élément introuvable.", en: "Item not found." },
  errInvalid: { fr: "Opération impossible.", en: "Operation failed." },
  noResults: { fr: "Aucun résultat pour « {q} »", en: "No results for “{q}”" },
  truncNote: { fr: "liste tronquée", en: "list truncated" },
  loading: { fr: "Chargement…", en: "Loading…" },
  nameField: { fr: "Nom :", en: "Name:" },
  create: { fr: "Créer", en: "Create" },
  save: { fr: "Enregistrer", en: "Save" },
  cancel: { fr: "Annuler", en: "Cancel" },
  open: { fr: "Ouvrir", en: "Open" },
  dropHere: { fr: "Déposez les fichiers pour les importer", en: "Drop files to upload" },
  uploading: { fr: "Import en cours…", en: "Uploading…" },
  uploaded: { fr: "Import terminé", en: "Upload complete" },
  importFailed: { fr: "Import : échec pour certains fichiers", en: "Upload: some files failed" },
  hiddenItems: { fr: "Éléments masqués", en: "Hidden items" },
  listView: { fr: "Affichage détaillé", en: "Details view" },
  gridView: { fr: "Affichage icônes", en: "Icons view" },
  selectAll: { fr: "Tout sélectionner", en: "Select all" },
  workspace: { fr: "Espace de travail", en: "Workspace" },
  home: { fr: "Accueil", en: "Home" },
  back: { fr: "Précédent", en: "Back" },
  fwd: { fr: "Suivant", en: "Forward" },
  updir: { fr: "Dossier parent", en: "Parent folder" },
  refresh: { fr: "Actualiser", en: "Refresh" },
  newFolderDefault: { fr: "Nouveau dossier", en: "New folder" },
  tour: { fr: "Revoir la visite", en: "Replay tour" },
  share: { fr: "Partager", en: "Share" },
  shareCopy: { fr: "Partager une copie", en: "Share a copy" },
  shared: { fr: "Copie partagée", en: "Copy shared" },
  shareFailed: { fr: "Partage annulé ou impossible.", en: "Sharing cancelled or unavailable." },
  shareTooBig: { fr: "Trop volumineux pour le partage (max 25 Mo).", en: "Too large to share (25 MB max)." },
  sharedTooBig: { fr: "Fichier trop volumineux pour l'aperçu.", en: "File too large to preview." },
  openWith: { fr: "Ouvrir avec", en: "Open with" },
  chooseAnotherApp: { fr: "Choisir une autre application…", en: "Choose another app…" },
  builtinViewer: { fr: "Visualisateur intégré", en: "Built-in viewer" },
  pickerHeading: { fr: "Comment voulez-vous ouvrir ce fichier ?", en: "How do you want to open this file?" },
  always: { fr: "Toujours", en: "Always" },
  justOnce: { fr: "Une seule fois", en: "Just once" },
  defaultBadge: { fr: "Par défaut", en: "Default" },
  clearDefault: { fr: "Ne plus utiliser par défaut", en: "Stop using as default" },
  defaultSetToast: { fr: "Les fichiers {ext} s'ouvriront avec {app}", en: "{ext} files will open with {app}" },
  appUnavailable: { fr: "Cette application n'est pas disponible ici pour l'instant.", en: "That app is not available here yet." },
  pickerNote: { fr: "L'application par défaut enregistrée n'est pas disponible ici.", en: "The saved default app is not available here." },
  noBuiltInApp: { fr: "Aucune application intégrée n'ouvre ce type de fichier.", en: "No built-in app opens this file type." },
  shareToApp: { fr: "Partager vers une application…", en: "Share to another app…" },
  openInPane: { fr: "Ouvrir en panneau", en: "Open in pane" },
  shownInPane: { fr: "Affiché dans « {app} » à côté.", en: "Shown in “{app}” beside." },
}
const t = (k: string) => L[k]?.[S.lang] ?? k

// ---------- icons ----------
const svg = (inner: string, stroke = true) =>
  `<svg viewBox="0 0 24 24" ${stroke ? 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"' : 'aria-hidden="true"'}>${inner}</svg>`
const ICONS: Record<string, string> = {
  back: svg('<path d="M15 5l-7 7 7 7"/>'),
  fwd: svg('<path d="M9 5l7 7-7 7"/>'),
  updir: svg('<path d="M12 19V6M6 11l6-6 6 6"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  cut: svg('<circle cx="6.5" cy="7" r="2.2"/><circle cx="6.5" cy="17" r="2.2"/><path d="M8.4 8.5L20 19M8.4 15.5L20 5"/>'),
  copy: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 14.5V6a2 2 0 0 1 2-2h8.5"/>'),
  paste: svg('<rect x="5" y="4.5" width="14" height="17" rx="2"/><path d="M9 4.5V3h6v1.5M9 10h6M9 14h6"/>'),
  pencil: svg('<path d="M16.5 3.5l4 4L8 20l-5 1 1-5L16.5 3.5z"/>'),
  trash: svg('<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13.5h9l1-13.5M10 11v6M14 11v6"/>'),
  down: svg('<path d="M12 4v11M6.5 10.5L12 16l5.5-5.5M5 20h14"/>'),
  upload: svg('<path d="M12 15V4M6.5 8.5L12 3l5.5 5.5M5 20h14"/>'),
  search: svg('<circle cx="11" cy="11" r="6.5"/><path d="M20.5 20.5L16 16"/>'),
  grid: svg('<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/>'),
  list: svg('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  eye: svg('<path d="M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>'),
  home: svg('<path d="M4 11l8-7 8 7v9a1 1 0 0 1-1 1h-4v-6h-6v6H5a1 1 0 0 1-1-1v-9z"/>'),
  refresh: svg('<path d="M20.5 12a8.5 8.5 0 1 1-2.5-6M20.5 3.5v5h-5"/>'),
  tour: svg('<circle cx="12" cy="12" r="9"/><path d="M9.6 9.2a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.2 1-1.2 1.8v.3"/><path d="M12 16.4v.1"/>'),
  share: svg('<circle cx="18" cy="5.5" r="2.3"/><circle cx="6" cy="12" r="2.3"/><circle cx="18" cy="18.5" r="2.3"/><path d="M8.1 10.9l7.8-4.4M8.1 13.1l7.8 4.4"/>'),
  openwith: svg('<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M14.5 10l3.5 2-3.5 2"/>'),
}
const folderSvg =
  '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M5 9h13.5l4 5H43a2 2 0 0 1 2 2v24a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V11a2 2 0 0 1 2-2z" fill="#f7c74f"/><path d="M3 16h42v24a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V16z" fill="#ffd977"/></svg>'
const sheetSvg =
  '<path d="M10 4h20l10 10v30H10V4z" fill="#fbfdff" stroke="#b6bfcc" stroke-width="1.5"/><path d="M30 4v10h10" fill="#e6ebf3" stroke="#b6bfcc" stroke-width="1.5"/>'
const sheetIcon = (badge: string) => `<svg viewBox="0 0 48 48" aria-hidden="true">${sheetSvg}${badge}</svg>`
ICONS.folder = folderSvg
const BADGE: Partial<Record<ReturnType<typeof kindOf>, string>> = {
  image: '<g fill="#2e8a4f"><rect x="13" y="14" width="22" height="20" rx="2" fill="#eaf6ee"/><circle cx="19.5" cy="20.5" r="2.2"/><path d="M15 32l6.5-7.5 4.5 4.5 4-4.5L36 32z" stroke="none"/></g>',
  video: '<g><rect x="13" y="15" width="22" height="18" rx="2.5" fill="#6b4fd8"/><path d="M22 20l7 4-7 4z" fill="#fff"/></g>',
  audio: '<g fill="#0b62c4"><circle cx="19" cy="30" r="3.2"/><rect x="21" y="16" width="2.4" height="14" rx="1.2"/><path d="M23.4 16c3 .6 5 2 5.6 4.6-2-.8-3.6-1-5.6-1z"/></g>',
  pdf: '<text x="24" y="31" font-size="11" font-weight="700" fill="#c42b1c" text-anchor="middle">PDF</text>',
  text: '<text x="24" y="32" font-size="13" font-weight="600" fill="#0b62c4" text-anchor="middle">Aa</text>',
  binary: '<g fill="none" stroke="#8a93a0" stroke-width="2"><path d="M24 15l8 4.5v9L24 33l-8-4.5v-9z"/><path d="M16 19.5l8 4.5 8-4.5M24 24v9"/></g>',
}
function fileIcon(e: Entry): string {
  if (e.dir) return `<span class="ic ic-40">${folderSvg}</span>`
  return `<span class="ic ic-40">${sheetIcon(BADGE[kindOf(e.name)] ?? "")}</span>`
}

// ---------- api ----------
const enc = encodeURIComponent
async function api<T = Record<string, unknown>>(path: string, opts?: RequestInit): Promise<T> {
  const res = await fetch(path, opts)
  const data = (await res.json().catch(() => ({}))) as { error?: string }
  if (!res.ok || data.error) throw new Error(data.error || res.statusText)
  return data as T
}

// ---------- format ----------
function fmtDate(ms: number): string {
  try {
    return new Intl.DateTimeFormat(S.lang === "fr" ? "fr-CA" : "en-CA", { dateStyle: "short", timeStyle: "short" }).format(new Date(ms))
  } catch {
    return String(ms)
  }
}
/** Map stable server error strings to localized toast text. */
function trErr(m: string): string {
  if (m.includes("exists")) return t("errExists")
  if (m.includes("refused") || m.includes("owner")) return t("errPath")
  if (m.includes("not found")) return t("errNotFound")
  if (m.includes("invalid") || m.includes("failed") || m.includes("no ")) return t("errInvalid")
  return m
}
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string)
const relPath = (name: string) => (S.cwd ? `${S.cwd}/${name}` : name)
const parentOf = (rel: string) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "")

// ---------- modals ----------
let modalClose: (() => void) | null = null
function showModal(win: HTMLElement, onClose?: () => void): () => void {
  const ov = document.createElement("div")
  ov.className = "modal-ov"
  ov.append(win)
  el("modals").append(ov)
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    ov.remove()
    if (modalClose === close) modalClose = null
    onClose?.()
  }
  modalClose = close
  ov.addEventListener("mousedown", (e) => {
    if (e.target === ov) close()
  })
  return close
}
const closeModal = () => modalClose?.()
const modalOpen = () => modalClose !== null

function confirmDialog(title: string, text: string, okText: string, danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const win = document.createElement("div")
    win.className = "dialog"
    win.innerHTML = `<div class="dialog-title"></div><div class="dialog-body"><p class="dtext"></p></div>
      <div class="dialog-foot"><button class="btn" data-a="cancel"></button><button class="btn ${danger ? "danger" : "primary"}" data-a="ok"></button></div>`
    ;(win.querySelector(".dialog-title") as HTMLElement).textContent = title
    ;(win.querySelector(".dtext") as HTMLElement).textContent = text
    ;(win.querySelector('[data-a="cancel"]') as HTMLElement).textContent = t("cancel")
    ;(win.querySelector('[data-a="ok"]') as HTMLElement).textContent = okText
    const close = showModal(win, () => {
      if (!settled) {
        settled = true
        resolve(false)
      }
    })
    const done = (v: boolean) => {
      if (settled) return
      settled = true
      close()
      resolve(v)
    }
    win.querySelector('[data-a="cancel"]')?.addEventListener("click", () => done(false))
    win.querySelector('[data-a="ok"]')?.addEventListener("click", () => done(true))
  })
}

// ---------- toasts ----------
function toast(msg: string, kind: "" | "err" = ""): void {
  const box = el("toasts")
  const d = document.createElement("div")
  d.className = `toast${kind ? " " + kind : ""}`
  d.textContent = msg
  box.append(d)
  setTimeout(() => d.remove(), 2600)
}

// ---------- state helpers ----------
let lastSelClick = { name: "", t: 0 }
let pendingRename: ReturnType<typeof setTimeout> | undefined
let suppressClick = false
let dblSuppressUntil = 0

function visible(): Entry[] {
  const f = S.filter.toLowerCase()
  const out = S.entries.filter((e) => (S.hidden || !e.name.startsWith(".")) && (!f || e.name.toLowerCase().includes(f)))
  const cmp = S.lang === "fr" ? "fr" : "en"
  out.sort((a, b) => {
    if (a.dir !== b.dir) return a.dir ? -1 : 1
    let r = 0
    if (S.sortKey === "mtime") r = a.mtime - b.mtime
    else if (S.sortKey === "size") r = a.size - b.size
    else r = a.name.localeCompare(b.name, cmp)
    return r * S.sortDir
  })
  return out
}

// ---------- render ----------
function render(): void {
  renderCrumbs()
  renderSidebar()
  renderFiles()
  renderToolbar()
  renderStatus()
  const back = el("btn-back") as HTMLButtonElement
  const fwd = el("btn-fwd") as HTMLButtonElement
  back.disabled = S.hi <= 0
  fwd.disabled = S.hi >= S.hist.length - 1
}

function renderCrumbs(): void {
  const crumbs = el("crumbs")
  const parts = S.cwd ? S.cwd.split("/") : []
  const segs = [{ rel: "", name: S.rootLabel }, ...parts.map((p, i) => ({ rel: parts.slice(0, i + 1).join("/"), name: p }))]
  crumbs.innerHTML = segs
    .map(
      (s, i) =>
        `<button class="crumb${i === segs.length - 1 ? " last" : ""}" data-crumb="${enc(s.rel)}" data-drop="${enc(s.rel)}">${esc(s.name)}</button>${
          i < segs.length - 1 ? '<span class="chev">›</span>' : ""
        }`,
    )
    .join("")
}

function renderSidebar(): void {
  const sb = el("sidebar")
  let html = `<div class="sb-head">${esc(t("workspace"))} · ${esc(S.rootLabel)}</div>`
  html += `<div class="sb-item${S.cwd === "" ? " active" : ""}" data-dir="" data-drop=""><span class="ic ic-18">${ICONS.home}</span>${esc(t("home"))}</div>`
  for (const d of S.rootDirs) {
    const rel = d
    html += `<div class="sb-item${S.cwd === rel ? " active" : ""}" data-dir="${enc(rel)}" data-drop="${enc(rel)}"><span class="ic ic-18">${folderSvg}</span>${esc(d)}</div>`
  }
  sb.innerHTML = html
}

function renderFiles(): void {
  const box = el("files")
  const scroll = box.scrollTop
  S.filtered = visible()
  const cutCls = (n: string) => (S.clip?.op === "cut" && S.clip.paths.includes(relPath(n)) ? " cut" : "")
  if (S.filtered.length === 0) {
    box.className = `files ${S.view}`
    box.innerHTML = `<div class="empty">${esc(S.filter ? t("noResults").replace("{q}", S.filter) : t("empty"))}</div>`
    return
  }
  if (S.view === "grid") {
    box.className = "files grid"
    box.innerHTML = S.filtered
      .map((e, i) => {
        const cls = S.sel.has(e.name) ? " selected" : ""
        return `<div class="tile${cls}${cutCls(e.name)}" draggable="true" data-i="${i}" data-drop="${e.dir ? enc(relPath(e.name)) : ""}" aria-selected="${S.sel.has(e.name)}">${fileIcon(e)}<span class="tile-name">${esc(e.name)}</span></div>`
      })
      .join("")
  } else {
    box.className = "files list"
    const arrow = (k: string) => (S.sortKey === k ? (S.sortDir === 1 ? " ▾" : " ▴") : "")
    const sorted = (k: string) => (S.sortKey === k ? " sorted" : "")
    const head = `<div class="lrow lhead">
      <span class="lname hsort${sorted("name")}" data-sort="name">${esc(t("name"))}${arrow("name")}</span>
      <span class="cell hsort${sorted("mtime")}" data-sort="mtime">${esc(t("modified"))}${arrow("mtime")}</span>
      <span class="cell hsort${sorted("size")}" data-sort="size">${esc(t("size"))}${arrow("size")}</span>
      <span class="cell">${esc(t("type"))}</span></div>`
    const rows = S.filtered
      .map((e, i) => {
        const kind = e.dir ? t("typeFolder") : t("typeFile")
        const cls = S.sel.has(e.name) ? " selected" : ""
        return `<div class="lrow${cls}${cutCls(e.name)}" draggable="true" data-i="${i}" data-drop="${e.dir ? enc(relPath(e.name)) : ""}" aria-selected="${S.sel.has(e.name)}">
          <span class="lname">${fileIcon(e).replace('ic-40', 'ic-18')}<span class="ln">${esc(e.name)}</span></span>
          <span class="cell muted">${fmtDate(e.mtime)}</span>
          <span class="cell muted">${e.dir ? "" : fmtSizeOf(e.size)}</span>
          <span class="cell muted">${esc(kind)}</span></div>`
      })
      .join("")
    box.innerHTML = head + rows
  }
  box.scrollTop = scroll
}

function renderToolbar(): void {
  const set = (id: string, dis: boolean) => ((el(id) as HTMLButtonElement).disabled = dis)
  const n = S.sel.size
  const oneFile = n === 1 && !S.entries.find((e) => e.name === [...S.sel][0])?.dir
  set("btn-new", false)
  set("btn-cut", n === 0)
  set("btn-copy", n === 0)
  set("btn-paste", !S.clip)
  set("btn-rename", n !== 1)
  set("btn-del", n === 0)
  set("btn-download", !oneFile)
  set("btn-share", !oneFile)
  const bv = el("btn-view")
  bv.innerHTML = `<span class="ic ic-18">${S.view === "grid" ? ICONS.list : ICONS.grid}</span>`
  bv.title = S.view === "grid" ? t("listView") : t("gridView")
  const bh = el("btn-hidden")
  bh.innerHTML = `<span class="ic ic-18" style="${S.hidden ? "" : "opacity:.45"}">${ICONS.eye}</span>`
  bh.title = t("hiddenItems")
}

function renderStatus(): void {
  el("st-left").textContent = `${S.filtered.length} ${t("items")}${S.trunc ? ` — ${t("truncNote")}` : ""}`
  el("st-right").textContent = S.sel.size ? `${S.sel.size} ${t("selected")}` : ""
}

// ---------- navigation ----------
async function load(): Promise<void> {
  try {
    const d = await api<{ entries: Entry[]; truncated?: boolean; root?: string }>(
      `api/list?path=${enc(S.cwd)}`,
    )
    S.entries = d.entries
    S.trunc = d.truncated === true
    if (typeof d.root === "string" && d.root) S.rootAbs = d.root.replace(/\/+$/, "")
    if (S.cwd === "") S.rootDirs = d.entries.filter((e) => e.dir).map((e) => e.name)
    if (S.sel.size) for (const n of [...S.sel]) if (!d.entries.some((e) => e.name === n)) S.sel.delete(n)
    render()
  } catch (e) {
    toast(trErr(String((e as Error).message || e)), "err")
  }
}

function navigate(rel: string, push = true): void {
  S.cwd = rel
  S.sel.clear()
  S.filter = ""
  ;(el("search") as HTMLInputElement).value = ""
  if (push) {
    S.hist = S.hist.slice(0, S.hi + 1)
    S.hist.push(rel)
    S.hi = S.hist.length - 1
  }
  load()
}

// ---------- actions ----------
/** Windows 11 opening flow: the stored default first, built-in viewer otherwise. */
async function openEntry(e: Entry): Promise<void> {
  if (e.dir) {
    navigate(relPath(e.name))
    return
  }
  const ext = extOfName(e.name)
  const stored = ext ? await defaultsFor(ext) : null
  const fileRef = fileRefFor(e.name)
  if (stored && stored !== BUILTIN) {
    // a synced default names another app ("plugin:tab") — invoke it directly
    // when the bridge allows; the picker explains calmly otherwise
    if (fileRef && (await openWithApp(stored, fileRef))) return
    openWithPicker(e.name, ext, true)
    return
  }
  if (kindOf(e.name) === "binary") {
    // no built-in preview: prefer a live hand-off to a discovered app, then
    // the share/download dialog — never a bare dead window
    if (!fileRef) {
      openNoAppDialog(e.name)
      return
    }
    const apps = await appsForExt(ext)
    if (apps.length > 0) {
      await openArchivePreview(e.name, fileRef, apps)
      return
    }
    openNoAppDialog(e.name)
    return
  }
  openViewer({ rel: relPath(e.name), name: e.name }, S.lang, {
    showModal,
    // the viewer's download button names its file explicitly — never the
    // current selection, which can change while the window is open
    download: (rel, name) => downloadRel(rel, name),
  })
}

async function downloadRel(rel: string, name: string): Promise<void> {
  try {
    const res = await fetch(`api/download?path=${enc(rel)}`)
    if (!res.ok) throw new Error(res.statusText)
    const blob = await res.blob()
    const a = document.createElement("a")
    a.href = URL.createObjectURL(blob)
    a.download = name
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 30_000)
  } catch (e) {
    toast(trErr(String((e as Error).message || e)), "err")
  }
}

function download(): void {
  const name = [...S.sel][0]
  if (name) downloadRel(relPath(name), name)
}

// ---------- files shared with other apps (new file-extension API) ----------

/** The dashboard's per-file cap for shared copies. */
const SHARE_LIMIT = 25 * 1024 * 1024

type ResourceInput = { name: string; bytes: ArrayBuffer | Uint8Array; mime?: string }

const resQueue: ResourceInput[] = []
let appReady = false

/** Accept only well-formed resource copies; anything else is ignored. */
function validResource(input: unknown): ResourceInput | null {
  if (typeof input !== "object" || input === null) return null
  const r = input as Record<string, unknown>
  if (r.kind !== "resource" || typeof r.name !== "string" || r.name.length === 0) return null
  const b = r.bytes
  if (!(b instanceof ArrayBuffer) && !(b instanceof Uint8Array)) return null
  return { name: r.name, bytes: b, mime: typeof r.mime === "string" && r.mime ? r.mime : undefined }
}

/** Open each queued hand-off in the viewer; oversized ones get one toast. */
function drainShared(): void {
  while (resQueue.length) {
    const res = resQueue.shift()
    if (!res) continue
    if (res.bytes.byteLength > S.maxUpload) {
      toast(t("sharedTooBig"), "err")
      continue
    }
    // display name only — never used as a filesystem path
    const safeName = res.name.split(/[\\/]/).pop() || res.name
    openViewer({ name: safeName, bytes: res.bytes, mime: res.mime }, S.lang, { showModal, download })
  }
}

/** Share a copy of one file with other apps (by extension). */
async function shareFile(name: string): Promise<void> {
  const share = window.openbot?.resources?.share
  if (!share) {
    toast(t("shareFailed"), "err")
    return
  }
  try {
    const res = await fetch(`api/download?path=${enc(relPath(name))}`)
    if (!res.ok) throw new Error(res.statusText)
    const bytes = await res.arrayBuffer()
    if (bytes.byteLength > SHARE_LIMIT) {
      toast(t("shareTooBig"), "err")
      return
    }
    await share({ name, mime: res.headers.get("content-type") ?? "application/octet-stream", bytes })
    toast(t("shared"))
  } catch {
    toast(t("shareFailed"), "err")
  }
}

/** Share a copy of the selected file with other apps (by extension). */
function shareSel(): void {
  const name = [...S.sel][0]
  if (!name || S.sel.size !== 1) return
  const entry = S.entries.find((e) => e.name === name)
  if (!entry || entry.dir) return
  void shareFile(name)
}

// ---------- default apps per extension (synced database) ----------

const BUILTIN = "builtin"
const memoryDefaults = new Map<string, string>()

function dbApi(): NonNullable<Window["openbot"]>["db"] | null {
  const db = window.openbot?.db
  return db && typeof db.get === "function" && typeof db.run === "function" ? db : null
}

const extOfName = (name: string): string => {
  const dot = name.toLowerCase().lastIndexOf(".")
  return dot > 0 ? name.toLowerCase().slice(dot) : ""
}

/** The synced default target for an extension, or null (cache-backed). */
async function defaultsFor(ext: string): Promise<string | null> {
  if (!ext.startsWith(".")) return null
  const cached = S.defaults.get(ext)
  if (cached !== undefined) return cached === "" ? null : cached
  const db = dbApi()
  let target: string | null = null
  if (db) {
    try {
      const row = (await db.get("SELECT target FROM file_defaults WHERE ext = ?", [ext])) as { target?: unknown } | undefined
      if (typeof row?.target === "string" && row.target) target = row.target
    } catch {
      /* synced copy out of reach — fall back to the session */
    }
  }
  if (!target) target = memoryDefaults.get(ext) ?? null
  S.defaults.set(ext, target ?? "")
  return target
}

async function setDefault(ext: string, target: string): Promise<void> {
  S.defaults.set(ext, target)
  memoryDefaults.set(ext, target)
  const db = dbApi()
  if (!db) return
  try {
    await db.run("INSERT OR REPLACE INTO file_defaults (ext, target, updated_at) VALUES (?, ?, ?)", [ext, target, Date.now()])
  } catch {
    toast(t("shareFailed"), "err")
  }
}

async function clearDefault(ext: string): Promise<void> {
  S.defaults.set(ext, "")
  memoryDefaults.delete(ext)
  const db = dbApi()
  if (!db) return
  try {
    await db.run("DELETE FROM file_defaults WHERE ext = ?", [ext])
  } catch {
    /* keep the session value; the synced copy is authoritative later */
  }
}

/**
 * Apps that can open this extension: discovered live apps first (session
 * cache — refreshed on user actions via appsForExt), then the built-in
 * viewer; a stored "plugin:tab" target stays listed so the choice survives.
 */
function appsFor(ext: string): Array<{ id: string; label: string; available: boolean }> {
  const apps: Array<{ id: string; label: string; available: boolean }> = []
  for (const a of S.appCache.get(ext) ?? []) {
    if (a.app && !apps.some((x) => x.id === a.app)) {
      apps.push({ id: a.app, label: a.title ?? a.pluginName ?? a.app, available: true })
    }
  }
  apps.push({ id: BUILTIN, label: t("builtinViewer"), available: true })
  const stored = S.defaults.get(ext)
  if (stored && stored !== BUILTIN && !apps.some((a) => a.id === stored)) {
    apps.push({ id: stored, label: stored, available: false })
  }
  return apps
}

/** True when an app id can be invoked with apps.open (not the builtin). */
function isInvocableApp(ext: string, id: string): boolean {
  return id !== BUILTIN && (S.appCache.get(ext) ?? []).some((a) => a.app === id)
}

// ---------- open-with picker (Windows 11 "How do you want to open this?") ----------

function openWithPicker(name: string, ext: string, unavailable = false): void {
  const apps = appsFor(ext)
  const current = S.defaults.get(ext) ?? ""
  let selected = apps[0]?.id ?? BUILTIN
  let alive = true
  // discovery is user-action-driven: refresh, then rebuild the list in place
  void appsForExt(ext).then((found) => {
    if (!alive || found.length === 0) return
    if (!found.some((a) => a.app === selected)) selected = found[0]?.app ?? selected
    render()
  })
  const win = document.createElement("div")
  win.className = "dialog picker"
  win.innerHTML = `<div class="dialog-title"></div>
    <div class="dialog-body">
      <p class="dtext"></p>
      <div class="picker-note" hidden></div>
      <div class="picker-list"></div>
      <button class="picker-clear" hidden></button>
    </div>
    <div class="dialog-foot">
      <button class="btn" data-a="cancel"></button>
      <button class="btn" data-a="once"></button>
      <button class="btn primary" data-a="always"></button>
    </div>`
  ;(win.querySelector(".dialog-title") as HTMLElement).textContent = name
  ;(win.querySelector(".dtext") as HTMLElement).textContent = t("pickerHeading")
  ;(win.querySelector('[data-a="cancel"]') as HTMLElement).textContent = t("cancel")
  ;(win.querySelector('[data-a="once"]') as HTMLElement).textContent = t("justOnce")
  ;(win.querySelector('[data-a="always"]') as HTMLElement).textContent = t("always")

  const list = win.querySelector(".picker-list") as HTMLElement
  const note = win.querySelector(".picker-note") as HTMLElement
  const clearBtn = win.querySelector(".picker-clear") as HTMLButtonElement
  const close = showModal(win, () => {
    alive = false
  })

  const render = () => {
    const storedNow = S.defaults.get(ext) ?? ""
    list.textContent = ""
    for (const app of appsFor(ext)) {
      const row = document.createElement("label")
      row.className = "picker-row"
      const radio = document.createElement("input")
      radio.type = "radio"
      radio.name = "fm-openwith"
      radio.checked = app.id === selected
      radio.addEventListener("change", () => {
        selected = app.id
      })
      const label = document.createElement("span")
      label.textContent = app.label
      row.append(radio, label)
      if (app.id === storedNow && storedNow) {
        const badge = document.createElement("span")
        badge.className = "picker-badge"
        badge.textContent = t("defaultBadge")
        row.append(badge)
      }
      list.append(row)
    }
    clearBtn.hidden = !storedNow
    if (unavailable) {
      note.hidden = false
      note.textContent = t("pickerNote")
    }
  }
  render()

  const openOnce = () => {
    const app = appsFor(ext).find((a) => a.id === selected)
    if (!app) return
    if (!app.available) {
      toast(t("appUnavailable"), "err")
      return
    }
    if (app.id === BUILTIN) {
      close()
      openViewer({ rel: relPath(name), name }, S.lang, { showModal, download: (rel, n) => downloadRel(rel, n) })
      return
    }
    const fileRef = fileRefFor(name)
    if (!fileRef) {
      toast(t("appUnavailable"), "err")
      return
    }
    void (async () => {
      const res = await openWithApp(app.id, fileRef)
      if (res) close()
    })()
  }
  win.querySelector('[data-a="once"]')?.addEventListener("click", () => openOnce())
  win.querySelector('[data-a="always"]')?.addEventListener("click", () => {
    const app = appsFor(ext).find((a) => a.id === selected)
    if (!app) return
    void setDefault(ext, selected)
    toast(t("defaultSetToast").replace("{ext}", ext).replace("{app}", app.label))
    render()
  })
  clearBtn.textContent = t("clearDefault")
  clearBtn.addEventListener("click", () => {
    void clearDefault(ext)
    render()
  })
  win.querySelector('[data-a="cancel"]')?.addEventListener("click", close)
}

// ---------- no built-in app dialog (Windows 11 "this file type" analog) ----------

/**
 * Shown when a file's extension has no built-in preview: the share hand-off
 * (compatible apps such as Archives) plus the download fallback.
 */
function openNoAppDialog(name: string): void {
  const win = document.createElement("div")
  win.className = "dialog no-app"
  win.innerHTML = `<div class="dialog-title"></div>
    <div class="dialog-body">
      <p class="dtext"></p>
    </div>
    <div class="dialog-foot">
      <button class="btn" data-a="cancel"></button>
      <button class="btn" data-a="download"></button>
      <button class="btn primary" data-a="share"></button>
    </div>`
  ;(win.querySelector(".dialog-title") as HTMLElement).textContent = name
  ;(win.querySelector(".dtext") as HTMLElement).textContent = t("noBuiltInApp")
  ;(win.querySelector('[data-a="cancel"]') as HTMLElement).textContent = t("cancel")
  ;(win.querySelector('[data-a="download"]') as HTMLElement).textContent = t("download")
  ;(win.querySelector('[data-a="share"]') as HTMLElement).textContent = t("shareToApp")
  const close = showModal(win)
  win.querySelector('[data-a="share"]')?.addEventListener("click", () => {
    close()
    void shareFile(name)
  })
  win.querySelector('[data-a="download"]')?.addEventListener("click", () => {
    close()
    downloadRel(relPath(name), name)
  })
  win.querySelector('[data-a="cancel"]')?.addEventListener("click", close)
}

// ---------- app hand-off (openbot.apps: discover, embed, split-open) ----------

/** Host-verified file reference, or null when the root is unknown. */
export function fileRefFor(name: string): string | null {
  if (!S.rootAbs) return null
  const rel = relPath(name).split("\\").join("/")
  return `filepath:${S.rootAbs}/${rel}`
}

/**
 * Apps (other than Fichiers) that handle this extension, session-cached.
 * Only runs on user actions — never in a listener or loop.
 */
async function appsForExt(ext: string): Promise<AppDescriptor[]> {
  const cached = S.appCache.get(ext)
  if (cached) return cached
  const ob = window.openbot
  if (!ob?.supports?.("apps.list") || typeof ob.apps?.list !== "function") return []
  try {
    const all = await ob.apps.list({ extension: ext })
    const apps = (all ?? []).filter((a) => a.pluginId !== "file-manager" && a.app)
    S.appCache.set(ext, apps)
    return apps
  } catch {
    return []
  }
}

/** Split-opens a discovered app on a file; null on refusal (caller falls back). */
async function openWithApp(app: string, fileRef: string): Promise<{ status: string; title?: string } | null> {
  const ob = window.openbot
  if (!ob?.supports?.("apps.open") || typeof ob.apps?.open !== "function") return null
  try {
    return await ob.apps.open({ app, params: { file: fileRef }, target: "split" })
  } catch (e) {
    if (isOpenBotAppError(e, "cancelled")) return null
    toast(t("shareFailed"), "err")
    return null
  }
}

function isOpenBotAppError(e: unknown, code: string): boolean {
  return typeof e === "object" && e !== null && (e as Record<string, unknown>).code === code
}

/**
 * Preview modal embedding the compatible app on the file itself. When the
 * app is already open in a split pane the host delivers live (no iframe)
 * and the modal says so instead of duplicating the view.
 */
async function openArchivePreview(name: string, fileRef: string, apps: AppDescriptor[]): Promise<void> {
  const ob = window.openbot
  const best = apps[0]
  if (!best?.app) {
    openNoAppDialog(name)
    return
  }
  const canRender = ob?.supports?.("apps.render") && typeof ob.apps?.render === "function"
  const canOpen = ob?.supports?.("apps.open") && typeof ob.apps?.open === "function"
  if (!canRender && !canOpen) {
    openNoAppDialog(name)
    return
  }
  if (!canRender && canOpen) {
    await openWithApp(best.app, fileRef)
    return
  }
  const win = document.createElement("div")
  win.className = "dialog preview-modal"
  win.innerHTML = `<div class="dialog-title"></div>
    <div class="dialog-body">
      <p class="picker-note" hidden></p>
      <div class="embed-host"></div>
    </div>
    <div class="dialog-foot">
      <button class="btn" data-a="close"></button>
      <button class="btn primary" data-a="pane"></button>
    </div>`
  ;(win.querySelector(".dialog-title") as HTMLElement).textContent = name
  ;(win.querySelector('[data-a="close"]') as HTMLElement).textContent = t("cancel")
  const paneBtn = win.querySelector('[data-a="pane"]') as HTMLElement
  paneBtn.textContent = t("openInPane")
  const note = win.querySelector(".picker-note") as HTMLElement
  const host = win.querySelector(".embed-host") as HTMLElement
  const cleanup = () => {
    S.embedHandle?.destroy()
    S.embedHandle = null
  }
  // onClose covers EVERY close path (button, Esc, overlay) — never leak the handle
  const close = showModal(win, cleanup)
  win.querySelector('[data-a="close"]')?.addEventListener("click", () => {
    cleanup()
    close()
  })
  if (canOpen) {
    paneBtn.addEventListener("click", () => {
      void (async () => {
        const res = best.app ? await openWithApp(best.app, fileRef) : null
        if (res) {
          cleanup()
          close()
        }
      })()
    })
  } else {
    paneBtn.hidden = true
  }
  try {
    const handle = await ob!.apps!.render!(host, { app: best.app, params: { file: fileRef } })
    if (handle.status === "already_open") {
      host.hidden = true
      paneBtn.hidden = true
      note.hidden = false
      note.textContent = t("shownInPane").replace("{app}", best.title ?? best.pluginName ?? "app")
      handle.destroy() // nothing embedded — the open pane shows the file
      return
    }
    cleanup() // never overwrite a live handle
    S.embedHandle = handle
  } catch (e) {
    cleanup()
    close()
    if (!isOpenBotAppError(e, "file_not_found")) toast(t("shareFailed"), "err")
    openNoAppDialog(name)
  }
}

async function uploadFiles(files: File[], dir: string): Promise<void> {
  if (files.length === 0) return
  const prog = document.createElement("div")
  prog.className = "toast"
  el("toasts").append(prog)
  const saved: string[] = []
  const errors: string[] = []
  for (let i = 0; i < files.length; i++) {
    const f = files[i]
    if (!f) continue
    prog.textContent = `${t("uploading")} (${i + 1}/${files.length})`
    const fd = new FormData()
    fd.append("dir", dir)
    fd.append("files", f)
    try {
      const r = await api<{ saved: string[] }>("api/upload", { method: "POST", body: fd })
      saved.push(...r.saved)
    } catch {
      errors.push(f.name)
    }
  }
  prog.remove()
  if (dir === S.cwd || parentOf(dir) === S.cwd || dir === "") await load()
  toast(errors.length ? `${t("importFailed")} : ${errors.slice(0, 3).join(", ")}` : `${t("uploaded")} (${saved.length})`, errors.length ? "err" : "")
}

async function transferTo(op: "copy" | "move", paths: string[], to: string): Promise<void> {
  try {
    await api("api/transfer", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op, paths, to }),
    })
    if (op === "move" && S.clip) {
      S.clip.paths = S.clip.paths.filter((p) => !paths.includes(p))
      if (S.clip.paths.length === 0) S.clip = null
    }
    if (to === S.cwd || paths.some((p) => parentOf(p) === S.cwd) || parentOf(to) === S.cwd) await load()
    else renderToolbar()
  } catch (e) {
    toast(trErr(String((e as Error).message || e)), "err")
  }
}

const selPaths = (): string[] => [...S.sel].map(relPath)

function cutCopy(op: "copy" | "cut"): void {
  if (S.sel.size === 0) return
  S.clip = { op, paths: selPaths() }
  renderToolbar()
  renderFiles()
}

function paste(): void {
  if (!S.clip) return
  const op = S.clip.op === "cut" ? "move" : "copy"
  const paths = [...S.clip.paths]
  transferTo(op, paths, S.cwd)
}

async function doDelete(): Promise<void> {
  if (S.sel.size === 0) return
  const ok = await confirmDialog(t("confirmDel"), `${S.sel.size} ${t("items")} — ${t("confirmDelHint")}`, t("del"), true)
  if (!ok) return
  try {
    await api("api/delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ paths: selPaths() }),
    })
    S.sel.clear()
    await load()
  } catch (e) {
    toast(trErr(String((e as Error).message || e)), "err")
  }
}

function doRename(): void {
  const old = [...S.sel][0]
  if (!old || S.sel.size !== 1) return
  startInlineRename(old)
}

async function doNewFolder(): Promise<void> {
  // Explorer behavior: create immediately, then edit the name in place
  const base = t("newFolderDefault")
  let name = base
  for (let n = 2; S.entries.some((x) => x.name === name); n++) name = `${base} (${n})`
  try {
    await api("api/mkdir", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dir: S.cwd, name }),
    })
    await load()
    S.sel.clear()
    S.sel.add(name)
    renderFiles()
    renderStatus()
    renderToolbar()
    startInlineRename(name)
  } catch (e) {
    toast(trErr(String((e as Error).message || e)), "err")
  }
}

// ---------- context menu ----------
type CtxItem =
  | { l: string; ico?: string; fn?: () => void; danger?: boolean; sub?: Array<{ l: string; fn?: () => void }> }
  | "sep"
let subEl: HTMLElement | null = null
const closeSub = (): void => {
  subEl?.remove()
  subEl = null
}

function openSub(row: HTMLElement, sub: Array<{ l: string; fn?: () => void }>): void {
  closeSub()
  subEl = document.createElement("div")
  subEl.className = "ctxmenu ctx-sub"
  subEl.innerHTML = sub
    .map(() => '<div class="ctx-i"><span class="ic ic-16"></span><span class="ctx-l"></span></div>')
    .join("")
  const rows = subEl.querySelectorAll<HTMLElement>(".ctx-i")
  sub.forEach((s, i) => {
    const r = rows[i]
    if (!r) return
    ;(r.querySelector(".ctx-l") as HTMLElement).textContent = s.l
    r.addEventListener("click", () => {
      hideCtx()
      s.fn?.()
    })
  })
  el("ctx").append(subEl)
  const rr = row.getBoundingClientRect()
  const sr = subEl.getBoundingClientRect()
  const left = rr.right + 4 + sr.width > window.innerWidth - 8 ? rr.left - sr.width - 4 : rr.right + 4
  subEl.style.left = `${Math.max(8, left)}px`
  subEl.style.top = `${Math.max(8, Math.min(rr.top - 4, window.innerHeight - sr.height - 8))}px`
}

function showCtx(x: number, y: number, items: CtxItem[]): void {
  const m = el("ctx")
  closeSub()
  m.innerHTML = items
    .map((it) =>
      it === "sep"
        ? '<div class="ctx-sep"></div>'
        : `<div class="ctx-i${it.danger ? " danger" : ""}${it.sub ? " has-sub" : ""}"><span class="ic ic-16">${it.ico ? ICONS[it.ico] ?? "" : ""}</span><span class="ctx-l"></span>${
            it.sub ? '<span class="ctx-arrow">›</span>' : ""
          }</div>`,
    )
    .join("")
  const rows = m.querySelectorAll<HTMLElement>(".ctx-i")
  let k = 0
  for (const it of items) {
    if (it === "sep") continue
    const row = rows[k++]
    if (!row) continue
    ;(row.querySelector(".ctx-l") as HTMLElement).textContent = it.l
    row.addEventListener("click", () => {
      if (it.sub) {
        if (subEl) closeSub()
        else openSub(row, it.sub)
        return
      }
      hideCtx()
      it.fn?.()
    })
    row.addEventListener("mouseenter", () => {
      if (it.sub) openSub(row, it.sub)
      else closeSub()
    })
  }
  m.hidden = false
  const r = m.getBoundingClientRect()
  m.style.left = `${Math.min(x, window.innerWidth - r.width - 8)}px`
  m.style.top = `${Math.min(y, window.innerHeight - r.height - 8)}px`
}
const hideCtx = () => {
  closeSub()
  el("ctx").hidden = true
}

function ctxForEntry(e: Entry): Array<{ l: string; ico?: string; fn?: () => void; danger?: boolean; sub?: Array<{ l: string; fn?: () => void }> } | "sep"> {
  const items: Array<{ l: string; ico?: string; fn?: () => void; danger?: boolean; sub?: Array<{ l: string; fn?: () => void }> } | "sep"> = [
    { l: t("open"), ico: "grid", fn: () => void openEntry(e) },
  ]
  if (!e.dir) {
    items.push({ l: t("download"), ico: "down", fn: () => downloadRel(relPath(e.name), e.name) })
    // sharing hands exactly one copy to another app: offer it only when the
    // selection is that single file (multi-selections share nothing)
    if (S.sel.size === 1) items.push({ l: t("shareCopy"), ico: "share", fn: shareSel })
    const ext = extOfName(e.name)
    if (ext) {
      const current = S.defaults.get(ext) ?? ""
      void appsForExt(ext) // refresh the cache; this menu uses what's known
      const fileRef = fileRefFor(e.name)
      const sub = appsFor(ext).map((a) => ({
        l: a.id === current && current ? `${a.label} — ${t("defaultBadge")}` : a.label,
        fn:
          a.id === BUILTIN
            ? () => openViewer({ rel: relPath(e.name), name: e.name }, S.lang, { showModal, download: (rel, n) => downloadRel(rel, n) })
            : a.available && fileRef
              ? () => void openWithApp(a.id, fileRef)
              : () => toast(t("appUnavailable"), "err"),
      }))
      sub.push({ l: t("chooseAnotherApp"), fn: () => openWithPicker(e.name, ext) })
      items.push({ l: t("openWith"), ico: "openwith", sub })
    }
  }
  items.push("sep", { l: t("cut"), ico: "cut", fn: () => cutCopy("cut") }, { l: t("copy"), ico: "copy", fn: () => cutCopy("copy") })
  if (S.sel.size === 1) {
    const one = [...S.sel][0]
    if (one) items.push({ l: t("rename"), ico: "pencil", fn: () => startInlineRename(one) })
  }
  items.push("sep", { l: t("del"), ico: "trash", fn: doDelete, danger: true })
  return items
}

function ctxForEmpty(): Array<{ l: string; ico?: string; fn?: () => void; danger?: boolean } | "sep"> {
  return [
    { l: t("paste"), ico: "paste", fn: paste },
    "sep" as const,
    { l: t("newFolder"), ico: "plus", fn: doNewFolder },
    { l: t("refresh"), ico: "refresh", fn: () => load() },
    { l: t("selectAll"), fn: () => selectAll() },
  ]
}

function selectAll(): void {
  for (const e of S.filtered) S.sel.add(e.name)
  renderFiles()
  renderStatus()
  renderToolbar()
}

// ---------- inline rename (Explorer style) ----------
function startInlineRename(name: string): void {
  if (modalOpen()) return
  const entry = S.entries.find((x) => x.name === name)
  if (!entry) return
  const node = [...el("files").querySelectorAll<HTMLElement>("[data-i]")].find(
    (n) => S.filtered[Number(n.dataset.i)]?.name === name,
  )
  const label = node?.querySelector(".tile-name, .ln")
  if (!label) return
  const input = document.createElement("input")
  input.className = "inline-rename"
  input.value = name
  input.spellcheck = false
  label.replaceWith(input)
  input.focus()
  // select the base name, extension excluded (like Windows)
  const dot = entry.dir ? -1 : name.lastIndexOf(".")
  input.setSelectionRange(0, dot > 0 ? dot : name.length)
  let done = false
  const finish = (commit: boolean) => {
    if (done) return
    done = true
    const newName = input.value.trim()
    input.replaceWith(label)
    if (!commit || !newName || newName === name) {
      renderFiles()
      return
    }
    api("api/rename", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: relPath(name), name: newName }),
    })
      .then(() => {
        S.sel.clear()
        S.sel.add(newName)
        return load()
      })
      .catch((err) => {
        toast(trErr(String((err as Error).message || err)), "err")
        renderFiles()
      })
  }
  input.addEventListener("keydown", (ev) => {
    ev.stopPropagation()
    if (ev.key === "Enter") finish(true)
    else if (ev.key === "Escape") finish(false)
  })
  input.addEventListener("blur", () => finish(true))
}

// ---------- rubber-band selection (Explorer style) ----------
function bindRubberBand(files: HTMLElement): void {
  let band: HTMLDivElement | null = null
  let start: { x: number; y: number } | null = null
  let base: Set<string> | null = null
  files.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || modalOpen()) return
    suppressClick = false
    if ((e.target as HTMLElement).closest("[data-i],[data-sort]")) return
    start = { x: e.clientX, y: e.clientY }
    base = e.ctrlKey || e.metaKey ? new Set(S.sel) : new Set()
    band = document.createElement("div")
    band.className = "rubber"
    band.style.left = `${start.x}px`
    band.style.top = `${start.y}px`
    band.style.width = "0"
    band.style.height = "0"
    document.body.append(band)
    e.preventDefault()
  })
  document.addEventListener("mousemove", (e) => {
    if (!band || !start) return
    const x1 = Math.min(start.x, e.clientX)
    const y1 = Math.min(start.y, e.clientY)
    const w = Math.abs(e.clientX - start.x)
    const h = Math.abs(e.clientY - start.y)
    band.style.left = `${x1}px`
    band.style.top = `${y1}px`
    band.style.width = `${w}px`
    band.style.height = `${h}px`
    const rect = { l: x1, t: y1, r: x1 + w, b: y1 + h }
    const next = new Set(base ?? [])
    for (const node of files.querySelectorAll<HTMLElement>("[data-i]")) {
      const en = S.filtered[Number(node.dataset.i)]
      if (!en) continue
      const r = node.getBoundingClientRect()
      if (r.left < rect.r && r.right > rect.l && r.top < rect.b && r.bottom > rect.t) next.add(en.name)
    }
    S.sel = next
    renderFiles()
    renderStatus()
    renderToolbar()
  })
  document.addEventListener("mouseup", () => {
    if (!band) return
    suppressClick = true
    band.remove()
    band = null
    start = null
  })
}

// ---------- events ----------
function bind(): void {
  const files = el("files")
  bindRubberBand(files)

  files.addEventListener("click", (e) => {
    // sortable details header
    const hs = (e.target as HTMLElement).closest<HTMLElement>("[data-sort]")
    if (hs) {
      const k = hs.dataset.sort as "name" | "mtime" | "size"
      if (S.sortKey === k) S.sortDir = S.sortDir === 1 ? -1 : 1
      else {
        S.sortKey = k
        S.sortDir = 1
      }
      renderFiles()
      return
    }
    // a rubber-band drag just ended: don't treat the trailing click as "clear"
    if (suppressClick) {
      suppressClick = false
      return
    }
    const tgt = (e.target as HTMLElement).closest<HTMLElement>("[data-i]")
    if (!tgt) {
      S.sel.clear()
      renderFiles()
      renderStatus()
      renderToolbar()
      return
    }
    const i = Number(tgt.dataset.i)
    const entry = S.filtered[i]
    if (!entry) return
    // Explorer timing on an already-selected item:
    //   ≤400 ms  → double-click: open (detected from the click pair itself,
    //              so it works even when the browser dblclick never fires —
    //              touch screens, drag jitter, or shell interference)
    //   >600 ms  → slow second click: inline rename
    const now = Date.now()
    if (!e.shiftKey && !e.ctrlKey && !e.metaKey && S.sel.size === 1 && S.sel.has(entry.name) && lastSelClick.name === entry.name) {
      const dt = now - lastSelClick.t
      if (dt <= 400) {
        lastSelClick = { name: "", t: 0 }
        clearTimeout(pendingRename)
        dblSuppressUntil = Date.now() + 600
        openEntry(entry)
        return
      }
      if (dt > 600) {
        lastSelClick = { name: entry.name, t: now }
        clearTimeout(pendingRename)
        pendingRename = setTimeout(() => startInlineRename(entry.name), 500)
        return
      }
    }
    clearTimeout(pendingRename)
    lastSelClick = { name: entry.name, t: now }
    if (e.shiftKey && S.sel.size) {
      const last = [...S.sel][S.sel.size - 1]
      const a = S.filtered.findIndex((x) => x.name === last)
      const lo = Math.min(a, i)
      const hi = Math.max(a, i)
      S.sel.clear()
      for (let k = lo; k <= hi; k++) {
        const en = S.filtered[k]
        if (en) S.sel.add(en.name)
      }
    } else if (e.ctrlKey || e.metaKey) {
      if (S.sel.has(entry.name)) S.sel.delete(entry.name)
      else S.sel.add(entry.name)
    } else {
      S.sel.clear()
      S.sel.add(entry.name)
    }
    renderFiles()
    renderStatus()
    renderToolbar()
  })

  files.addEventListener("dblclick", (e) => {
    clearTimeout(pendingRename)
    // the click pair already opened it; ignore the browser's own dblclick
    if (Date.now() < dblSuppressUntil) return
    const tgt = (e.target as HTMLElement).closest<HTMLElement>("[data-i]")
    if (!tgt) return
    const entry = S.filtered[Number(tgt.dataset.i)]
    if (entry) openEntry(entry)
  })

  files.addEventListener("contextmenu", (e) => {
    e.preventDefault()
    const tgt = (e.target as HTMLElement).closest<HTMLElement>("[data-i]")
    if (tgt) {
      const entry = S.filtered[Number(tgt.dataset.i)]
      if (!entry) return
      if (!S.sel.has(entry.name)) {
        S.sel.clear()
        S.sel.add(entry.name)
        renderFiles()
        renderStatus()
        renderToolbar()
      }
      // make sure the synced default is known before the menu renders
      void Promise.resolve(defaultsFor(extOfName(entry.name))).then(() => {
        showCtx(e.clientX, e.clientY, ctxForEntry(entry))
      })
    } else {
      S.sel.clear()
      renderFiles()
      renderStatus()
      renderToolbar()
      showCtx(e.clientX, e.clientY, ctxForEmpty())
    }
  })

  // sidebar + breadcrumb navigation
  const navZone = (zone: HTMLElement) =>
    zone.addEventListener("click", (e) => {
      const tgt = (e.target as HTMLElement).closest<HTMLElement>("[data-dir],[data-crumb]")
      if (!tgt) return
      navigate(decodeURIComponent(tgt.dataset.dir ?? tgt.dataset.crumb ?? ""))
    })
  navZone(el("sidebar"))
  navZone(el("crumbs"))

  // drag & drop (internal moves/copies + external file upload)
  document.addEventListener("dragstart", (e) => {
    const tgt = (e.target as HTMLElement).closest<HTMLElement>("[data-i]")
    if (!tgt) return
    const entry = S.filtered[Number(tgt.dataset.i)]
    if (!entry) return
    if (!S.sel.has(entry.name)) {
      S.sel.clear()
      S.sel.add(entry.name)
      renderFiles()
      renderStatus()
      renderToolbar()
    }
    e.dataTransfer?.setData("application/x-fm", JSON.stringify({ from: S.cwd, paths: selPaths() }))
    e.dataTransfer?.setData("text/plain", [...S.sel].join("\n"))
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "copyMove"
  })

  let dropTarget: HTMLElement | null = null
  const clearDrop = () => {
    dropTarget?.classList.remove("drop")
    dropTarget = null
  }
  document.addEventListener("dragover", (e) => {
    const dt = e.dataTransfer
    if (!dt) return
    const internal = dt.types.includes("application/x-fm")
    const isFiles = dt.types.includes("Files")
    if (!internal && !isFiles) return
    e.preventDefault()
    dt.dropEffect = e.ctrlKey ? "copy" : internal ? "move" : "copy"
    const tgt = (e.target as HTMLElement).closest<HTMLElement>("[data-drop]:not([data-drop=''])") ?? null
    if (tgt !== dropTarget) {
      clearDrop()
      dropTarget = tgt
      tgt?.classList.add("drop")
    }
    const ov = el("drop-ov")
    if (isFiles && !internal) ov.hidden = false
  })
  document.addEventListener("dragleave", (e) => {
    if (!e.relatedTarget) {
      clearDrop()
      el("drop-ov").hidden = true
    }
  })
  window.addEventListener("dragend", () => {
    clearDrop()
    el("drop-ov").hidden = true
  })
  document.addEventListener("drop", (e) => {
    const dt = e.dataTransfer
    clearDrop()
    el("drop-ov").hidden = true
    if (!dt) return
    const internal = dt.types.includes("application/x-fm")
    if (internal) {
      e.preventDefault()
      const tgt = (e.target as HTMLElement).closest<HTMLElement>("[data-drop]")
      const to = decodeURIComponent(tgt?.dataset.drop ?? "")
      if (tgt && to !== "") {
        try {
          const d = JSON.parse(dt.getData("application/x-fm")) as { paths: string[] }
          const paths = d.paths.filter((p) => p !== to && !to.startsWith(p + "/"))
          if (paths.length) transferTo(e.ctrlKey ? "copy" : "move", paths, to)
        } catch {
          /* ignore malformed payload */
        }
      }
      return
    }
    if (dt.files.length) {
      e.preventDefault()
      const tgt = (e.target as HTMLElement).closest<HTMLElement>("[data-drop]")
      const to = tgt && tgt.dataset.drop ? decodeURIComponent(tgt.dataset.drop) : S.cwd
      uploadFiles([...dt.files], to)
    }
  })

  // toolbar
  el("btn-new").addEventListener("click", doNewFolder)
  el("btn-cut").addEventListener("click", () => cutCopy("cut"))
  el("btn-copy").addEventListener("click", () => cutCopy("copy"))
  el("btn-paste").addEventListener("click", paste)
  el("btn-rename").addEventListener("click", doRename)
  el("btn-del").addEventListener("click", doDelete)
  el("btn-download").addEventListener("click", download)
  el("btn-share").addEventListener("click", shareSel)
  el("btn-upload").addEventListener("click", () => (el("file-input") as HTMLInputElement).click())
  el("file-input").addEventListener("change", (e) => {
    const inp = e.target as HTMLInputElement
    uploadFiles([...(inp.files ?? [])], S.cwd)
    inp.value = ""
  })
  el("btn-view").addEventListener("click", () => {
    S.view = S.view === "grid" ? "list" : "grid"
    store.set("fm.view", S.view)
    renderFiles()
    renderToolbar()
  })
  el("btn-hidden").addEventListener("click", () => {
    S.hidden = !S.hidden
    renderFiles()
    renderStatus()
    renderToolbar()
  })
  el("btn-back").addEventListener("click", () => {
    if (S.hi > 0) {
      S.hi--
      const dst = S.hist[S.hi]
      if (dst !== undefined) navigate(dst, false)
    }
  })
  el("btn-fwd").addEventListener("click", () => {
    if (S.hi < S.hist.length - 1) {
      S.hi++
      const dst = S.hist[S.hi]
      if (dst !== undefined) navigate(dst, false)
    }
  })
  el("btn-up").addEventListener("click", () => {
    const p = parentOf(S.cwd)
    if (p !== S.cwd) navigate(p)
  })
  el("search").addEventListener("input", (e) => {
    S.filter = (e.target as HTMLInputElement).value
    renderFiles()
    renderStatus()
  })

  // guided tour replay (the dashboard injects openbot.tours on app pages)
  el("btn-tour").addEventListener("click", () => {
    window.openbot?.tours?.offer?.("fm-tour")
  })

  // close context menu on any click / escape
  document.addEventListener("click", (e) => {
    if (!(e.target as HTMLElement).closest("#ctx")) hideCtx()
  })
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      hideCtx()
      closeModal()
      el("drop-ov").hidden = true
      return
    }
    if (modalOpen()) return
    const inInput = e.target instanceof Element ? e.target.closest("input,textarea") : null
    if (inInput) return
    const mod = e.ctrlKey || e.metaKey
    const k = e.key.toLowerCase()
    if (mod && k === "c") {
      e.preventDefault()
      cutCopy("copy")
    } else if (mod && k === "x") {
      e.preventDefault()
      cutCopy("cut")
    } else if (mod && k === "v") {
      e.preventDefault()
      paste()
    } else if (mod && k === "a") {
      e.preventDefault()
      selectAll()
    } else if (e.key === "Delete") {
      e.preventDefault()
      doDelete()
    } else if (e.key === "F2") {
      e.preventDefault()
      const one = [...S.sel][0]
      if (S.sel.size === 1 && one) startInlineRename(one)
    } else if (e.key === "F5") {
      e.preventDefault()
      load()
    } else if (e.key === "Enter" && S.sel.size) {
      const entry = S.entries.find((x) => x.name === [...S.sel][0])
      if (entry) openEntry(entry)
    } else if (e.key === "Backspace") {
      const p = parentOf(S.cwd)
      if (p !== S.cwd) navigate(p)
    } else if (["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(e.key)) {
      e.preventDefault()
      moveSel(e.key)
    }
  })
}

/** Roving arrow-key selection over the visible entries. */
function moveSel(key: string): void {
  const tiles = [...el("files").querySelectorAll<HTMLElement>("[data-i]")]
  if (tiles.length === 0) return
  let idx = S.filtered.findIndex((x) => x.name === [...S.sel][0])
  let step: number
  if (S.view === "list" || tiles.length === 1) {
    step = key === "ArrowDown" || key === "ArrowRight" ? 1 : -1
  } else {
    const first = tiles[0]
    if (!first) return
    const cols = Math.max(1, tiles.filter((x) => x.offsetTop === first.offsetTop).length)
    step = key === "ArrowDown" ? cols : key === "ArrowUp" ? -cols : key === "ArrowRight" ? 1 : -1
  }
  idx = idx < 0 ? (step > 0 ? 0 : tiles.length - 1) : idx + step
  idx = Math.max(0, Math.min(tiles.length - 1, idx))
  const next = S.filtered[idx]
  if (!next) return
  S.sel.clear()
  S.sel.add(next.name)
  renderFiles()
  renderStatus()
  renderToolbar()
  el("files").querySelector<HTMLElement>(`[data-i="${idx}"]`)?.scrollIntoView({ block: "nearest" })
}

// ---------- boot ----------
async function boot(): Promise<void> {
  // Files handed over by other apps ("Ouvrir dans Fichiers"): register the
  // input bridge first — a resource copy expires after 60 s — and drain the
  // queue once the app is ready to render.
  window.openbot?.onInput?.((input: unknown) => {
    const res = validResource(input)
    if (!res) return
    resQueue.push(res)
    if (appReady) drainShared()
  })
  // synced database: invalidate the defaults cache when any copy writes
  try {
    window.openbot?.db?.onChange?.(() => {
      S.defaults.clear()
    })
  } catch {
    /* bridge absent */
  }
  try {
    const info = await api<{ lang: "fr" | "en"; root: string; maxUpload?: number }>("api/info")
    S.lang = info.lang === "en" ? "en" : "fr"
    S.rootLabel = info.root || S.rootLabel
    if (typeof info.maxUpload === "number" && info.maxUpload > 0) S.maxUpload = info.maxUpload
  } catch {
    /* defaults */
  }
  const savedView = store.get("fm.view")
  if (savedView === "grid" || savedView === "list") S.view = savedView
  document.documentElement.lang = S.lang
  // static labels + accessibility names
  for (const n of document.querySelectorAll<HTMLElement>("[data-l]")) n.textContent = t(n.dataset.l as string)
  for (const n of document.querySelectorAll<HTMLElement>("[data-lp]")) n.setAttribute("placeholder", t(n.dataset.lp as string))
  for (const n of document.querySelectorAll<HTMLElement>("[data-t]")) {
    n.title = t(n.dataset.t as string)
    n.setAttribute("aria-label", t(n.dataset.t as string))
  }
  for (const n of document.querySelectorAll<HTMLElement>("[data-ico]")) n.innerHTML = ICONS[n.dataset.ico as string] ?? ""
  ;(el("search") as HTMLElement).setAttribute("aria-label", t("search"))
  ;(el("tb-title") as HTMLElement).textContent = `${t("appTitle")} — ${S.rootLabel}`
  document.title = `${t("appTitle")} — ${S.rootLabel}`
  bind()
  await load()
  appReady = true
  drainShared()
}

boot()
