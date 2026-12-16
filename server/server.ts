// File Manager page server — a Windows-11-style explorer over this desktop's
// filesystem. All paths the client sends are relative to the configured root
// (default /home/agent/workspace) and are re-validated on every request.
// Env: OPEN_BOT_PAGE_PORT, OPEN_BOT_PAGE_TOKEN, OPEN_BOT_PAGE_UI (frozen
// installs serve the bundled UI file), OPEN_BOT_PLUGIN_ID, FILE_MANAGER_ROOT
// (test override for the root directory).

import { readdirSync, statSync, mkdirSync, renameSync, rmSync, cpSync, existsSync, realpathSync, readFileSync } from "node:fs"
import { join, resolve, sep, basename, extname } from "node:path"

const port = Number(process.env.OPEN_BOT_PAGE_PORT ?? 0) // port 0 when unset: never bind the reserved range by accident

// API auth for anything beyond /healthz. The dashboard proxy and public
// /hooks inject the page token. Plugin previews inject fresh local tokens.
const expectedToken = process.env.OPEN_BOT_PAGE_TOKEN ?? ""
const authorized = (req: Request) =>
  expectedToken !== "" && expectedToken !== "dev-preview" &&
  req.headers.get("x-open-bot-page-token") === expectedToken

// Owner-only routes: only the dashboard proxies inject x-open-bot-owner-token
// (env OPEN_BOT_PAGE_OWNER_TOKEN); the public /hooks endpoint never carries
// it and strips client copies, so an exact match proves the dashboard owner.
// Every filesystem operation (listing, reading, and all mutations) is
// owner-only: a page token alone never touches user files.
const expectedOwner = process.env.OPEN_BOT_PAGE_OWNER_TOKEN ?? ""
const ownerAuthorized = (req: Request) =>
  expectedOwner !== "" && expectedOwner !== "dev-preview" &&
  req.headers.get("x-open-bot-owner-token") === expectedOwner

// ---------- pure helpers (exported for tests) ----------

export const ROOT_FALLBACK = "/home/agent/workspace"
export const MAX_LIST = 5000
export const MAX_TEXT = 2_000_000
export const MAX_UPLOAD = 100 * 1024 * 1024

/** One safe path component: no separators, no dot segments, no control chars. */
export function sanitizeName(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const name = raw.trim()
  if (!name || name === "." || name === ".." || /[\\/\0]/.test(name) || /[\x00-\x1f]/.test(name)) return null
  return name.length > 255 ? null : name
}

/** Resolve rel under an already-real root; null when it escapes the root. */
export function safeJoin(rootReal: string, rel: unknown): string | null {
  if (typeof rel !== "string") return null
  const p = resolve(rootReal, rel)
  if (p !== rootReal && !p.startsWith(rootReal + sep)) return null
  return p
}

/** safeJoin + realpath; refuses paths (incl. symlink targets) outside root. */
export function resolveUnder(rootReal: string, rel: string): string | null {
  const p = safeJoin(rootReal, rel)
  if (!p) return null
  try {
    const real = realpathSync(p)
    if (real !== rootReal && !real.startsWith(rootReal + sep)) return null
    return real
  } catch {
    return null
  }
}

/** Windows-style non-colliding name: " - Copie", " (1)", " (2)"… */
export function uniqueName(dir: string, desired: string, style: "copie" | "num"): string {
  if (!existsSync(join(dir, desired))) return desired
  const ext = extname(desired)
  const base = desired.slice(0, desired.length - ext.length)
  let n = style === "copie" ? 2 : 1
  let cand = style === "copie" ? `${base} - Copie${ext}` : `${base} (1)${ext}`
  while (existsSync(join(dir, cand))) {
    cand = style === "copie" ? `${base} - Copie (${n})${ext}` : `${base} (${n})${ext}`
    n++
  }
  return cand
}

// ---------- config ----------

function jsonRoot(path: string): string | null {
  try {
    const j = JSON.parse(readFileSync(path, "utf8"))
    const v = j?.root ?? j?.configs?.root
    return typeof v === "string" && v.trim() !== "" ? v : null
  } catch {
    return null
  }
}

function realpathSafe(p: string): string | null {
  try {
    return realpathSync(p)
  } catch {
    return null
  }
}

/**
 * Root resolution: the explicit override (env) wins and is honored as-is —
 * operator intent; config-file and fallback candidates must exist and may
 * not be the filesystem root or the home directory (a config of "/" would
 * expose the whole desktop). Exported for tests.
 */
