// Plugin smoke test — `bun test` from the plugin root (ob-plugin doctor runs
// it automatically when *.test.ts files exist). Keep it fast and hermetic:
// manifest checks, the framework contract (zero-port) and bilingual tour
// assertions. Route behaviors live in server.test.ts, pure helpers in
// paths.test.ts.
import { describe, expect, test } from "bun:test"
import { createPluginTestHarness, verifyPluginServer } from "@open-bot/plugin-server"
import { readFileSync } from "node:fs"
import { app } from "./server/server.ts"
import { kindOf } from "./server/viewer.ts"

type Manifest = {
  id?: unknown
  version?: unknown
  compatibility?: { minApiVersion?: unknown }
  files?: { name: string; source: string }[]
  dashboard?: {
    pages?: { entry?: string }
    tabs?: { id?: string; kind?: string }[]
    tours?: { id?: string; source?: string; trigger?: string }[]
    tourTargets?: { target?: string }[]
    commands?: { id?: unknown; title?: unknown; tab?: unknown }[]
    fileHandlers?: { command?: unknown; mode?: unknown; extensions?: unknown }[]
    resources?: unknown
  }
}

const manifest = JSON.parse(
  readFileSync(new URL("./open-bot.plugin.json", import.meta.url), "utf8"),
) as Manifest

describe("plugin smoke", () => {
  test("manifest is well-formed and framework-ready", () => {
    expect(manifest.id).toBeString()
    expect(manifest.version).toBeString()
    expect(manifest.compatibility?.minApiVersion).toBe("1.1.0")
  })

  test("every declared files[] source exists on disk", () => {
    for (const file of manifest.files ?? []) {
      expect(
        () => readFileSync(new URL(`./${file.source}`, import.meta.url)),
        `files[] source ${file.source} is missing from the checkout`,
      ).not.toThrow()
    }
  })

  test("page server entry is a declared files[] name", () => {
    const entry = manifest.dashboard?.pages?.entry
    if (!entry) return
    expect(
      (manifest.files ?? []).some((file) => file.name === entry),
    ).toBe(true)
  })

  test("file extension API: command, open handlers and share capability", () => {
    const dash = manifest.dashboard as {
      commands?: { id?: unknown; title?: unknown; tab?: unknown }[]
      fileHandlers?: { command?: unknown; mode?: unknown; extensions?: unknown }[]
      resources?: unknown
    }
    const commands = dash.commands ?? []
    const ids = new Set(commands.map((c) => String(c.id)))
    expect(ids.has("open-file")).toBe(true)
    for (const c of commands) {
      expect(typeof c.title).toBe("string")
      expect((c.title as string).length).toBeGreaterThan(0)
      expect(c.tab).toBe("files") // thread-independent target, as handlers require
    }
    const handlers = dash.fileHandlers ?? []
    expect(handlers.length).toBeGreaterThan(0)
    expect(handlers.length).toBeLessThanOrEqual(16)
    const seen = new Set<string>()
    const extRe = /^\.[a-z0-9]{1,16}$/
    for (const h of handlers) {
      expect(ids.has(String(h.command)), `handler references undeclared command ${String(h.command)}`).toBe(true)
      expect(h.mode).toBe("open")
      const exts = (h.extensions as string[]) ?? []
      expect(exts.length).toBeGreaterThan(0)
      expect(exts.length).toBeLessThanOrEqual(16)
      for (const e of exts) {
        expect(extRe.test(e), `invalid extension ${e}`).toBe(true)
        expect(seen.has(e), `duplicate extension ${e}`).toBe(false)
        seen.add(e)
        expect(kindOf(`fichier${e}`), `declared extension ${e} has no viewer preview`).not.toBe("binary")
      }
    }
    expect(dash.resources).toEqual(["share"])
  })

  test("open-with defaults: synced database schema and client surface", () => {
    const dash = manifest.dashboard as {
      database?: {
        tables?: { name?: unknown; columns?: { name?: unknown; type?: unknown; primaryKey?: unknown; notNull?: unknown }[] }[]
      }
    }
    const tables = dash.database?.tables ?? []
    expect(tables.length).toBe(1)
    const t0 = tables[0] ?? {}
    expect(t0.name).toBe("file_defaults")
    const cols = t0.columns ?? []
    const col = (n: string) => cols.find((c) => c.name === n)
    expect(col("ext")?.type).toBe("text")
    expect(col("ext")?.primaryKey).toBe(true)
    expect(col("target")?.type).toBe("text")
    expect(col("target")?.notNull).toBe(true)
    expect(col("updated_at")?.type).toBe("integer")
    const appTs = readFileSync(new URL("./server/app.ts", import.meta.url), "utf8")
    expect(appTs).toContain("INSERT OR REPLACE INTO file_defaults")
    expect(appTs).toContain("DELETE FROM file_defaults WHERE ext = ?")
    expect(appTs).toContain("openbot?.db?.onChange")
    expect(appTs).toContain("chooseAnotherApp")
    expect(appTs).toContain('data-a="once"')
    expect(appTs).toContain("defaultsFor")
  })
})

