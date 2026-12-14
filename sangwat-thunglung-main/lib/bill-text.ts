// Turns the text read from a bill photo into bill lines (no paid AI: plain rules).
// Each line of a bill normally reads  "<name> <amount> <unit> <price> <line total>"  in some order;
// the numbers are checked against each other (amount × price = line total) to decide which is which.
import { parseVoiceOrder, type VoiceProduct, type VoiceUnit } from './voice-order'

export type BillLine = { productId: string; name: string; unit: VoiceUnit; qty: number; price: number; unsure: boolean }
export type BillRead = { customer: string; lines: BillLine[]; statedTotal: number | null }

const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙'
const UNIT_RE = /(กิโลกรัม|กิโล|ก\.ก\.?|กก\.?|kg|โล|กระสอบ|ถุง|แพ็ค|แพค|ห่อ|ถง)/i
const unitOf = (w: string): VoiceUnit => (/กิโล|ก\.?ก|kg|โล/i.test(w) ? 'kg' : 'bag')
const SKIP = /(ใบเสร็จ|ใบส่งของ|ใบกำกับ|บิลเงินสด|เลขที่|วันที่|โทร|tel|ที่อยู่|เลขประจำตัว|ผู้เสียภาษี|tax|ขอบคุณ|ผู้รับ|ผู้ส่ง|ลงชื่อ|ลายมือ|หน้า\s*\d|page|^ลำดับ|จำนวนเงิน\s*$|รายการ\s*จำนวน|ราคา\s*\/?\s*หน่วย|หน่วยละ\s*$)/i
const TOTAL = /(รวมทั้งสิ้น|รวมเงิน|ยอดรวม|ยอดสุทธิ|สุทธิ|ยอดชำระ|รวม|total|เป็นเงิน)/i
const IGNORE_MONEY = /(ภาษี|vat|ส่วนลด|ทอน|รับเงิน|เงินสด|มัดจำ)/i
const CUSTOMER = /^(?:ลูกค้า|นาม|ชื่อ(?:ลูกค้า)?|ผู้ซื้อ|ขายให้|ส่งให้)\s*[:：.]?\s*(.+)$/

/** OCR slips inside numbers: O -> 0, l / I / | -> 1, Thai digits -> 0-9, "1,500" / "1.500" -> 1500 */
export function cleanNumbers(line: string) {
  return line
    .replace(/[๐-๙]/g, (d) => String(THAI_DIGITS.indexOf(d)))
    .replace(/(?<=\d[.,]?)[oO](?=\d|[.,\s]|$)/g, '0')
    .replace(/(?<=\d)[lI|](?=\d)|(?<=\s|^)[lI|](?=\d{2,})/g, '1')
    .replace(/(\d)[,.](\d{3})(?!\d)/g, '$1$2')
    .replace(/(\d)[,.](\d{3})(?!\d)/g, '$1$2')
    .replace(/(\d)\s*[.,]\s*-/g, '$1')
    .replace(/(\d)\s*-(?=\s|$)/g, '$1')
}
/** OCR puts spaces between Thai letters: glue them back for a readable name */
const glueThai = (t: string) => t.replace(/([฀-๿])\s+(?=[฀-๿])/g, '$1').replace(/\s+/g, ' ').trim()
const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(1, Math.abs(b) * 0.01)
const round2 = (n: number) => Math.round(n * 100) / 100

