// Viewer: opens a file in a modal window based on its extension — images,
// video, audio, PDF and text/code are previewed inline; anything else gets a
// download offer. The raw bytes come from the page server's api/raw route.

export type Kind = "image" | "video" | "audio" | "pdf" | "text" | "binary"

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
 * rel: path relative to the workspace root. showModal returns the modal's
 * close function (it wires overlay clicks and Esc); download fetches the
 * file through an authenticated blob.
 */
export function openViewer(
  rel: string,
  name: string,
  lang: "fr" | "en",
  host: {
    showModal(win: HTMLElement): () => void
    download(rel: string, name: string): void
  },
): void {
  const T = V[lang]
  const rawUrl = `api/raw?path=${encodeURIComponent(rel)}`
  const readUrl = `api/read?path=${encodeURIComponent(rel)}`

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
      img.src = rawUrl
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
      v.src = rawUrl
      body.append(v)
    } else if (kind === "audio") {
      const wrap = document.createElement("div")
      wrap.className = "vaudio"
      const a = document.createElement("audio")
      a.controls = true
      a.src = rawUrl
      wrap.append(a)
      body.append(wrap)
    } else if (kind === "pdf") {
      body.classList.add("noflex")
      const f = document.createElement("iframe")
      f.className = "vframe"
      f.src = rawUrl
      f.title = name
      body.append(f)
    } else if (kind === "text") {
      body.textContent = `${T.loading}…`
      fetch(readUrl)
        .then((r) => r.json())
        .then((d: { text?: string; truncated?: boolean; size?: number; error?: string }) => {
          if (d.error) throw new Error(d.error)
          body.textContent = ""
          const pre = document.createElement("pre")
          pre.className = "vpre"
          pre.textContent = d.text ?? ""
          body.append(pre)
          if (d.truncated) {
            const note = document.createElement("div")
            note.className = "vnote"
            note.textContent = `${T.trunc} · ${fmtSize(d.size ?? 0, lang)}`
            body.append(note)
          }
        })
        .catch(() => {
          body.textContent = ""
          body.append(document.createTextNode(T.binary))
        })
    } else {
      body.classList.add("centered")
      const msg = document.createElement("div")
      msg.className = "vnote big"
      msg.textContent = T.binary
      body.append(msg)
    }
  }

  win.append(head, body, foot)
  const close = host.showModal(win)
  build()
  head.querySelector(".win-x")?.addEventListener("click", close)
  btnDl.addEventListener("click", () => host.download(rel, name))
  btnX.addEventListener("click", close)
}
