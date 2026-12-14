// Handwritten page photo -> pieces of single text lines, ready for the handwriting model.
//
// 1. turn + shrink the photo, 2. find the ink (each pixel against the brightness around it, so shadows don't count),
// 3. erase ruled lines / table borders, 4. straighten a slightly tilted page, 5. split into text lines
// (Thai vowels and tone marks above/below a line are kept with their line), 6. cut long lines at the gaps between
// words, 7. crop each piece from the ORIGINAL photo (soft ink edges, joined letters and marks untouched) and
// scale it to the model's square input.

import type { Decoded } from '../photo-input'

export const MODEL_SIZE = 384
const WORK_SIDE = 1600

export type Piece = { pixels: Float32Array; line: number }
export type PreparedPage = { pieces: Piece[]; lineCount: number; preview: string; skewDeg: number; boxes: { x: number; y: number; w: number; h: number }[] }

function canvas(w: number, h: number) {
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h))
  return c
}

/** photo -> work-size colour canvas, turned by `rotate` (+ `skew`) degrees */
function draw(img: CanvasImageSource & { width: number; height: number }, rotate: number, skew = 0, side = WORK_SIDE) {
  const scale = Math.min(1, side / Math.max(img.width, img.height))
  const w0 = img.width * scale, h0 = img.height * scale
  const rad = ((rotate + skew) * Math.PI) / 180
  const cw = Math.abs(w0 * Math.cos(rad)) + Math.abs(h0 * Math.sin(rad))
  const ch = Math.abs(w0 * Math.sin(rad)) + Math.abs(h0 * Math.cos(rad))
  const c = canvas(cw, ch)
  const g = c.getContext('2d', { willReadFrequently: true })!
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height)
  g.translate(c.width / 2, c.height / 2); g.rotate(rad)
  g.imageSmoothingQuality = 'high'
  g.drawImage(img, -w0 / 2, -h0 / 2, w0, h0)
  return c
}

/** ink map: 1 where a pixel is clearly darker than the paper around it */
function inkMask(c: HTMLCanvasElement) {
  const W = c.width, H = c.height
  const px = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, W, H).data
  const gray = new Float32Array(W * H)
  for (let i = 0; i < W * H; i++) gray[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]
  const integ = new Float64Array((W + 1) * (H + 1))
  for (let y = 0; y < H; y++) {
    let row = 0
    for (let x = 0; x < W; x++) { row += gray[y * W + x]; integ[(y + 1) * (W + 1) + x + 1] = integ[y * (W + 1) + x + 1] + row }
  }
  const r = Math.max(10, Math.round(Math.min(W, H) / 16))
  const m = new Uint8Array(W * H)
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1)
    for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1)
      const mean = (integ[y1 * (W + 1) + x1] - integ[y0 * (W + 1) + x1] - integ[y1 * (W + 1) + x0] + integ[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0))
      m[y * W + x] = gray[y * W + x] < mean * 0.8 && gray[y * W + x] < 200 ? 1 : 0
    }
  }
  return { m, W, H }
}

/** ruled paper lines and table borders are not writing: remove long straight runs */
function eraseRules(m: Uint8Array, W: number, H: number) {
  const minH = Math.max(W * 0.6, 200), minV = Math.max(H * 0.6, 200)
  for (let y = 0; y < H; y++) {
    let start = -1
    for (let x = 0; x <= W; x++) {
      const on = x < W && m[y * W + x]
      if (on && start < 0) start = x
      if (!on && start >= 0) { if (x - start >= minH) for (let k = start; k < x; k++) m[y * W + k] = 2; start = -1 }
    }
  }
  for (let x = 0; x < W; x++) {
    let start = -1
    for (let y = 0; y <= H; y++) {
      const on = y < H && m[y * W + x] === 1
      if (on && start < 0) start = y
      if (!on && start >= 0) { if (y - start >= minV) for (let k = start; k < y; k++) m[k * W + x] = 2; start = -1 }
    }
  }
  for (let i = 0; i < m.length; i++) if (m[i] === 2) m[i] = 0
}

