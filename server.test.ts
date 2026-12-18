// Server route tests on the zero-port framework harness: hermetic, no sockets,
// FILE_MANAGER_ROOT pointed at a fresh temp directory (the env is restored and
// the temp path is asserted to live under the OS tmpdir before any cleanup).
import { describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createPluginTestHarness } from "@open-bot/plugin-server"
import type { PluginTestHarness } from "@open-bot/plugin-server"
import { app } from "./server/server.ts"

const PREV_ROOT = process.env.FILE_MANAGER_ROOT

function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "fm-server-test-"))
  mkdirSync(join(dir, "sub"))
  writeFileSync(join(dir, "a.txt"), "hello fm")
  writeFileSync(join(dir, "sub", "b.txt"), "bee")
  return dir
}

function setRoot(dir: string): void {
  process.env.FILE_MANAGER_ROOT = dir
}

function restoreRoot(): void {
  if (PREV_ROOT === undefined) delete process.env.FILE_MANAGER_ROOT
  else process.env.FILE_MANAGER_ROOT = PREV_ROOT
}

function cleanup(dir: string): void {
  if (dir.startsWith(tmpdir())) rmSync(dir, { recursive: true, force: true })
}

async function withHarness(dir: string, run: (t: PluginTestHarness) => Promise<void>): Promise<void> {
  setRoot(dir)
  const t = await createPluginTestHarness(app, { pluginId: "file-manager" })
  try {
    await run(t)
  } finally {
    await t.close()
    restoreRoot()
    cleanup(dir)
  }
}

/** Multipart body for POST /api/upload (the harness passes Uint8Array through). */
function multipart(dir: string, filename: string, content: string, boundary = "fmtestboundary"): Uint8Array {
  const body =
    `--${boundary}\r\nContent-Disposition: form-data; name="dir"\r\n\r\n${dir}\r\n` +
    `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${filename}"\r\nContent-Type: text/plain\r\n\r\n${content}\r\n` +
    `--${boundary}--\r\n`
  return new TextEncoder().encode(body)
}

