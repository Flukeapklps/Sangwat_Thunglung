// Reads the text on a bill photo inside the phone's browser (Tesseract, Thai + English).
// The engine and language files are served by this website (public/ocr), so nothing is sent anywhere.
// It is loaded only when someone first takes a bill photo, so the rest of the app stays light.

type Worker = { recognize: (img: HTMLCanvasElement) => Promise<{ data: { text: string; confidence: number } }>; setParameters: (p: Record<string, string>) => Promise<unknown>; terminate: () => Promise<unknown> }
import { asPhotoError, openPhoto, PhotoError, watchdog } from './photo-input'

let workerPromise: Promise<Worker> | null = null
let progressCb: ((stage: string, value: number) => void) | null = null

const asset = (path: string) => new URL(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/ocr/${path}`, window.location.href).href

function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      // download the reader files first: if the internet is down this fails right away
      // (inside the reader a failed download is never reported and the page would wait forever)
      for (const f of ['worker.min.js', 'lang/tha.traineddata.gz', 'lang/eng.traineddata.gz']) {
        let res: Response
        try { res = await fetch(asset(f)) } catch (e) { throw new PhotoError('network', `${f}: ${e}`) }
        if (!res.ok) throw new PhotoError(res.status === 404 ? 'missing' : 'network', `${f}: HTTP ${res.status}`)
        await res.arrayBuffer()
      }
      if (typeof WebAssembly !== 'object') throw new PhotoError('browser', 'WebAssembly is not available')
      const { createWorker, PSM } = await import('tesseract.js')
      const w = await createWorker(['tha', 'eng'], 1, {
        workerPath: asset('worker.min.js'),
        corePath: asset('core'),
        langPath: asset('lang'),
        gzip: true,
        logger: (m: { status: string; progress: number }) => progressCb?.(m.status, m.progress),
        errorHandler: (e: unknown) => console.error('[ocr] worker error', e),
      })
      await w.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, preserve_interword_spaces: '1' })
      return w as unknown as Worker
    })()
    workerPromise.catch(() => { workerPromise = null })
  }
  return workerPromise
}

/** start downloading the reader early (e.g. while the camera is open) */
export function warmUpOcr() { getWorker().catch(() => {}) }

/** drop a reader that failed or got stuck, so the next try starts clean */
function resetWorker() {
  const old = workerPromise
  workerPromise = null
  old?.then((w) => w.terminate()).catch(() => {})
}

/**
 * Photo -> clean page: right size, grey, shadows evened out
 * (each pixel is compared with the brightness around it, so a shadow across the bill does not hide the text).
 */
export async function prepareBillImage(file: Blob, rotate = 0) {
  const { image: img } = await openPhoto(file)
  const longSide = Math.max(img.width, img.height)
  const scale = Math.min(2.5, 2000 / longSide)
  const w0 = Math.round(img.width * scale), h0 = Math.round(img.height * scale)
  const turned = rotate % 180 !== 0
  const canvas = document.createElement('canvas')
  canvas.width = turned ? h0 : w0
  canvas.height = turned ? w0 : h0
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.translate(canvas.width / 2, canvas.height / 2)
  ctx.rotate((rotate * Math.PI) / 180)
  ctx.drawImage(img, -w0 / 2, -h0 / 2, w0, h0)
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  const preview = canvas.toDataURL('image/jpeg', 0.7)

  const { width: W, height: H } = canvas
  const data = ctx.getImageData(0, 0, W, H)
  const px = data.data
  const gray = new Float32Array(W * H)
  for (let i = 0; i < W * H; i++) gray[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]
  // running sums for a fast "average brightness around this pixel"
  const integ = new Float64Array((W + 1) * (H + 1))
  for (let y = 0; y < H; y++) {
    let row = 0
    for (let x = 0; x < W; x++) { row += gray[y * W + x]; integ[(y + 1) * (W + 1) + x + 1] = integ[y * (W + 1) + x + 1] + row }
  }
  const r = Math.max(8, Math.round(Math.min(W, H) / 40))
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1)
    for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1)
      const sum = integ[y1 * (W + 1) + x1] - integ[y0 * (W + 1) + x1] - integ[y1 * (W + 1) + x0] + integ[y0 * (W + 1) + x0]
      const mean = sum / ((x1 - x0) * (y1 - y0))
      // stretch each pixel against its surroundings: paper -> white, ink -> dark, shadows evened out,
      // but the soft edges of the letters are kept (reads Thai vowels and tone marks better than pure black/white)
      const v = Math.max(0, Math.min(255, ((gray[y * W + x] - mean * 0.75) / (mean * 0.25 + 1)) * 255))
      px[y * W * 4 + x * 4] = px[y * W * 4 + x * 4 + 1] = px[y * W * 4 + x * 4 + 2] = v
    }
  }
  ctx.putImageData(data, 0, 0)
  return { canvas, preview }
}

/** photo -> text lines (progress: 0..1) */
export async function readBillPhoto(file: Blob, onProgress: (label: string, value: number) => void, rotate = 0) {
  onProgress('กำลังเตรียมรูป', 0.05)
  const { canvas, preview } = await prepareBillImage(file, rotate)
  // no sign of life for this long = stuck (slow or lost internet): stop waiting and say so
  const dog = watchdog(60_000)
  progressCb = (stage, value) => {
    dog.touch()
    if (stage.includes('recogniz')) onProgress('กำลังอ่านตัวหนังสือ', 0.35 + value * 0.65)
    else onProgress('กำลังโหลดตัวอ่าน (ครั้งแรกจะนานหน่อย)', 0.05 + value * 0.3)
  }
  try {
    const worker = await Promise.race([getWorker(), dog.expired])
    const { data } = await Promise.race([worker.recognize(canvas), dog.expired])
    onProgress('เสร็จแล้ว', 1)
    return { text: data.text, confidence: data.confidence, preview }
  } catch (e) {
    resetWorker()
    throw asPhotoError(e)
  } finally { dog.stop(); progressCb = null }
}