/** small tilt of the page (degrees): the angle at which the rows of ink line up best */
function findSkew(m: Uint8Array, W: number, H: number) {
  const step = Math.max(1, Math.round(Math.max(W, H) / 500))
  const pts: number[] = []
  for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) if (m[y * W + x]) pts.push(x, y)
  if (pts.length < 200) return 0
  let best = 0, bestScore = -1, flat = 0
  for (let a = -6; a <= 6.001; a += 0.5) {
    const t = Math.tan((a * Math.PI) / 180)
    const hist = new Float64Array(Math.ceil((H + W * 0.12) / step) + 2)
    const off = W * 0.06
    for (let i = 0; i < pts.length; i += 2) hist[Math.max(0, Math.round((pts[i + 1] - pts[i] * t + off) / step))]++
    let s = 0
    for (const v of hist) s += v * v
    if (Math.abs(a) < 0.01) flat = s
    if (s > bestScore * 1.002) { bestScore = s; best = a }
  }
  // turn the page only when that clearly lines the writing up better (a single word gives no real answer)
  if (bestScore < flat * 1.15) return 0
  // the page is turned by the opposite angle to straighten it
  return -best
}

type Band = { y0: number; y1: number; ink: number }

/** rows of ink -> text lines; thin rows of marks above/below a line join that line */
function findLines(m: Uint8Array, W: number, H: number) {
  const prof = new Float64Array(H)
  for (let y = 0; y < H; y++) { let s = 0; for (let x = 0; x < W; x++) s += m[y * W + x]; prof[y] = s }
  const t = Math.max(2, W * 0.004)
  let bands: Band[] = []
  let start = -1, ink = 0
  for (let y = 0; y <= H; y++) {
    const on = y < H && prof[y] > t
    if (on) { if (start < 0) { start = y; ink = 0 } ink += prof[y] }
    else if (start >= 0) { bands.push({ y0: start, y1: y, ink }); start = -1 }
  }
  bands = bands.filter((b) => b.ink > W * 0.01)
  if (!bands.length) return []
  // a hair-thin gap inside a line (between letters and the marks above/below them) does not split it
  const roughH = Math.max(...bands.map((b) => b.y1 - b.y0))
  bands = bands.reduce<Band[]>((out, b) => {
    const prev = out[out.length - 1]
    if (prev && b.y0 - prev.y1 <= Math.max(2, roughH * 0.12)) { prev.y1 = b.y1; prev.ink += b.ink } else out.push({ ...b })
    return out
  }, [])
  const hs = bands.map((b) => b.y1 - b.y0).sort((a, b) => a - b)
  const big = hs.filter((h) => h >= hs[hs.length - 1] * 0.35)
  const lineH = big[Math.floor(big.length / 2)]
  // marks (small bands) join the nearest real line if close enough
  const main = bands.filter((b) => b.y1 - b.y0 >= lineH * 0.45)
  for (const b of bands) {
    if (main.includes(b)) continue
    let near: Band | null = null, dist = Infinity
    for (const mb of main) {
      const d = b.y1 <= mb.y0 ? mb.y0 - b.y1 : b.y0 >= mb.y1 ? b.y0 - mb.y1 : 0
      if (d < dist) { dist = d; near = mb }
    }
    if (near && dist <= lineH * 0.7) { near.y0 = Math.min(near.y0, b.y0); near.y1 = Math.max(near.y1, b.y1); near.ink += b.ink }
    else if (b.ink > W * 0.03 && b.y1 - b.y0 >= lineH * 0.25) main.push(b)
  }
  return main.sort((a, b) => a.y0 - b.y0)
}

/**
 * a line -> [x0, x1] pieces. The model reads short lines best, so a LONG line (wider than `longAt` × its height)
 * is cut at the gaps between letters/words into pieces at most `maxRatio` × height wide.
 * Shorter lines are never cut: Thai handwriting has gaps inside words, and a cut word is read worse.
 * (Tuned on 99 real handwritten lines: CER 0.08 on short lines, 0.48–0.51 on long lines vs 0.58–0.65 uncut.)
 */
