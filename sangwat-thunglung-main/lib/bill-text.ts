// Turns the text read from a bill photo into bill lines (no paid AI: plain rules).
// Works in two passes:
//  1. every text line is described: its words, its amount + unit, the money figures on it, and what kind of line it is
//     (shop header, column titles, customer, grand total, item …)
//  2. the item lines are taken from the table part of the bill. Money figures that the camera put on their own line
//     (a bent or tilted page) are given back to the item they belong to, and the figures of each line are checked
//     against each other: amount × price = line total, or total − discount = amount due.
import { parseVoiceOrder, type VoiceProduct, type VoiceUnit } from './voice-order'

export type BillLine = { productId: string; name: string; unit: VoiceUnit; qty: number; price: number; unsure: boolean }
export type BillRead = { customer: string; lines: BillLine[]; statedTotal: number | null }

const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙'
const UNITS = 'กิโลกรัม|กิโล|ก\\.ก\\.?|กก\\.?|kg|โล|กระสอบ|ถุง|แพ็ค|แพค|ห่อ|ถง|ชิ้น|อัน|ขวด|กล่อง|ลัง|ครั้ง|รายการ|ea|pcs'
const UNIT_RE = new RegExp(`(${UNITS})`, 'i')
const unitOf = (w: string): VoiceUnit => (/กิโล|ก\.?ก|kg|โล/i.test(w) ? 'kg' : 'bag')
const SKIP = /(ใบเสร็จ|ใบส่งของ|ใบกำกับ|ใบแจ้งหนี้|ใบสรุป|บิลเงินสด|เลขที่|วันที่|โทร|แฟกซ์|tel|fax|phone|ที่อยู่|ถนน|ซอย|แขวง|เขต|ตำบล|อำเภอ|จังหวัด|road|email|www|\.com|@|ทะเบียน|เลขประจำ|ผู้เสียภาษี|tax|ขอบคุณ|ผู้รับ|ผู้ส่ง|ลงชื่อ|ลายมือ|หน้า\s*\d|page|invoice|credit\s*no|บริษัท|จำกัด|co\.?,?\s*ltd|hospital|สำเนา|ต้นฉบับ)/i
const HEADER_WORDS = /(รายการ|description|จำนวน|qty|quantity|ราคา|price|ยอด|total|amount|หน่วย|unit|ส่วนลด|discount|เป็นเงิน|ลำดับ|item|no\.)/gi
const TOTAL = /(รวมทั้งสิ้น|รวมเงิน|ยอดรวม|ยอดสุทธิ|สุทธิ|ยอดชำระ|รวม|grand\s*total|total|เป็นเงิน)/i
const IGNORE_MONEY = /(ภาษี|vat|ทอน|รับเงิน|เงินสด|มัดจำ)/i
const CUSTOMER = /(?:^|\s)(?:ลูกค้า|นาม|ชื่อ\s*-?\s*สกุล|ซื้อ\s*-?\s*สกุล|ชื่อ(?:ลูกค้า)?|ผู้ซื้อ|ขายให้|ส่งให้|customer|patient\s*name)\s*[:：.]?\s*(.+)$/i

/** OCR slips inside numbers: O -> 0, l / I / | -> 1, Thai digits -> 0-9, "1,500" / "1.500" -> 1500 */
export function cleanNumbers(line: string) {
  return line
    .replace(/[๐-๙]/g, (d) => String(THAI_DIGITS.indexOf(d)))
    .replace(/(?<=\d[.,]?)[oO](?=\d|[.,\s]|$)/g, '0')
    .replace(/(?<=\d)[lI|](?=\d)|(?<=\s|^)[lI|](?=\d{2,})/g, '1')
    .replace(/(\d)[,.](\d{3})(?=[.,]\d{2}(?!\d)|(?![\d.,]))/g, '$1$2')
    .replace(/(\d)[,.](\d{3})(?=[.,]\d{2}(?!\d)|(?![\d.,]))/g, '$1$2')
    .replace(/(\d),(\d{2})(?!\d)/g, '$1.$2')
    .replace(/(\d)\s*[.,]\s*-/g, '$1')
    .replace(/(\d)\s*-(?=\s|$)/g, '$1')
}
/** OCR puts spaces between Thai letters: glue them back for a readable name */
const glueThai = (t: string) => t.replace(/([\u0E00-\u0E7F])\s+(?=[\u0E00-\u0E7F])/g, '$1').replace(/\s+/g, ' ').trim()
const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.05, Math.abs(b) * 0.005)
const round2 = (n: number) => Math.round(n * 100) / 100
const thaiCount = (t: string) => (t.match(/[\u0E01-\u0E2E]/g) ?? []).length // Thai consonants only: a real word has several

