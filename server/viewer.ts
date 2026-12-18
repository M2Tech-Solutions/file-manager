// Viewer: opens a file in a modal window based on its extension — images,
// video, audio, PDF and text/code are previewed inline; anything else gets a
// download offer. Workspace files stream from the page server (api/raw /
// api/read); files handed over by other apps render from in-memory bytes
// through blob URLs that are revoked when the modal closes.

export type Kind = "image" | "video" | "audio" | "pdf" | "text" | "binary"

/** One viewer request: a workspace file (rel) or bytes shared by another app. */
export type ViewerSpec =
  | { rel: string; name: string }
  | { name: string; bytes: ArrayBuffer | Uint8Array; mime?: string }

const IMG = ".png .jpg .jpeg .gif .webp .svg .bmp .ico .avif".split(" ")
const VID = ".mp4 .webm .mov .m4v .ogv".split(" ")
const AUD = ".mp3 .wav .ogg .oga .m4a .flac .aac .opus".split(" ")
const TXT = ".txt .md .markdown .json .js .mjs .cjs .ts .tsx .jsx .css .scss .html .htm .xml .yml .yaml .csv .tsv .log .sh .bash .zsh .py .rb .php .java .kt .c .h .cpp .hpp .cs .rs .go .sql .toml .ini .cfg .conf .env .gitignore".split(" ")
const BARE = /^(dockerfile|makefile|license|readme|changelog)$/i

export function kindOf(name: string): Kind {
  const low = name.toLowerCase()
  if (BARE.test(low)) return "text"
  const dot = low.lastIndexOf(".")
  if (dot < 0) return "binary"
  const ext = low.slice(dot)
  if (IMG.includes(ext)) return "image"
  if (VID.includes(ext)) return "video"
  if (AUD.includes(ext)) return "audio"
  if (ext === ".pdf") return "pdf"
  if (TXT.includes(ext)) return "text"
  return "binary"
}

/** Fallback mime for byte sources that arrive without one. */
const MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".bmp": "image/bmp", ".ico": "image/x-icon",
  ".avif": "image/avif", ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
  ".m4v": "video/x-m4v", ".ogv": "video/ogg", ".mp3": "audio/mpeg", ".wav": "audio/wav",
  ".ogg": "audio/ogg", ".oga": "audio/ogg", ".m4a": "audio/mp4", ".flac": "audio/flac",
  ".aac": "audio/aac", ".opus": "audio/opus", ".pdf": "application/pdf",
}

/** Client-side cap for byte text previews — mirrors the server's MAX_TEXT. */
const TEXT_CAP = 2_000_000

const V = {
  fr: { download: "Télécharger", close: "Fermer", binary: "Aucun aperçu disponible pour ce type de fichier.", trunc: "Aperçu tronqué", loading: "Chargement…" },
  en: { download: "Download", close: "Close", binary: "No preview available for this file type.", trunc: "Preview truncated", loading: "Loading…" },
} as const

export function fmtSize(bytes: number, lang: "fr" | "en"): string {
  const u = lang === "fr" ? ["o", "Ko", "Mo", "Go"] : ["B", "KB", "MB", "GB"]
  let v = bytes
  let i = 0
  while (v >= 1024 && i < 3) {
    v /= 1024
    i++
  }
  return `${i === 0 ? v : v.toFixed(1).replace(".", lang === "fr" ? "," : ".")} ${u[i]}`
}

/**
 * Open the viewer modal for one file.
 * The spec is either a workspace path (`rel`, streamed from the page server)
 * or in-memory bytes handed over by another app (rendered from a blob URL).
 * showModal may take an onClose callback — it fires on every close path, so
 * blob URLs are revoked no matter how the window closes.
 */