function cutLine(m: Uint8Array, W: number, y0: number, y1: number, longAt = 8, maxRatio = 6, minRatio = 1.5) {
  const h = y1 - y0
  const col = new Uint8Array(W)
  for (let x = 0; x < W; x++) { let s = 0; for (let y = y0; y < y1; y++) s += m[y * W + x]; col[x] = s > Math.max(1, h * 0.02) ? 1 : 0 }
  const left = col.indexOf(1), right = col.lastIndexOf(1) + 1
  if (left < 0) return []
  if (right - left <= longAt * h) return [[left, right] as [number, number]]
  const gaps: number[] = []
  let run = 0
  for (let x = left; x < right; x++) {
    if (!col[x]) run++
    else { if (run >= Math.max(3, h * 0.12)) gaps.push(x - Math.floor(run / 2)); run = 0 }
  }
  const pieces: [number, number][] = []
  let start = left, last: number | null = null
  for (const c of [...gaps, right]) {
    if (c - start > maxRatio * h && last !== null && last - start >= minRatio * h) { pieces.push([start, last]); start = last }
    last = c
  }
  pieces.push([start, right])
  return pieces
}

/** crop -> model input: square, RGB, values scaled to -1..1 (the same as when the model was trained) */
function toPixels(src: HTMLCanvasElement, x: number, y: number, w: number, h: number) {
  let c: HTMLCanvasElement = canvas(w, h)
  c.getContext('2d')!.drawImage(src, x, y, w, h, 0, 0, c.width, c.height)
  // shrink in halves for a smooth result (one big jump makes thin strokes break up)
  while (c.width > MODEL_SIZE * 2 || c.height > MODEL_SIZE * 2) {
    const n = canvas(Math.max(MODEL_SIZE, c.width / 2), Math.max(MODEL_SIZE, c.height / 2))
    const g = n.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, n.width, n.height); c = n
  }
  const o = canvas(MODEL_SIZE, MODEL_SIZE)
  const g = o.getContext('2d', { willReadFrequently: true })!
  g.imageSmoothingQuality = 'high'
  g.drawImage(c, 0, 0, MODEL_SIZE, MODEL_SIZE)
  const d = g.getImageData(0, 0, MODEL_SIZE, MODEL_SIZE).data
  const n = MODEL_SIZE * MODEL_SIZE, a = new Float32Array(3 * n)
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) a[k * n + i] = d[i * 4 + k] / 127.5 - 1
  return a
}

export function prepareHandwriting(img: Decoded, rotate = 0, { maxPieces = 60 } = {}): PreparedPage {
  let src = draw(img, rotate)
  let { m, W, H } = inkMask(src)
  eraseRules(m, W, H)
  const skewDeg = findSkew(m, W, H)
  if (Math.abs(skewDeg) >= 0.5) {
    src = draw(img, rotate, skewDeg)
    ;({ m, W, H } = inkMask(src))
    eraseRules(m, W, H)
  }
  const preview = src.toDataURL('image/jpeg', 0.7)
  const pieces: Piece[] = []
  const boxes: PreparedPage['boxes'] = []
  const lines = findLines(m, W, H)
  lines.forEach((b, line) => {
    const h = b.y1 - b.y0
    // generous margin, like the training pictures (a tight crop reads clearly worse)
    const pad = Math.round(h * 0.5)
    for (const [x0, x1] of cutLine(m, W, b.y0, b.y1)) {
      if (pieces.length >= maxPieces) return
      const x = Math.max(0, x0 - pad), y = Math.max(0, b.y0 - pad)
      const w = Math.min(W, x1 + pad) - x, hh = Math.min(H, b.y1 + pad) - y
      boxes.push({ x, y, w, h: hh })
      pieces.push({ pixels: toPixels(src, x, y, w, hh), line })
    }
  })
  return { pieces, lineCount: lines.length, preview, skewDeg, boxes }
}
