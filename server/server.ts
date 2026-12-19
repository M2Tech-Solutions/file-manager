// File Manager page server — a Windows-11-style explorer over this desktop's
// filesystem, built on @open-bot/plugin-server: auth (owner token required for
// every route), opaque-frame CORS, /healthz, the frozen OPEN_BOT_PAGE_UI
// branch vs the live index.html bundle, and shutdown are enforced by the host
// runtime. All paths the client sends are relative to the configured root
// (default /home/agent/workspace) and are re-validated on every request.
// Plugin setting: settings.root (read fresh per request). Env:
// FILE_MANAGER_ROOT is a test-only override for the root directory; the
// framework consumes OPEN_BOT_PAGE_PORT, OPEN_BOT_PAGE_TOKEN,
// OPEN_BOT_PAGE_OWNER_TOKEN, OPEN_BOT_PAGE_UI and OPEN_BOT_PLUGIN_ID itself.

import { definePluginServer, HttpError, servePlugin } from "@open-bot/plugin-server"
import type { PluginRequestContext } from "@open-bot/plugin-server"
import { readdirSync, statSync, mkdirSync, renameSync, rmSync, cpSync, existsSync, realpathSync } from "node:fs"
import { join, resolve, sep, basename, extname } from "node:path"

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

// ---------- config ----------

type Settings = { root?: string }

/** Fresh config read per request; null when unset or not a non-empty string. */
function configuredRoot(ctx: PluginRequestContext): string | null {
  const root = ctx.config.read<Settings>().settings?.root
  return typeof root === "string" && root.trim() !== "" ? root : null
}

function rootFor(ctx: PluginRequestContext): string {
  return pickRoot(process.env.FILE_MANAGER_ROOT, [configuredRoot(ctx), ROOT_FALLBACK])
}

// ---------- shared request helpers ----------

const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [])

// searchParams already percent-decodes once; decoding again would throw on
// literal % in file names.
const relParam = (ctx: PluginRequestContext, k: string) => ctx.url.searchParams.get(k) ?? ""

async function jsonBody(ctx: PluginRequestContext): Promise<Record<string, unknown>> {
  const body = await ctx.json<unknown>()
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
}

// ---------- API handlers ----------

function listEntries(ctx: PluginRequestContext): Response {
  const rootReal = rootFor(ctx)
  const dir = resolveUnder(rootReal, relParam(ctx, "path") || ".")
  if (!dir) throw new HttpError(403, "path refused")
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    throw new HttpError(404, "not found")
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
  return Response.json({ ok: true, path: relParam(ctx, "path"), root: rootFor(ctx), entries, truncated })
}