describe("framework contract", () => {
  test("server passes the framework contract and selfTest", async () => {
    const result = await verifyPluginServer(app)
    expect(result.ok, JSON.stringify(result.checks)).toBe(true)
  })

  test("routes enforce owner auth", async () => {
    const t = await createPluginTestHarness(app)
    try {
      expect((await t.fetch("/api/ping")).status).toBe(401)
      expect((await t.fetch("/api/ping", { auth: "page" })).status).toBe(403)
      expect((await t.fetch("/api/ping", { auth: "owner" })).status).toBe(200)
    } finally {
      await t.close()
    }
  })
})

describe("guided tour", () => {
  type Step = {
    id?: unknown
    page?: unknown
    target?: unknown
    title?: unknown
    description?: unknown
  }
  const tour = JSON.parse(readFileSync(new URL("./tour.json", import.meta.url), "utf8")) as {
    id?: unknown
    version?: unknown
    title?: unknown
    steps?: Step[]
  }
  const isBilingual = (v: unknown): boolean => {
    const o = v as { fr?: unknown; en?: unknown } | null
    return typeof o?.fr === "string" && (o.fr as string).length > 0 && typeof o?.en === "string" && (o.en as string).length > 0
  }

  test("tour is bilingual, versioned and targets the app tab", () => {
    expect(tour.id).toBe("fm-tour")
    expect(tour.version).toBeGreaterThanOrEqual(1)
    expect(isBilingual(tour.title)).toBe(true)
    expect((tour.steps ?? []).length).toBeGreaterThan(0)
  })

  test("manifest declares the tour and the app tab", () => {
    expect((manifest.dashboard?.tours ?? []).some((tr) => tr.id === tour.id && tr.source === "tour.json")).toBe(true)
    expect((manifest.dashboard?.tabs ?? []).some((tab) => tab.id === "files" && tab.kind === "app")).toBe(true)
  })

  test("every step is bilingual, on app:files, with unique slugs and a target", () => {
    const slugs = new Set<string>()
    for (const step of tour.steps ?? []) {
      expect(step.page).toBe("app:files")
      expect(typeof step.target).toBe("string")
      expect((step.target as string).length).toBeGreaterThan(0)
      expect(isBilingual(step.title)).toBe(true)
      expect(isBilingual(step.description)).toBe(true)
      expect(typeof step.id).toBe("string")
      expect(slugs.has(step.id as string)).toBe(false)
      slugs.add(step.id as string)
    }
  })

  test("tour steps and tourTargets match the UI's data-ob-tour controls", () => {
    const html = readFileSync(new URL("./server/index.html", import.meta.url), "utf8")
    const inHtml = (target: string) => html.includes(`data-ob-tour="${target}"`)
    // every tour step targets a real control
    for (const step of tour.steps ?? []) {
      expect(inHtml(step.target as string), `tour step target ${step.target} has no data-ob-tour in index.html`).toBe(true)
    }
    // tourTargets documents every step target and only real controls
    const targets = manifest.dashboard?.tourTargets ?? []
    expect(targets.length).toBeGreaterThan(0)
    const stepTargets = new Set((tour.steps ?? []).map((s) => s.target as string))
    const docTargets = new Set<string>()
    for (const tt of targets) {
      expect(inHtml(tt.target as string), `tourTargets ${tt.target} has no data-ob-tour in index.html`).toBe(true)
      docTargets.add(tt.target as string)
    }
    for (const st of stepTargets) {
      expect(docTargets.has(st), `tour step ${st} is not documented in dashboard.tourTargets`).toBe(true)
    }
  })

  test("guided tour replay control is shipped and feature-checked", () => {
    const html = readFileSync(new URL("./server/index.html", import.meta.url), "utf8")
    expect(html).toContain('id="btn-tour"')
    const appTs = readFileSync(new URL("./server/app.ts", import.meta.url), "utf8")
    expect(appTs).toContain("tours?.offer")
    expect(appTs).toContain('"fm-tour"')
  })
})