describe("file-manager routes", () => {
  test("auth boundaries, listing, confinement, info, read/raw/download", async () => {
    const root = fixture()
    await withHarness(root, async (t) => {
      // no token → 401
      expect((await t.fetch("/api/ping")).status).toBe(401)
      // page token alone never touches the filesystem (owner-only routes)
      expect((await t.fetch("/api/list?path=", { auth: "page" })).status).toBe(403)
      expect(
        (await t.fetch("/api/delete", { method: "POST", auth: "page", body: { paths: ["a.txt"] } })).status,
      ).toBe(403)

      // info + language header
      const info = (await t.fetch("/api/info", { auth: "owner", lang: "fr-CA" }).then((r) => r.json())) as { lang: string; root: string }
      expect(info.lang).toBe("fr")
      expect(root.startsWith(tmpdir())).toBe(true) // data-safety: fixture under tmpdir
      expect(info.root).not.toBe("")
      const infoEn = (await t.fetch("/api/info", { auth: "owner", lang: "en-US" }).then((r) => r.json())) as { lang: string }
      expect(infoEn.lang).toBe("en")

      // happy listing
      const list = (await t.fetch("/api/list?path=", { auth: "owner" }).then((r) => r.json())) as {
        ok: boolean
        entries: { name: string; dir: boolean }[]
      }
      expect(list.ok).toBe(true)
      expect(list.entries.some((e) => e.name === "a.txt" && !e.dir)).toBe(true)
      expect(list.entries.some((e) => e.name === "sub" && e.dir)).toBe(true)

      // hostile: traversal refused
      expect((await t.fetch("/api/list?path=..%2F..%2F..%2Fetc", { auth: "owner" })).status).toBe(403)
      expect((await t.fetch("/api/list?path=%2Fetc", { auth: "owner" })).status).toBe(403)
      expect((await t.fetch("/api/read?path=..%2F..%2F..%2Fetc%2Fpasswd", { auth: "owner" })).status).toBe(403)
      expect((await t.fetch("/api/list?path=sub", { auth: "owner" })).status).toBe(200)

      // read + raw + download
      const rd = (await t.fetch("/api/read?path=a.txt", { auth: "owner" }).then((r) => r.json())) as { text: string }
      expect(rd.text).toBe("hello fm")
      // missing entries are refused by the realpath confinement (v0.2.1 parity:
      // resolveUnder returns null before statSync can answer 404)
      expect((await t.fetch("/api/read?path=missing.txt", { auth: "owner" })).status).toBe(403)
      const dl = await t.fetch("/api/download?path=a.txt", { auth: "owner" })
      expect(dl.headers.get("content-disposition")?.startsWith("attachment")).toBe(true)
      expect(await dl.text()).toBe("hello fm")
      const raw = await t.fetch("/api/raw?path=a.txt", { auth: "owner" })
      expect(raw.headers.get("content-type")?.includes("text/plain")).toBe(true)
    })
  })

  test("mkdir, upload, transfer copy/move, rename", async () => {
    const root = fixture()
    await withHarness(root, async (t) => {
      // mkdir + collision
      const mk = await t.fetch("/api/mkdir", { method: "POST", auth: "owner", body: { dir: "", name: "nouveau" } })
      expect(mk.status).toBe(200)
      const mkDup = await t.fetch("/api/mkdir", { method: "POST", auth: "owner", body: { dir: "", name: "nouveau" } })
      expect(mkDup.status).toBe(409)
      // mkdir with a pathy name is refused
      const mkBad = await t.fetch("/api/mkdir", { method: "POST", auth: "owner", body: { dir: "", name: "x/y" } })
      expect(mkBad.status).toBe(400)

      // upload
      const up = (await t.fetch("/api/upload", {
        method: "POST",
        auth: "owner",
        headers: { "content-type": "multipart/form-data; boundary=fmtestboundary" },
        body: multipart("nouveau", "doc.txt", "importé"),
      }).then((r) => r.json())) as { saved: string[] }
      expect(up.saved).toEqual(["doc.txt"])
      expect(readFileSync(join(root, "nouveau", "doc.txt"), "utf8")).toBe("importé")
      // second upload of the same name gets a Windows-style (1) suffix
      const up2 = (await t.fetch("/api/upload", {
        method: "POST",
        auth: "owner",
        headers: { "content-type": "multipart/form-data; boundary=fmtestboundary" },
        body: multipart("nouveau", "doc.txt", "deux"),
      }).then((r) => r.json())) as { saved: string[] }
      expect(up2.saved).toEqual(["doc (1).txt"])
      // upload refusing a traversal dir
      const badDir = new TextEncoder().encode(
        `--fmtestboundary\r\nContent-Disposition: form-data; name="dir"\r\n\r\n../../outside\r\n` +
          `--fmtestboundary\r\nContent-Disposition: form-data; name="files"; filename="x.txt"\r\n\r\nx\r\n--fmtestboundary--\r\n`,
      )
      expect(
        (
          await t.fetch("/api/upload", {
            method: "POST",
            auth: "owner",
            headers: { "content-type": "multipart/form-data; boundary=fmtestboundary" },
            body: badDir,
          })
        ).status,
      ).toBe(400)

      // transfer copy: no conflict keeps the name; a second copy gets " - Copie"
      const cp = (await t.fetch("/api/transfer", {
        method: "POST",
        auth: "owner",
        body: { op: "copy", paths: ["a.txt"], to: "nouveau" },
      }).then((r) => r.json())) as { done: number }
      expect(cp.done).toBe(1)
      expect(existsSync(join(root, "nouveau", "a.txt"))).toBe(true)
      const cp2 = (await t.fetch("/api/transfer", {
        method: "POST",
        auth: "owner",
        body: { op: "copy", paths: ["a.txt"], to: "nouveau" },
      }).then((r) => r.json())) as { done: number }
      expect(cp2.done).toBe(1)
      expect(existsSync(join(root, "nouveau", "a - Copie.txt"))).toBe(true)
      expect(existsSync(join(root, "a.txt"))).toBe(true)

      // transfer move refused into itself
      const selfMove = (await t.fetch("/api/transfer", {
        method: "POST",
        auth: "owner",
        body: { op: "move", paths: ["sub"], to: "sub" },
      }).then((r) => r.json())) as { done: number }
      expect(selfMove.done).toBe(0)
      expect(existsSync(join(root, "sub", "b.txt"))).toBe(true)

      // rename: happy path, collision and hostile name
      const rn = await t.fetch("/api/rename", { method: "POST", auth: "owner", body: { path: "a.txt", name: "renamed.txt" } })
      expect(rn.status).toBe(200)
      expect(existsSync(join(root, "renamed.txt"))).toBe(true)
      expect(
        (await t.fetch("/api/rename", { method: "POST", auth: "owner", body: { path: "renamed.txt", name: "nouveau" } })).status,
      ).toBe(409)
      expect(
        (await t.fetch("/api/rename", { method: "POST", auth: "owner", body: { path: "renamed.txt", name: "../x" } })).status,
      ).toBe(400)
    })
  })

  test("delete, root refusal, malformed bodies", async () => {
    const root = fixture()
    await withHarness(root, async (t) => {
      const del = (await t.fetch("/api/delete", {
        method: "POST",
        auth: "owner",
        body: { paths: ["sub"] },
      }).then((r) => r.json())) as { deleted: number }
      expect(del.deleted).toBe(1)
      expect(existsSync(join(root, "sub"))).toBe(false)
      // root deletion refused
      const delRoot = (await t.fetch("/api/delete", {
        method: "POST",
        auth: "owner",
        body: { paths: ["."] },
      }).then((r) => r.json())) as { deleted: number }
      expect(delRoot.deleted).toBe(0)
      expect(existsSync(join(root, "a.txt"))).toBe(true)
      // malformed bodies degrade to 400 without crashing
      expect((await t.fetch("/api/delete", { method: "POST", auth: "owner", body: {} })).status).toBe(400)
      expect((await t.fetch("/api/transfer", { method: "POST", auth: "owner", body: {} })).status).toBe(400)
      expect((await t.fetch("/api/mkdir", { method: "POST", auth: "owner", body: {} })).status).toBe(400)
    })
  })
})