export function pickRoot(explicit: string | null | undefined, cands: Array<string | null | undefined>): string {
  const home = realpathSafe(process.env.HOME ?? "/home/agent")
  if (typeof explicit === "string" && explicit.trim() !== "") {
    const real = realpathSafe(explicit)
    if (real) return real
  }
  for (const c of cands) {
    if (typeof c !== "string" || c.trim() === "") continue
    const real = realpathSafe(c)
    if (!real || real === sep || real === home) continue
    return real
  }
  return realpathSafe(ROOT_FALLBACK) ?? ROOT_FALLBACK
}

function readRoot(): string {
  const cfgPath = join(process.env.HOME ?? "/home/agent", ".config/open-bot", `plugin-${process.env.OPEN_BOT_PLUGIN_ID ?? "file-manager"}.json`)
  return pickRoot(process.env.FILE_MANAGER_ROOT, [jsonRoot(cfgPath), ROOT_FALLBACK])
}

// ---------- API ----------

const err = (status: number, message: string) => Response.json({ error: message }, { status })

async function jsonBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const j = await req.json()
    return j && typeof j === "object" ? (j as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [])

function listEntries(rootReal: string, rel: string): Response {
  const dir = resolveUnder(rootReal, rel === "" ? "." : rel)
  if (!dir) return err(403, "path refused")
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return err(404, "not found")
  }
  names.sort((a, b) => a.localeCompare(b, "fr"))
  const entries: Array<{ name: string; dir: boolean; size: number; mtime: number }> = []
  let truncated = false
  for (const name of names) {
    if (entries.length >= MAX_LIST) {
      truncated = true
      break
    }
    try {
      const st = statSync(join(dir, name))
      entries.push({ name, dir: st.isDirectory(), size: st.size, mtime: st.mtimeMs })
    } catch {
      // broken symlink or unreadable entry: skip it
    }
  }
  return Response.json({ ok: true, path: rel, entries, truncated })
}