type Row = {
  text: string; name: string; letters: number
  qty: number | null; unit: VoiceUnit | null; money: number[]; cents: number[]
  kind: 'blank' | 'skip' | 'header' | 'total' | 'customer' | 'item'
  value?: number; customer?: string
}

function describe(raw: string): Row {
  // "ข้ า ว  2  ถุ ง  1 , 5 0 0": letters read one by one; wide gaps are the real word breaks
  const words = raw.trim().split(/\s+/)
  if (words.length > 4 && words.filter((w) => w.length <= 2).length / words.length > 0.6) raw = raw.trim().split(/\s{2,}/).map((w) => w.replace(/\s+/g, '')).join(' ')
  // a time of day is not money: "09:43", or "09.43" next to a date
  const hasDate = /\d{1,2}\s*[/-]\s*\d{1,2}\s*[/-]\s*\d{2,4}/.test(raw)
  const text = cleanNumbers(raw.replace(/\b\d{1,2}:\d{2}\b/g, ' ').replace(hasDate ? /\b\d{1,2}\.\d{2}\b/g : /$^/, ' '))
  const base: Row = { text, name: '', letters: 0, qty: null, unit: null, money: [], cents: [], kind: 'blank' }
  if (text.replace(/[^\u0E00-\u0E7Fa-z0-9]/gi, '').length < 2) return base

  // drop item codes ("1.1.12", "7-1.1(5)", "1.1.14(2)") and the line number at the start
  const body = text
    .replace(/\b\d+(?:[.-]\d+){2,}(?:\s*\(\d+\))?/g, ' ')
    .replace(/(?:^|\s)\.\d+(?:\.\d+)+/g, ' ')
    .replace(/\(\d{1,2}\)/g, ' ')
    .replace(/^\s*\d{1,2}\s*[.)]?\s+(?=\D)/, '')
  const tokens = [...body.matchAll(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${UNITS})?`, 'gi'))]
  let qty: number | null = null, unit: VoiceUnit | null = null
  const money: number[] = []
  const cents: number[] = []
  for (const t of tokens) {
    const v = Number(t[1])
    if (t[2] && qty === null && !/รายการ|ครั้ง/.test(t[2])) { qty = v; unit = unitOf(t[2]) }
    else { money.push(v); if (/\.\d{2}$/.test(t[1])) cents.push(v) }
  }
  if (!unit) { const u = body.match(UNIT_RE); if (u && !/รายการ|ครั้ง/.test(u[1])) unit = unitOf(u[1]) }
  const name = glueThai(body
    .replace(/\d+(?:\.\d+)?/g, ' ')
    .replace(new RegExp(`(${UNITS})`, 'gi'), ' ')
    .replace(/(บาท|บ\.|@|ละ|x|×|=|:)/gi, ' ')
    .replace(/[^\u0E00-\u0E7Fa-z0-9%\s.-]/gi, ' ')
    .replace(/(?:^|\s)[a-z]{1,3}(?=\s|$)/gi, ' ') // stray letters from smudges: "So", "wT", "re"
    .replace(/(?:^|\s)[.\-%]+(?=\s|$)/g, ' '))
  const row: Row = { ...base, name, letters: thaiCount(name) + (name.match(/[a-z]/gi) ?? []).length, qty, unit, money, cents, kind: 'item' }

  const headerHits = new Set((text.match(HEADER_WORDS) ?? []).map((w) => w.toLowerCase())).size
  // column titles ("รายการ จำนวน ราคา", "Total Discount Credit"); the camera may put the first item's figures on it too
  if (headerHits >= 2 && thaiCount(name.replace(HEADER_WORDS, '')) < 4) return { ...row, kind: 'header' }
  const cm = text.match(CUSTOMER)
  if (cm) {
    const who = cm[1].replace(/\b[A-Z]{2,}\b.*$/, '').replace(/[\d:/()-]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^(นาย|นางสาว|นาง|น\.ส\.)\s*/, '')
    if (thaiCount(who) >= 2) return { ...row, kind: 'customer', customer: who }
  }
  if (IGNORE_MONEY.test(text)) return { ...row, kind: 'skip' }
  // a discount for the whole bill ("ส่วนลด 100"), not a discount column inside an item line
  if (/^(ส่วนลด|discount)/i.test(text) && money.length <= 1) return { ...row, kind: 'skip' }
  if (TOTAL.test(text) && !qty && money.length && !/ส่วนลด|discount/i.test(text)) return { ...row, kind: 'total', value: money[money.length - 1] }
  if (SKIP.test(text) || /\d{1,2}\s*[/-]\s*\d{1,2}\s*[/-]\s*\d{2,4}/.test(text)) return { ...row, kind: 'skip' }
  return row
}

/** amount, price per unit and certainty from the figures of one bill line */
function readFigures(row: Row, money: number[], shop: number): { qty: number; price: number; sure: boolean } | null {
  let q = row.qty
  const m = [...money]
  // three figures: total, discount, amount due ("388.00 38.80 349.20")
  if (m.length >= 3) {
    const [a, b, c] = m.slice(-3)
    if (close(a - b, c)) return { qty: q ?? 1, price: round2(c / (q ?? 1)), sure: true }
    if (q === null && close(a * b, c)) return { qty: a, price: b, sure: true }
    if (q === null) q = a
    m.splice(0, m.length - 2)
  }
  if (m.length === 2) {
    const [p, amount] = m
    if (q === null) {
      if (close(p, amount)) return { qty: 1, price: amount, sure: true }
      const ratio = amount / p
      if (p > 0 && ratio >= 1 && close(Math.round(ratio), ratio)) return { qty: Math.round(ratio), price: p, sure: true }
      // "2 1500": a small first number is the amount
      if (p < 100 && Number.isInteger(p) && p > 0) return { qty: p, price: round2(amount / p), sure: false }
      return { qty: 1, price: amount, sure: false }
    }
    if (close(q * p, amount)) return { qty: q, price: p, sure: true }
    return { qty: q, price: round2(amount / (q || 1)), sure: false }
  }
  if (m.length === 1) {
    const v = m[0]
    if (q === null) {
      if (shop && v > shop && close(Math.round(v / shop) * shop, v)) return { qty: Math.round(v / shop), price: shop, sure: true }
      return { qty: 1, price: v, sure: !!shop && close(v, shop) }
    }
    if (shop) return Math.abs(v - shop * q) <= Math.abs(v - shop) ? { qty: q, price: round2(v / q), sure: true } : { qty: q, price: v, sure: true }
    // a single figure after the amount is usually the line total
    return { qty: q, price: round2(v / q), sure: q === 1 }
  }
  return shop ? { qty: q ?? 1, price: shop, sure: q !== null } : null
}

export function parseBillText(text: string, products: VoiceProduct[], customers: string[] = []): BillRead {
  const byId = new Map(products.map((p) => [p.id, p]))
  const shopPrice = (id: string, unit: VoiceUnit) => { const p = byId.get(id); return p ? (unit === 'bag' ? p.bagPrice : p.kgPrice) || 0 : 0 }
  const rows = text.split(/\r?\n/).map(describe)

  // customer: a "ชื่อ / ลูกค้า" line, or a known customer written anywhere above the items
  let customer = rows.find((r) => r.kind === 'customer')?.customer ?? ''
  if (!customer) {
    const flat = rows.map((r) => r.text.replace(/\s/g, '')).join('\n')
    customer = customers.find((c) => c.replace(/\s/g, '').length >= 2 && flat.includes(c.replace(/\s/g, ''))) ?? ''
  }

  // the table part: after the column titles (if the bill has them) and before the grand total
  const headerAt = rows.findIndex((r) => r.kind === 'header')
  const totals = rows.map((r, i) => ({ r, i })).filter(({ r, i }) => r.kind === 'total' && i > headerAt)
  const statedTotal = totals.length ? totals.reduce((best, t) => (/ทั้งสิ้น|สุทธิ|ชำระ|grand/i.test(t.r.text) || t.r.value! > best ? t.r.value! : best), 0) : null
  const endAt = totals.length ? totals[0].i : rows.length

  // money written with satang ("388.00") on most lines: then whole numbers are codes / reference numbers, not money
  const itemRows = rows.slice(headerAt + 1, endAt).filter((r) => r.kind === 'item')
  const decimalBill = itemRows.reduce((s, r) => s + r.cents.length, 0) >= 2
  const moneyOf = (r: Row) => (decimalBill ? r.cents : r.money)

  type Draft = { row: Row; productId: string; money: number[] }
  const drafts: Draft[] = []
  let orphan: number[] | null = null
  for (let i = headerAt + 1; i < endAt; i++) {
    const r = rows[i]
    // the column titles can carry the first item's figures (tilted page): keep them for the next item
    if (r.kind === 'header') { const m = moneyOf(r); if (m.length) orphan = m; continue }
    if (r.kind !== 'item') continue
    const money = moneyOf(r)
    const guess = r.letters >= 2 ? parseVoiceOrder(r.name, products).items.find((it) => it.productId) : undefined
    const productId = guess?.productId ?? ''
    // a real item name has a few Thai letters (or is a shop product); smudges and stamps do not
    const wordy = !!productId || thaiCount(r.name) >= 4 || /[a-z]{4,}.*\s.*[a-z]{4,}/i.test(r.name)
    if (!wordy) {
      // figures without a name: they belong to the item above that has none yet, or to the next one
      if (money.length) {
        const waiting = [...drafts].reverse().find((d) => !d.money.length && !d.row.qty)
        if (waiting) waiting.money = money
        else orphan = money
      }
      continue
    }
    const d: Draft = { row: r, productId, money }
    if (!money.length && !r.qty && orphan) { d.money = orphan; orphan = null }
    drafts.push(d)
  }

  const lines: BillLine[] = []
  for (const d of drafts) {
    const u: VoiceUnit = d.row.unit ?? (d.productId ? (shopPrice(d.productId, 'bag') || !shopPrice(d.productId, 'kg') ? 'bag' : 'kg') : 'bag')
    const fig = readFigures(d.row, d.money, d.productId ? shopPrice(d.productId, u) : 0)
    // a line that is not a shop product must have figures, or it is just text on the paper
    if (!fig || (!d.productId && !d.money.length)) continue
    // above the first real item (shop name, slogan …) a stray single figure is not enough to make an item
    if (!lines.length && !d.productId && d.money.length === 1 && !d.row.qty) continue
    const p = byId.get(d.productId)
    lines.push({
      productId: d.productId,
      name: p ? (p.brand?.trim() ? `${p.name} ${p.brand}` : p.name) : d.row.name.replace(/^[.\-\s]+|[.\-\s]+$/g, ''),
      unit: u,
      qty: fig.qty,
      price: fig.price,
      unsure: !d.productId || !fig.sure,
    })
  }
  return { customer, lines, statedTotal }
}