function fileResponse(ctx: PluginRequestContext, rel: string, attachment: boolean): Response {
  const rootReal = rootFor(ctx)
  const p = resolveUnder(rootReal, rel)
  if (!p) throw new HttpError(403, "path refused")
  let st
  try {
    st = statSync(p)
  } catch {
    throw new HttpError(404, "not found")
  }
  if (!st.isFile()) throw new HttpError(400, "not a file")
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

async function mkdirEntry(ctx: PluginRequestContext): Promise<Response> {
  const rootReal = rootFor(ctx)
  const body = await jsonBody(ctx)
  const dir = resolveUnder(rootReal, String(body?.dir ?? ""))
  const name = sanitizeName(body?.name)
  if (!dir || !name) throw new HttpError(400, "invalid path or name")
  const target = join(dir, name)
  if (existsSync(target)) throw new HttpError(409, "exists")
  try {
    mkdirSync(target)
    return Response.json({ ok: true, name })
  } catch {
    throw new HttpError(500, "mkdir failed")
  }
}

async function renameEntry(ctx: PluginRequestContext): Promise<Response> {
  const rootReal = rootFor(ctx)
  const body = await jsonBody(ctx)
  const p = resolveUnder(rootReal, String(body?.path ?? ""))
  const name = sanitizeName(body?.name)
  if (!p || !name) throw new HttpError(400, "invalid path or name")
  if (p === rootReal) throw new HttpError(400, "cannot rename the root")
  const target = join(p, "..", name)
  if (safeJoin(rootReal, target) === null) throw new HttpError(400, "invalid name")
  if (existsSync(target)) throw new HttpError(409, "exists")
  try {
    renameSync(p, target)
    return Response.json({ ok: true })
  } catch {
    throw new HttpError(500, "rename failed")
  }
}

async function deleteEntries(ctx: PluginRequestContext): Promise<Response> {
  const rootReal = rootFor(ctx)
  const body = await jsonBody(ctx)
  const paths = strArr(body?.paths)
  if (paths.length === 0) throw new HttpError(400, "no paths")
  let deleted = 0
  const errors: string[] = []
  for (const rel of paths) {
    const p = resolveUnder(rootReal, rel)
    if (!p || p === rootReal) {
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

async function transferEntries(ctx: PluginRequestContext): Promise<Response> {
  const rootReal = rootFor(ctx)
  const body = await jsonBody(ctx)
  const op = body?.op
  const to = resolveUnder(rootReal, String(body?.to ?? ""))
  const paths = strArr(body?.paths)
  if ((op !== "copy" && op !== "move") || !to || paths.length === 0) throw new HttpError(400, "invalid transfer")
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

async function uploadFiles(ctx: PluginRequestContext): Promise<Response> {
  const rootReal = rootFor(ctx)
  let form: FormData
  try {
    form = await ctx.req.formData()
  } catch {
    throw new HttpError(400, "invalid form")
  }
  const dir = resolveUnder(rootReal, String(form.get("dir") ?? ""))
  if (!dir) throw new HttpError(400, "invalid dir")
  const files = form.getAll("files").filter((f): f is File => f instanceof File)
  if (files.length === 0) throw new HttpError(400, "no files")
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

function readText(ctx: PluginRequestContext, rel: string): Response | Promise<Response> {
  const rootReal = rootFor(ctx)
  const p = resolveUnder(rootReal, rel)
  if (!p) throw new HttpError(403, "path refused")
  let st
  try {
    st = statSync(p)
  } catch {
    throw new HttpError(404, "not found")
  }
  if (!st.isFile()) throw new HttpError(400, "not a file")
  const f = Bun.file(p)
  const truncated = st.size > MAX_TEXT
  return f
    .slice(0, MAX_TEXT)
    .text()
    .then((text) => Response.json({ ok: true, size: st.size, truncated, text }))
    .catch(() => {
      throw new HttpError(500, "read failed")
    })
}

// ---------- server ----------

export const app = definePluginServer({
  ui: {
    routes: ["/"],
    html: () => import("./index.html"),
  },

  // Every route is owner-only (the framework default): a page token alone
  // never touches user files. No publicRoutes are declared.
  routes: {
    "GET /api/ping": () => Response.json({ pong: Date.now() }),
    "GET /api/info": (ctx) =>
      Response.json({
        ok: true,
        lang: ctx.lang.toLowerCase().startsWith("en") ? "en" : "fr",
        root: basename(rootFor(ctx)),
        maxUpload: MAX_UPLOAD,
        maxText: MAX_TEXT,
      }),
    "GET /api/list": (ctx) => listEntries(ctx),
    "GET /api/read": (ctx) => readText(ctx, relParam(ctx, "path")),
    "GET /api/raw": (ctx) => fileResponse(ctx, relParam(ctx, "path"), false),
    "GET /api/download": (ctx) => fileResponse(ctx, relParam(ctx, "path"), true),
    "POST /api/mkdir": (ctx) => mkdirEntry(ctx),
    "POST /api/rename": (ctx) => renameEntry(ctx),
    "POST /api/delete": (ctx) => deleteEntries(ctx),
    "POST /api/transfer": (ctx) => transferEntries(ctx),
    "POST /api/upload": (ctx) => uploadFiles(ctx),
  },

  // Hermetic: zero filesystem reads, zero network, zero subprocesses.
  async selfTest(t) {
    await t.check("ping answers the owner", async () => {
      const res = await t.fetch("/api/ping", { auth: "owner" })
      t.assertEqual(res.status, 200)
      const data = (await res.json()) as { pong?: unknown }
      t.assert(typeof data.pong === "number")
    })
    await t.check("anonymous requests are rejected", async () => {
      t.assertEqual((await t.fetch("/api/ping")).status, 401)
    })
    await t.check("page token alone never reaches owner routes", async () => {
      t.assertEqual((await t.fetch("/api/ping", { auth: "page" })).status, 403)
      t.assertEqual((await t.fetch("/api/list?path=", { auth: "page" })).status, 403)
      t.assertEqual((await t.fetch("/api/delete", { auth: "page", method: "POST", body: { paths: ["x"] } })).status, 403)
    })
    await t.check("path helpers refuse traversal", () => {
      t.assertEqual(sanitizeName("../evil"), null)
      t.assertEqual(sanitizeName("rapport.pdf"), "rapport.pdf")
      t.assertEqual(safeJoin("/tmp/fm-root", "../../etc"), null)
      t.assertEqual(safeJoin("/tmp/fm-root", "a/b.txt"), "/tmp/fm-root/a/b.txt")
    })
  },
})

if (import.meta.main) {
  await servePlugin(app)
}