export function openViewer(
  spec: ViewerSpec,
  lang: "fr" | "en",
  host: {
    showModal(win: HTMLElement, onClose?: () => void): () => void
    download(rel: string, name: string): void
  },
): void {
  const T = V[lang]
  const { name } = spec
  const fromBytes = !("rel" in spec)
  const rel = fromBytes ? "" : (spec as { rel: string }).rel
  const rawUrl = `api/raw?path=${encodeURIComponent(rel)}`
  const readUrl = `api/read?path=${encodeURIComponent(rel)}`
  const revokes: Array<() => void> = []

  // The blob mime is derived from the file's extension — never from the mime
  // a sharing app reports (defense in depth: a file named *.pdf claiming
  // text/html must not become an origin-inheriting HTML document).
  const blobMime = () => MIME[extOf(name)] ?? "application/octet-stream"
  const blobFor = (bytes: ArrayBuffer | Uint8Array): string => {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: blobMime() }))
    revokes.push(() => URL.revokeObjectURL(url))
    return url
  }
  const u8Of = (bytes: ArrayBuffer | Uint8Array): Uint8Array =>
    bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)

  const win = document.createElement("div")
  win.className = "viewer"
  const head = document.createElement("div")
  head.className = "viewer-title"
  head.innerHTML = `<span class="vname"></span><button class="win-x" aria-label="${T.close}">✕</button>`
  ;(head.querySelector(".vname") as HTMLElement).textContent = name
  const body = document.createElement("div")
  body.className = "viewer-body"
  const foot = document.createElement("div")
  foot.className = "viewer-foot"
  const btnDl = document.createElement("button")
  btnDl.className = "btn primary"
  btnDl.textContent = T.download
  const btnX = document.createElement("button")
  btnX.className = "btn"
  btnX.textContent = T.close
  foot.append(btnDl, btnX)

  const build = () => {
    const kind = kindOf(name)
    if (kind === "image") {
      const img = document.createElement("img")
      img.className = "vmedia"
      img.alt = name
      img.src = fromBytes ? blobFor((spec as { bytes: ArrayBuffer | Uint8Array }).bytes) : rawUrl
      img.onerror = () => {
        body.textContent = ""
        body.classList.add("centered")
        const msg = document.createElement("div")
        msg.className = "vnote big"
        msg.textContent = T.binary
        body.append(msg)
      }
      body.append(img)
    } else if (kind === "video") {
      const v = document.createElement("video")
      v.className = "vmedia"
      v.controls = true
      v.src = fromBytes ? blobFor((spec as { bytes: ArrayBuffer | Uint8Array }).bytes) : rawUrl
      body.append(v)
    } else if (kind === "audio") {
      const wrap = document.createElement("div")
      wrap.className = "vaudio"
      const a = document.createElement("audio")
      a.controls = true
      a.src = fromBytes ? blobFor((spec as { bytes: ArrayBuffer | Uint8Array }).bytes) : rawUrl
      wrap.append(a)
      body.append(wrap)
    } else if (kind === "pdf") {
      body.classList.add("noflex")
      const f = document.createElement("iframe")
      f.className = "vframe"
      f.src = fromBytes ? blobFor((spec as { bytes: ArrayBuffer | Uint8Array }).bytes) : rawUrl
      f.title = name
      // untrusted bytes (and untrusted workspace content alike) never get
      // scripts or same-origin reach inside the preview frame
      f.setAttribute("sandbox", "")
      body.append(f)
    } else if (kind === "text") {
      body.textContent = `${T.loading}…`
      const fill = (text: string, size: number, truncated: boolean) => {
        body.textContent = ""
        const pre = document.createElement("pre")
        pre.className = "vpre"
        pre.textContent = text
        body.append(pre)
        if (truncated) {
          const note = document.createElement("div")
          note.className = "vnote"
          note.textContent = `${T.trunc} · ${fmtSize(size, lang)}`
          body.append(note)
        }
      }
      if (fromBytes) {
        try {
          const u8 = u8Of((spec as { bytes: ArrayBuffer | Uint8Array }).bytes)
          const truncated = u8.length > TEXT_CAP
          const text = new TextDecoder().decode(truncated ? u8.slice(0, TEXT_CAP) : u8)
          fill(text, u8.length, truncated)
        } catch {
          body.textContent = ""
          body.append(document.createTextNode(T.binary))
        }
      } else {
        fetch(readUrl)
          .then((r) => r.json())
          .then((d: { text?: string; truncated?: boolean; size?: number; error?: string }) => {
            if (d.error) throw new Error(d.error)
            fill(d.text ?? "", d.size ?? 0, d.truncated === true)
          })
          .catch(() => {
            body.textContent = ""
            body.append(document.createTextNode(T.binary))
          })
      }
    } else {
      body.classList.add("centered")
      const msg = document.createElement("div")
      msg.className = "vnote big"
      msg.textContent = T.binary
      body.append(msg)
    }
  }

  // Download for byte sources: a transient blob URL, independent of the
  // modal's close-time revocations.
  const downloadBytes = () => {
    const bytes = (spec as { bytes: ArrayBuffer | Uint8Array }).bytes
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: blobMime() }))
    const a = document.createElement("a")
    a.href = url
    a.download = name
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }

  win.append(head, body, foot)
  const close = host.showModal(win, () => {
    for (const r of revokes.splice(0)) r()
  })
  build()
  head.querySelector(".win-x")?.addEventListener("click", close)
  btnDl.addEventListener("click", () => (fromBytes ? downloadBytes() : host.download(rel, name)))
  btnX.addEventListener("click", close)
}

/** Lowercase extension of a name, or "" when it has none. */
function extOf(name: string): string {
  const low = name.toLowerCase()
  const dot = low.lastIndexOf(".")
  return dot < 0 ? "" : low.slice(dot)
}
