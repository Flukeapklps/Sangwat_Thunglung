// Reads Thai HANDWRITING from a photo, entirely inside the browser.
// The model (≈78 MB, downloaded once from this website and kept in the browser) runs in a background worker
// (public/hw/handwriting-worker.mjs) with ONNX Runtime Web: WebGPU when the device has it and passes a self-check,
// otherwise WebAssembly. Nothing is sent to any server.

import { asPhotoError, openPhoto, PhotoError, type PhotoErrorCode, watchdog } from '../photo-input'
import { prepareHandwriting } from './image-preprocessor'
import { joinPieces } from './text-postprocessor'

const base = () => `${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}`
const siteUrl = (path: string) => new URL(`${base()}/${path}`, window.location.href).href
const MODEL_DIR = 'models/thai-handwriting/'

type Manifest = { version: string; encoder: { parts: string[]; bytes: number }; decoder: { parts: string[]; bytes: number } }
type Msg =
  | { type: 'progress'; stage: 'download' | 'check' | 'start'; loaded: number; total: number }
  | { type: 'ready'; ep: string; fromCache: boolean }
  | { type: 'line'; id: number; index: number; text: string }
  | { type: 'done'; id: number; texts: string[]; ep: string }
  | { type: 'error'; id?: number; code: PhotoErrorCode; detail: string }

let worker: Worker | null = null
let ready: Promise<string> | null = null
let seq = 0
let manifestPromise: Promise<Manifest> | null = null

function manifest() {
  manifestPromise ??= fetch(siteUrl(MODEL_DIR + 'model.json'), { cache: 'no-cache' })
    .then((r) => { if (!r.ok) throw new PhotoError(r.status === 404 ? 'missing' : 'network', `model.json HTTP ${r.status}`); return r.json() })
    .catch((e) => { manifestPromise = null; throw e instanceof PhotoError ? e : new PhotoError('network', String(e)) })
  return manifestPromise
}

/** is the model already in this browser? (so we only warn about the big download the first time) */
export async function handwritingStatus(): Promise<{ downloaded: boolean; mb: number }> {
  try {
    const m = await manifest()
    const mb = Math.round((m.encoder.bytes + m.decoder.bytes) / 1e6)
    if (!('caches' in window)) return { downloaded: false, mb }
    const cache = await caches.open('sangwat-hw-' + m.version)
    for (const p of [...m.encoder.parts, ...m.decoder.parts]) if (!(await cache.match(siteUrl(MODEL_DIR + p)))) return { downloaded: false, mb }
    return { downloaded: true, mb }
  } catch { return { downloaded: false, mb: 78 } }
}

function dropWorker() {
  worker?.terminate()
  worker = null
  ready = null
}

function startWorker(onProgress: (label: string, value: number) => void) {
  if (ready && worker) return ready
  const w = new Worker(siteUrl('hw/handwriting-worker.mjs'), { type: 'module' })
  worker = w
  ready = new Promise<string>((resolve, reject) => {
    // downloading on a slow line: fail only when nothing at all arrives for a while
    const dog = watchdog(45_000)
    const done = () => { dog.stop(); w.removeEventListener('message', onMsg); w.removeEventListener('error', onErr) }
    const onMsg = ({ data: m }: MessageEvent<Msg>) => {
      if (m.type === 'progress') {
        dog.touch()
        const mb = (n: number) => (n / 1e6).toFixed(0)
        if (m.stage === 'download') onProgress(`กำลังโหลดตัวอ่านลายมือ ${mb(m.loaded)}/${mb(m.total)} MB (โหลดครั้งแรกครั้งเดียว)`, 0.06 + (m.loaded / m.total) * 0.5)
        else if (m.stage === 'check') onProgress('กำลังตรวจไฟล์ตัวอ่านลายมือ', 0.57)
        else onProgress('กำลังเริ่มตัวอ่านลายมือ', 0.6)
      } else if (m.type === 'ready') { done(); resolve(m.ep) }
      else if (m.type === 'error' && m.id === undefined) { done(); reject(new PhotoError(m.code, m.detail)) }
    }
    // the worker script itself could not start (very old browser, or the file is missing)
    const onErr = (e: ErrorEvent) => { done(); reject(new PhotoError(e.message ? 'browser' : 'missing', `worker: ${e.message || 'failed to load'}`)) }
    w.addEventListener('message', onMsg)
    w.addEventListener('error', onErr)
    dog.expired.catch((e) => { done(); reject(e) })
    w.postMessage({ type: 'load', modelBase: siteUrl(MODEL_DIR), ortBase: siteUrl('hw/ort/'), prefer: 'auto' })
  })
  ready.catch(() => dropWorker())
  return ready
}

/** start loading the model early (e.g. while the camera is open) */
export function warmUpHandwriting() { startWorker(() => {}).catch(() => {}) }

function recognize(images: Float32Array[], onLine: (i: number) => void) {
  const w = worker!
  const id = ++seq
  return new Promise<{ texts: string[]; ep: string }>((resolve, reject) => {
    // one piece takes a few seconds (up to ~20 s on an old phone): no answer for this long = stuck
    const dog = watchdog(90_000)
    const done = () => { dog.stop(); w.removeEventListener('message', onMsg) }
    const onMsg = ({ data: m }: MessageEvent<Msg>) => {
      if (!('id' in m) || m.id !== id) return
      if (m.type === 'line') { dog.touch(); onLine(m.index) }
      else if (m.type === 'done') { done(); resolve({ texts: m.texts, ep: m.ep }) }
      else if (m.type === 'error') { done(); reject(new PhotoError(m.code, m.detail)) }
    }
    w.addEventListener('message', onMsg)
    dog.expired.catch((e) => { done(); reject(e) })
    w.postMessage({ type: 'read', id, images }, images.map((a) => a.buffer))
  })
}

export type HandwritingResult = { text: string; lines: string[]; preview: string; ep: string; pieces: number; ms: number }

/** handwritten photo -> text lines (progress 0..1) */
export async function readHandwriting(file: Blob, onProgress: (label: string, value: number) => void, rotate = 0): Promise<HandwritingResult> {
  const t0 = performance.now()
  try {
    onProgress('กำลังเตรียมรูป', 0.02)
    const { image } = await openPhoto(file)
    onProgress('กำลังแยกบรรทัดลายมือ', 0.04)
    // let the progress bar paint before the heavy image work
    await new Promise((r) => setTimeout(r, 30))
    const page = prepareHandwriting(image, rotate)
    if (!page.pieces.length) throw new PhotoError('nothing', 'no lines of ink found')
    await startWorker(onProgress)
    const n = page.pieces.length
    onProgress(`กำลังอ่านลายมือ ส่วนที่ 1/${n}`, 0.62)
    const { texts, ep } = await recognize(page.pieces.map((p) => p.pixels), (i) =>
      onProgress(`กำลังอ่านลายมือ ส่วนที่ ${Math.min(n, i + 2)}/${n}`, 0.62 + ((i + 1) / n) * 0.38))
    const lines = joinPieces(texts, page.pieces.map((p) => p.line))
    onProgress('เสร็จแล้ว', 1)
    return { text: lines.join('\n'), lines, preview: page.preview, ep, pieces: n, ms: Math.round(performance.now() - t0) }
  } catch (e) {
    const err = asPhotoError(e)
    // anything but a problem with the picture itself: start the reader fresh next time
    if (!['empty', 'too-big', 'unsupported', 'pdf', 'heic', 'corrupt', 'nothing'].includes(err.code)) dropWorker()
    throw err
  }
}
