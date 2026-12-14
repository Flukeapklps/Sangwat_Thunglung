// Opening a photo the user picked: checks what the file really is, converts iPhone HEIC pictures,
// and turns every failure into a clear Thai message (with the technical reason kept for the console).

export type PhotoErrorCode =
  | 'empty' | 'too-big' | 'unsupported' | 'pdf' | 'heic' | 'corrupt' | 'memory'
  | 'network' | 'timeout' | 'browser' | 'engine' | 'missing' | 'corrupt-model' | 'nothing' | 'no-items'

const MESSAGES: Record<PhotoErrorCode, string> = {
  empty: 'ไฟล์นี้ว่างเปล่า (0 ไบต์) เลือกรูปใหม่อีกครั้ง',
  'too-big': 'ไฟล์ใหญ่เกินไป (เกิน 60 MB) ลองถ่ายใหม่ หรือเลือกรูปที่เล็กลง',
  unsupported: 'ไฟล์นี้ไม่ใช่รูปภาพที่อ่านได้ ใช้รูป JPG, PNG, WEBP หรือ HEIC',
  pdf: 'ไฟล์นี้เป็น PDF ยังอ่านไม่ได้ ให้แคปหน้าจอบิลเป็นรูปแล้วเลือกรูปนั้นแทน',
  heic: 'เปิดรูป HEIC (รูปจาก iPhone) ในเครื่องนี้ไม่ได้ ลองกด “ถ่ายรูปบิล” แทน หรือส่งรูปเป็น JPG',
  corrupt: 'ไฟล์รูปเสียหรือโหลดมาไม่ครบ เปิดไม่ได้ ลองถ่ายใหม่หรือเลือกรูปอื่น',
  memory: 'หน่วยความจำเครื่องไม่พอสำหรับงานนี้ ปิดแอปอื่น ๆ แล้วลองใหม่ หรือใช้รูปที่เล็กลง',
  network: 'ดาวน์โหลดตัวอ่านรูปไม่สำเร็จ ตรวจอินเทอร์เน็ตแล้วกด “ลองใหม่”',
  timeout: 'โหลดตัวอ่านรูปนานเกินไป (อินเทอร์เน็ตช้าหรือหลุด) กด “ลองใหม่” ได้เลย',
  browser: 'เบราว์เซอร์นี้ใช้ตัวอ่านรูปไม่ได้ ลองเปิดเว็บใน Chrome หรือ Safari รุ่นใหม่',
  engine: 'ตัวอ่านรูปทำงานผิดพลาด กด “ลองใหม่” อีกครั้ง',
  missing: 'ไม่พบไฟล์ตัวอ่านบนเว็บไซต์ (ระบบติดตั้งไม่ครบ) แจ้งผู้ดูแลเว็บ',
  'corrupt-model': 'ไฟล์ตัวอ่านลายมือที่โหลดมาไม่สมบูรณ์ ระบบลบทิ้งแล้ว กด “ลองใหม่” เพื่อโหลดใหม่',
  nothing: 'อ่านตัวหนังสือในรูปไม่ออก',
  'no-items': 'อ่านตัวหนังสือได้ แต่ไม่พบรายการสินค้าในรูป',
}

export class PhotoError extends Error {
  code: PhotoErrorCode
  detail: string
  constructor(code: PhotoErrorCode, detail = '') {
    super(MESSAGES[code])
    this.name = 'PhotoError'
    this.code = code
    this.detail = detail
  }
}

/** any thrown thing -> PhotoError (keeps the technical text for the details box / console) */
export function asPhotoError(e: unknown): PhotoError {
  if (e instanceof PhotoError) return e
  const s = String((e as Error)?.stack || (e as Error)?.message || e)
  if (/memory|allocat|RangeError/i.test(s)) return new PhotoError('memory', s)
  if (/Failed to fetch|NetworkError|Load failed|network/i.test(s)) return new PhotoError('network', s)
  return new PhotoError('engine', s)
}

export const MAX_BYTES = 60 * 1024 * 1024

export type PhotoKind = 'jpeg' | 'png' | 'gif' | 'webp' | 'bmp' | 'heic' | 'avif' | 'pdf' | 'unknown'

/** what the file really is, from its first bytes (the name and the type the phone reports can be wrong) */
export async function sniff(file: Blob): Promise<PhotoKind> {
  const b = new Uint8Array(await file.slice(0, 16).arrayBuffer())
  const ascii = (from: number, to: number) => String.fromCharCode(...b.slice(from, to))
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg'
  if (b[0] === 0x89 && ascii(1, 4) === 'PNG') return 'png'
  if (ascii(0, 4) === 'GIF8') return 'gif'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp'
  if (ascii(0, 2) === 'BM') return 'bmp'
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12)
    if (/^(avif|avis)$/.test(brand)) return 'avif'
    if (/^(heic|heix|hevc|hevx|heim|heis|hevm|hevs|mif1|msf1)$/.test(brand)) return 'heic'
  }
  if (ascii(0, 4) === '%PDF') return 'pdf'
  return 'unknown'
}

export type Decoded = CanvasImageSource & { width: number; height: number }

async function decodeBlob(file: Blob): Promise<Decoded> {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
    if (bmp.width && bmp.height) return bmp
  } catch {}
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    if (!img.naturalWidth) throw new Error('image has no size')
    return img
  } finally { URL.revokeObjectURL(url) }
}

/** checks the file and opens it as a picture; throws PhotoError with the exact reason */
export async function openPhoto(file: Blob): Promise<{ image: Decoded; kind: PhotoKind }> {
  if (!file.size) throw new PhotoError('empty')
  if (file.size > MAX_BYTES) throw new PhotoError('too-big', `${file.size} bytes`)
  const kind = await sniff(file)
  const type = (file as File).type || ''
  if (kind === 'pdf') throw new PhotoError('pdf')
  if (kind === 'unknown' && !type.startsWith('image/')) throw new PhotoError('unsupported', `type "${type}"`)
  try {
    return { image: await decodeBlob(file), kind }
  } catch (e) {
    if (kind === 'heic' || kind === 'avif' || /hei[cf]/i.test(type)) {
      // Safari opens HEIC by itself; other browsers get it converted to JPG here (converter loaded only when needed)
      try {
        const { default: heic2any } = await import('heic2any')
        const out = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.92 })
        return { image: await decodeBlob(Array.isArray(out) ? out[0] : out), kind }
      } catch (e2) { throw new PhotoError('heic', String(e2 instanceof Error ? e2.message : (e2 as { message?: string })?.message ?? e2)) }
    }
    if (kind === 'unknown') throw new PhotoError('unsupported', `type "${type}": ${e}`)
    const s = String(e)
    throw new PhotoError(/memory|allocat/i.test(s) ? 'memory' : 'corrupt', `${kind}: ${s}`)
  }
}

/** a promise that fails with `code` when `idleMs` pass without `touch()` being called */
export function watchdog(idleMs: number, code: PhotoErrorCode = 'timeout') {
  let timer: ReturnType<typeof setTimeout>
  let fail: (e: PhotoError) => void = () => {}
  const expired = new Promise<never>((_, rej) => { fail = rej })
  expired.catch(() => {})
  const touch = () => { clearTimeout(timer); timer = setTimeout(() => fail(new PhotoError(code, `no progress for ${idleMs / 1000}s`)), idleMs) }
  touch()
  return { expired, touch, stop: () => clearTimeout(timer) }
}
