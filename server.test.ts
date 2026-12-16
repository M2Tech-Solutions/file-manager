// Server route tests on a throwaway instance: hermetic, loopback only,
// FILE_MANAGER_ROOT pointed at a fresh temp directory.
import { describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const PORT = 4893 // throwaway, never the 4740-4759 live range

async function spawnServer() {
  const dataDir = mkdtempSync(join(tmpdir(), "fm-server-test-"))
  const token = crypto.randomUUID()
  const owner = crypto.randomUUID()
  // fixture workspace content
  mkdirSync(join(dataDir, "sub"))
  writeFileSync(join(dataDir, "a.txt"), "hello fm")
  writeFileSync(join(dataDir, "sub", "b.txt"), "bee")
  const proc = Bun.spawn(["bun", "server/server.ts"], {
    cwd: import.meta.dir,
    env: {
      HOME: dataDir,
      PATH: process.env.PATH,
      OPEN_BOT_PAGE_PORT: String(PORT),
      OPEN_BOT_PAGE_TOKEN: token,
      OPEN_BOT_PAGE_OWNER_TOKEN: owner,
      FILE_MANAGER_ROOT: dataDir,
    },
    stdout: "ignore",
    stderr: "ignore",
  })
  const base = `http://127.0.0.1:${PORT}`
  const auth = { "x-open-bot-page-token": token, "x-open-bot-owner-token": owner }
  const pageOnly = { "x-open-bot-page-token": token }
  let up = false
  for (let i = 0; i < 50 && !up; i++) {
    up = await fetch(`${base}/healthz`).then((r) => r.ok).catch(() => false)
    if (!up) await Bun.sleep(100)
  }
  return { proc, base, auth, pageOnly, dataDir }
}

describe("file-manager server", () => {
  test("healthz, auth, listing, confinement, upload, transfer, delete", async () => {
    const { proc, base, auth, pageOnly, dataDir } = await spawnServer()
    try {
      expect(await fetch(`${base}/healthz`).then((r) => r.ok)).toBe(true)

      // no token → 401
      expect((await fetch(`${base}/api/list?path=`)).status).toBe(401)

      // page token alone never touches the filesystem (owner-only routes)
      expect((await fetch(`${base}/api/list?path=`, { headers: pageOnly })).status).toBe(403)
      expect((await fetch(`${base}/api/delete`, { method: "POST", headers: { ...pageOnly, "content-type": "application/json" }, body: JSON.stringify({ paths: ["a.txt"] }) })).status).toBe(403)
      // ping/info stay reachable with the page token alone
      expect((await fetch(`${base}/api/ping`, { headers: pageOnly })).status).toBe(200)

      // info + language header
      const info = (await fetch(`${base}/api/info`, { headers: { ...auth, "x-open-bot-language": "fr-CA" } }).then((r) => r.json())) as { lang: string }
      expect(info.lang).toBe("fr")

      // happy listing
      const list = (await fetch(`${base}/api/list?path=`, { headers: auth }).then((r) => r.json())) as {
        ok: boolean
        entries: { name: string; dir: boolean }[]
      }
      expect(list.ok).toBe(true)
      expect(list.entries.some((e) => e.name === "a.txt" && !e.dir)).toBe(true)
      expect(list.entries.some((e) => e.name === "sub" && e.dir)).toBe(true)

      // hostile: traversal refused
      expect((await fetch(`${base}/api/list?path=..%2F..%2F..%2Fetc`, { headers: auth })).status).toBe(403)
      expect((await fetch(`${base}/api/list?path=%2Fetc`, { headers: auth })).status).toBe(403)
      expect((await fetch(`${base}/api/read?path=..%2F..%2F..%2Fetc%2Fpasswd`, { headers: auth })).status).toBe(403)

      // mkdir + collision
      const mk = await fetch(`${base}/api/mkdir`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ dir: "", name: "nouveau" }),
      })
      expect(mk.status).toBe(200)
      const mkDup = await fetch(`${base}/api/mkdir`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ dir: "", name: "nouveau" }),
      })
      expect(mkDup.status).toBe(409)
      // mkdir with a pathy name is refused
      const mkBad = await fetch(`${base}/api/mkdir`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ dir: "", name: "x/y" }),
      })
      expect(mkBad.status).toBe(400)

      // upload
      const fd = new FormData()
      fd.append("dir", "nouveau")
      fd.append("files", new File([new TextEncoder().encode("importé")], "doc.txt", { type: "text/plain" }))
      const up = (await fetch(`${base}/api/upload`, { method: "POST", headers: auth, body: fd }).then((r) => r.json())) as { saved: string[] }
      expect(up.saved).toEqual(["doc.txt"])
      expect(readFileSync(join(dataDir, "nouveau", "doc.txt"), "utf8")).toBe("importé")
      // upload refusing a traversal dir
      const fdBad = new FormData()
      fdBad.append("dir", "../../outside")
      fdBad.append("files", new File(["x"], "x.txt", { type: "text/plain" }))
      expect((await fetch(`${base}/api/upload`, { method: "POST", headers: auth, body: fdBad })).status).toBe(400)

      // transfer copy: no conflict keeps the name; a second copy gets Windows " - Copie"
      const cp = (await fetch(`${base}/api/transfer`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ op: "copy", paths: ["a.txt"], to: "nouveau" }),
      }).then((r) => r.json())) as { done: number }
      expect(cp.done).toBe(1)
      expect(existsSync(join(dataDir, "nouveau", "a.txt"))).toBe(true)
      const cp2 = (await fetch(`${base}/api/transfer`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ op: "copy", paths: ["a.txt"], to: "nouveau" }),
      }).then((r) => r.json())) as { done: number }
      expect(cp2.done).toBe(1)
      expect(existsSync(join(dataDir, "nouveau", "a - Copie.txt"))).toBe(true)
      expect(existsSync(join(dataDir, "a.txt"))).toBe(true)

      // transfer move refused into itself
      const selfMove = (await fetch(`${base}/api/transfer`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ op: "move", paths: ["sub"], to: "sub" }),
      }).then((r) => r.json())) as { done: number }
      expect(selfMove.done).toBe(0)
      expect(existsSync(join(dataDir, "sub", "b.txt"))).toBe(true)

      // read + raw + download
      const rd = (await fetch(`${base}/api/read?path=a.txt`, { headers: auth }).then((r) => r.json())) as { text: string }
      expect(rd.text).toBe("hello fm")
      const dl = await fetch(`${base}/api/download?path=a.txt`, { headers: auth })
      expect(dl.headers.get("content-disposition").startsWith("attachment")).toBe(true)
      expect(await dl.text()).toBe("hello fm")
      const raw = await fetch(`${base}/api/raw?path=a.txt`, { headers: auth })
      expect(raw.headers.get("content-type")).toContain("text/plain")

      // delete
      const del = (await fetch(`${base}/api/delete`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ paths: ["nouveau"] }),
      }).then((r) => r.json())) as { deleted: number }
      expect(del.deleted).toBe(1)
      expect(existsSync(join(dataDir, "nouveau"))).toBe(false)
      // root deletion refused
      const delRoot = (await fetch(`${base}/api/delete`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ paths: ["."] }),
      }).then((r) => r.json())) as { deleted: number }
      expect(delRoot.deleted).toBe(0)
      expect(existsSync(join(dataDir, "a.txt"))).toBe(true)
    } finally {
      proc.kill()
      await proc.exited
    }
  }, 20_000)
})