export function parseBillText(text: string, products: VoiceProduct[], customers: string[] = []): BillRead {
  const byId = new Map(products.map((p) => [p.id, p]))
  const shopPrice = (id: string, unit: VoiceUnit) => { const p = byId.get(id); return p ? (unit === 'bag' ? p.bagPrice : p.kgPrice) || 0 : 0 }
  let customer = ''
  let statedTotal: number | null = null
  const lines: BillLine[] = []

  for (let raw of text.split(/\r?\n/)) {
    // "ข้ า ว  2  ถุ ง  1 , 5 0 0": letters read one by one; wide gaps are the real word breaks
    const words = raw.trim().split(/\s+/)
    if (words.length > 4 && words.filter((w) => w.length <= 2).length / words.length > 0.6) raw = raw.trim().split(/\s{2,}/).map((w) => w.replace(/\s+/g, '')).join(' ')
    const line = cleanNumbers(raw).replace(/[|_~=*#"“”'`]+/g, ' ').replace(/\s+/g, ' ').trim()
    if (line.replace(/[^฀-๿a-z0-9]/gi, '').length < 2) continue

    const cm = line.match(CUSTOMER)
    if (cm && !lines.length && !customer) { customer = glueThai(cm[1].replace(/[\d:]/g, '')); continue }
    const known = customers.find((c) => c.length >= 2 && glueThai(line).replace(/\s/g, '').includes(c.replace(/\s/g, '')))
    if (known && !customer && !/\d/.test(line)) { customer = known; continue }

    if (IGNORE_MONEY.test(line)) continue
    if (TOTAL.test(line) && !UNIT_RE.test(line)) {
      const nums = [...line.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]))
      if (nums.length) {
        const v = nums[nums.length - 1]
        // the grand total is the last / largest "รวม" figure on the bill
        if (statedTotal === null || /ทั้งสิ้น|สุทธิ|ชำระ/.test(line) || v > statedTotal) statedTotal = v
      }
      continue
    }
    if (SKIP.test(line) || /\d{1,2}\s*[/-]\s*\d{1,2}\s*[/-]\s*\d{2,4}/.test(line)) continue

    // numbers in the line, a leading "1." / "1)" is just the line number
    const body = line.replace(/^\d{1,2}\s*[.)]\s*(?=\D)/, '')
    const tokens = [...body.matchAll(/(\d+(?:\.\d+)?)\s*(กิโลกรัม|กิโล|ก\.ก\.?|กก\.?|kg|โล|กระสอบ|ถุง|แพ็ค|แพค|ห่อ|ถง)?/gi)]
    let qty: number | null = null
    let unit: VoiceUnit | null = null
    const money: number[] = []
    for (const t of tokens) {
      const v = Number(t[1])
      if (t[2] && qty === null) { qty = v; unit = unitOf(t[2]) } else money.push(v)
    }
    if (!unit) { const u = body.match(UNIT_RE); if (u) unit = unitOf(u[1]) }

    const nameText = glueThai(body.replace(/\d+(?:\.\d+)?/g, ' ').replace(new RegExp(UNIT_RE.source, 'gi'), ' ').replace(/(บาท|บ\.|@|ละ|x|×|=|:)/gi, ' ').replace(/[^฀-๿a-z0-9%\s.-]/gi, ' '))
    const letters = nameText.replace(/[^฀-๿a-z]/gi, '')
    if (letters.length < 2) continue

    // which shop product is it?
    const guess = parseVoiceOrder(nameText, products).items.find((i) => i.productId)
    const productId = guess?.productId ?? ''
    // a line that is not a shop product must look like a bill line (amount + unit, or price and total),
    // so smudges and ruled lines read as "เพ ล1" are not turned into items
    if (!productId && !(qty !== null || money.length >= 2 || (letters.length >= 4 && money.some((v) => v >= 10)))) continue
    const u: VoiceUnit = unit ?? (productId ? (shopPrice(productId, 'bag') || !shopPrice(productId, 'kg') ? 'bag' : 'kg') : 'bag')
    const shop = productId ? shopPrice(productId, u) : 0

    let q = qty, price = 0, unsure = !productId
    if (money.length >= 3 && q === null) { q = money[money.length - 3]; money.splice(money.length - 3, 1) }
    if (money.length >= 2) {
      const [p, amount] = money.slice(-2)
      if (q === null) q = p > 0 && close(Math.round(amount / p), amount / p) ? Math.round(amount / p) : 1
      if (close(q * p, amount)) price = p
      else { price = round2(amount / (q || 1)); unsure = true }
    } else if (money.length === 1) {
      const v = money[0]
      if (q === null) {
        if (shop && v > shop && close(Math.round(v / shop) * shop, v)) { q = Math.round(v / shop); price = shop }
        else { q = 1; price = v }
      } else if (shop) {
        price = Math.abs(v - shop * q) <= Math.abs(v - shop) ? round2(v / q) : v
      } else {
        // a single figure after the amount is usually the line total
        price = round2(v / q)
        if (q > 1) unsure = true
      }
    } else {
      price = shop
      if (!price) unsure = true
    }
    const p = byId.get(productId)
    lines.push({
      productId,
      name: p ? (p.brand?.trim() ? `${p.name} ${p.brand}` : p.name) : nameText,
      unit: u,
      qty: q ?? 1,
      price,
      unsure,
    })
  }
  return { customer, lines, statedTotal }
}
