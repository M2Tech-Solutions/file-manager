// Pure helper tests: path safety, name sanitizing, collision naming.
import { describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"
import { safeJoin, sanitizeName, uniqueName, resolveUnder, pickRoot } from "./server/server.ts"

describe("sanitizeName", () => {
  test("accepts normal names", () => {
    expect(sanitizeName("rapport.pdf")).toBe("rapport.pdf")
    expect(sanitizeName("  notes  ")).toBe("notes")
    expect(sanitizeName("Éléments (2)")).toBe("Éléments (2)")
  })
  test("rejects unsafe names", () => {
    expect(sanitizeName("")).toBeNull()
    expect(sanitizeName(".")).toBeNull()
    expect(sanitizeName("..")).toBeNull()
    expect(sanitizeName("a/b")).toBeNull()
    expect(sanitizeName("a\\b")).toBeNull()
    expect(sanitizeName("a\u0000b")).toBeNull()
    expect(sanitizeName(null)).toBeNull()
    expect(sanitizeName(42)).toBeNull()
    expect(sanitizeName("x".repeat(256))).toBeNull()
  })
})

describe("safeJoin", () => {
  const root = "/tmp/fm-root"
  test("keeps relative paths under root", () => {
    expect(safeJoin(root, "")).toBe(root)
    expect(safeJoin(root, "a")).toBe(`${root}/a`)
    expect(safeJoin(root, "a/b/c.txt")).toBe(`${root}/a/b/c.txt`)
  })
  test("refuses escapes", () => {
    expect(safeJoin(root, "..")).toBeNull()
    expect(safeJoin(root, "../etc")).toBeNull()
    expect(safeJoin(root, "a/../../etc")).toBeNull()
    expect(safeJoin(root, "/etc/passwd")).toBeNull()
    expect(safeJoin(root, "/")).toBeNull()
    expect(safeJoin(root, 123)).toBeNull()
    expect(safeJoin(root, null)).toBeNull()
  })
})

describe("resolveUnder", () => {
  test("resolves real paths and refuses symlink escapes", () => {
    const root = mkdtempSync(join(tmpdir(), "fm-test-root-"))
    const outside = mkdtempSync(join(tmpdir(), "fm-outside-"))
    const secret = join(outside, "secret.txt")
    writeFileSync(secret, "x")
    mkdirSync(join(root, "sub"))
    symlinkSync(secret, join(root, "leak"))

    expect(resolveUnder(root, "sub")).toBe(join(root, "sub"))
    // symlink pointing outside the root is refused
    expect(resolveUnder(root, "leak")).toBeNull()
    expect(resolveUnder(root, "missing")).toBeNull()
    expect(resolveUnder("/nonexistent-root", "sub")).toBeNull()
  })
})

describe("pickRoot", () => {
  test("first valid candidate wins", () => {
    const a = mkdtempSync(join(tmpdir(), "fm-pick-a-"))
    const b = mkdtempSync(join(tmpdir(), "fm-pick-b-"))
    expect(pickRoot(null, [a, b])).toBe(a)
    expect(pickRoot(null, [b, a])).toBe(b)
    expect(pickRoot(b, [a])).toBe(b) // explicit override wins even over candidates
    expect(pickRoot("/does/not/exist", [a])).toBe(a) // missing override falls through
  })
  test("config candidates refuse / and the home directory, skip missing paths", () => {
    const home = mkdtempSync(join(tmpdir(), "fm-pick-home-"))
    const good = mkdtempSync(join(tmpdir(), "fm-pick-good-"))
    const prevHome = process.env.HOME
    process.env.HOME = home
    try {
      expect(pickRoot(null, [sep, home, good])).toBe(good)
      expect(pickRoot(null, [sep, home, "/does/not/exist", good])).toBe(good)
    } finally {
      process.env.HOME = prevHome
    }
  })
  test("falls back to an absolute default workspace path", () => {
    expect(pickRoot(null, [null]).startsWith(sep)).toBe(true)
  })
})

describe("uniqueName", () => {
  test("returns desired name when free", () => {
    const dir = mkdtempSync(join(tmpdir(), "fm-uniq-"))
    expect(uniqueName(dir, "note.txt", "copie")).toBe("note.txt")
    expect(uniqueName(dir, "img.png", "num")).toBe("img.png")
  })
  test("windows-style collisions", () => {
    const dir = mkdtempSync(join(tmpdir(), "fm-uniq-"))
    writeFileSync(join(dir, "note.txt"), "x")
    expect(uniqueName(dir, "note.txt", "copie")).toBe("note - Copie.txt")
    writeFileSync(join(dir, "note - Copie.txt"), "x")
    expect(uniqueName(dir, "note.txt", "copie")).toBe("note - Copie (2).txt")
    expect(uniqueName(dir, "note.txt", "num")).toBe("note (1).txt")
    writeFileSync(join(dir, "note (1).txt"), "x")
    expect(uniqueName(dir, "note.txt", "num")).toBe("note (2).txt")
    // dirs without extension
    mkdirSync(join(dir, "Photos"))
    expect(uniqueName(dir, "Photos", "num")).toBe("Photos (1)")
  })
})