function fileResponse(rootReal: string, rel: string, attachment: boolean): Response {
  const p = resolveUnder(rootReal, rel)
  if (!p) return err(403, "path refused")
  let st
  try {
    st = statSync(p)
  } catch {
    return err(404, "not found")
  }
  if (!st.isFile()) return err(400, "not a file")
  const name = basename(p)
  const type = Bun.file(p).type || "application/octet-stream"
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_")
  const headers: Record<string, string> = {
    "content-type": type,
    "content-length": String(st.size),
    "x-content-type-options": "nosniff",
    "content-disposition": `${attachment ? "attachment" : "inline"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
  }
  // Inline bytes are untrusted workspace content: keep any document view
  // isolated from the page origin.
  if (!attachment) headers["content-security-policy"] = "sandbox"
  return new Response(Bun.file(p), { headers })
}

async function mkdir(rootReal: string, body: Record<string, unknown> | null): Promise<Response> {
  const dir = resolveUnder(rootReal, String(body?.dir ?? ""))
  const name = sanitizeName(body?.name)
  if (!dir || !name) return err(400, "invalid path or name")
  const target = join(dir, name)
  if (existsSync(target)) return err(409, "exists")
  try {
    mkdirSync(target)
    return Response.json({ ok: true, name })
  } catch {
    return err(500, "mkdir failed")
  }
}

async function rename(rootReal: string, body: Record<string, unknown> | null): Promise<Response> {
  const p = resolveUnder(rootReal, String(body?.path ?? ""))
  const name = sanitizeName(body?.name)
  if (!p || !name) return err(400, "invalid path or name")
  if (p === rootReal) return err(400, "cannot rename the root")
  const target = join(p, "..", name)
  if (safeJoin(rootReal, target) === null) return err(400, "invalid name")
  if (existsSync(target)) return err(409, "exists")
  try {
    renameSync(p, target)
    return Response.json({ ok: true })
  } catch {
    return err(500, "rename failed")
  }
}

async function del(rootReal: string, body: Record<string, unknown> | null): Promise<Response> {
  const paths = strArr(body?.paths)
  if (paths.length === 0) return err(400, "no paths")
  let deleted = 0
  const errors: string[] = []
  for (const rel of paths) {
    const p = resolveUnder(rootReal, rel)
    if (!p) {
      errors.push(rel)
      continue
    }
    if (p === rootReal) {
      errors.push(rel)
      continue
    }
    try {
      rmSync(p, { recursive: true, force: true })
      deleted++
    } catch {
      errors.push(rel)
    }
  }
  return Response.json({ ok: errors.length === 0, deleted, errors })
}

async function transfer(rootReal: string, body: Record<string, unknown> | null): Promise<Response> {
  const op = body?.op
  const to = resolveUnder(rootReal, String(body?.to ?? ""))
  const paths = strArr(body?.paths)
  if ((op !== "copy" && op !== "move") || !to || paths.length === 0) return err(400, "invalid transfer")
  let done = 0
  const errors: string[] = []
  for (const rel of paths) {
    const p = resolveUnder(rootReal, rel)
    if (!p || p === rootReal || p === to || to.startsWith(p + sep)) {
      errors.push(rel)
      continue
    }
    const name = uniqueName(to, basename(p), op === "copy" ? "copie" : "num")
    try {
      if (op === "move") renameSync(p, join(to, name))
      else cpSync(p, join(to, name), { recursive: true })
      done++
    } catch {
      errors.push(rel)
    }
  }
  return Response.json({ ok: errors.length === 0, done, errors })
}

async function upload(rootReal: string, req: Request): Promise<Response> {
  let form: FormData
  try {
    form = await req.formData()
  } catch {
    return err(400, "invalid form")
  }
  const dir = resolveUnder(rootReal, String(form.get("dir") ?? ""))
  if (!dir) return err(400, "invalid dir")
  const files = form.getAll("files").filter((f): f is File => f instanceof File)
  if (files.length === 0) return err(400, "no files")
  const saved: string[] = []
  const errors: string[] = []
  for (const f of files) {
    const name = sanitizeName(f.name) ?? "fichier"
    if (f.size > MAX_UPLOAD) {
      errors.push(name)
      continue
    }
    try {
      const dest = join(dir, uniqueName(dir, name, "num"))
      await Bun.write(dest, f)
      saved.push(basename(dest))
    } catch {
      errors.push(name)
    }
  }
  return Response.json({ ok: errors.length === 0, saved, errors })
}

function readText(rootReal: string, rel: string): Response {
  const p = resolveUnder(rootReal, rel)
  if (!p) return err(403, "path refused")
  let st
  try {
    st = statSync(p)
  } catch {
    return err(404, "not found")
  }
  if (!st.isFile()) return err(400, "not a file")
  const f = Bun.file(p)
  const truncated = st.size > MAX_TEXT
  return f
    .slice(0, MAX_TEXT)
    .text()
    .then((text) => Response.json({ ok: true, size: st.size, truncated, text }))
    .catch(() => err(500, "read failed"))
}

function api(req: Request, url: URL): Promise<Response> | Response {
  const rootReal = readRoot()
  // searchParams already percent-decodes once; decoding again would throw on
  // literal % in file names.
  const rel = (k: string) => url.searchParams.get(k) ?? ""
  // Only ping/info are reachable with the page token alone; everything that
  // touches the filesystem requires the dashboard owner token.
  const open = url.pathname === "/api/ping" || url.pathname === "/api/info"
  if (!open && !ownerAuthorized(req)) return err(403, "owner token required")
  switch (`${req.method} ${url.pathname}`) {
    case "GET /api/ping":
      return Response.json({ pong: Date.now() })
    case "GET /api/info": {
      const l = (req.headers.get("x-open-bot-language") ?? "").toLowerCase()
      return Response.json({
        ok: true,
        lang: l.startsWith("en") ? "en" : "fr",
        root: basename(rootReal),
        maxUpload: MAX_UPLOAD,
        maxText: MAX_TEXT,
      })
    }
    case "GET /api/list":
      return listEntries(rootReal, rel("path"))
    case "GET /api/read":
      return readText(rootReal, rel("path"))
    case "GET /api/raw":
      return fileResponse(rootReal, rel("path"), false)
    case "GET /api/download":
      return fileResponse(rootReal, rel("path"), true)
    case "POST /api/mkdir":
      return jsonBody(req).then((b) => mkdir(rootReal, b))
    case "POST /api/rename":
      return jsonBody(req).then((b) => rename(rootReal, b))
    case "POST /api/delete":
      return jsonBody(req).then((b) => del(rootReal, b))
    case "POST /api/transfer":
      return jsonBody(req).then((b) => transfer(rootReal, b))
    case "POST /api/upload":
      return upload(rootReal, req)
    default:
      return err(404, "not found")
  }
}

// The "/" route branches on the mode: the HTML import is only valid as a
// static routes value, so pick the table before the server starts.
const uiRoutes = process.env.OPEN_BOT_PAGE_UI
  ? {
      "/": () =>
        new Response(Bun.file(process.env.OPEN_BOT_PAGE_UI as string), {
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    }
  : { "/": await import("./index.html").then((m) => m.default) }

if (import.meta.main) {
  Bun.serve({
    port,
    routes: uiRoutes,
    maxRequestBodySize: 128 * 1024 * 1024,
    fetch(req) {
      const url = new URL(req.url)
      // /healthz is the control plane's readiness probe.
      if (url.pathname === "/healthz") return new Response("ok")
      if (!authorized(req)) return new Response("unauthorized", { status: 401 })
      return api(req, url)
    },
  })
}
