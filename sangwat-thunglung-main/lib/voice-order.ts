// Turns spoken Thai (speech-to-text output) into an order, without any paid AI service.
// Example: "ลุงชัย เอาข้าวเหนียวตราเสือดำสองถุง หอมมะลิห้ากิโล"
//   -> customer "ลุงชัย", items [ข้าวเหนียว ตราเสือดำ × 2 ถุง, ข้าวหอมมะลิ × 5 กก.]

export type VoiceUnit = 'bag' | 'kg'
export type VoiceProduct = { id: string; name: string; brand?: string; bagPrice: number; kgPrice: number }
export type VoiceItem = {
  productId: string
  unit: VoiceUnit
  qty: number
  /** other products the same words could mean (shown as a choice in the app) */
  alternatives: string[]
  /** true when no amount was heard and 1 was assumed */
  qtyGuessed: boolean
}
export type VoiceParse = { customer: string; items: VoiceItem[]; unknown: string[]; text: string }

// ---------------------------------------------------------------- text helpers

const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙'
const strip = (s: string) =>
  s.toLowerCase()
    .replace(/[๐-๙]/g, (d) => String(THAI_DIGITS.indexOf(d)))
    .replace(/(\d),(\d)/g, '$1$2')
    .replace(/[\s"'“”‘’()[\]{}!?,:;·…]+/g, '')

// ---------------------------------------------------------------- numbers

const DIGIT_WORDS: [string, number][] = [
  ['ศูนย์', 0], ['หนึ่ง', 1], ['เอ็ด', 1], ['สอง', 2], ['ยี่', 2], ['สาม', 3], ['สี่', 4], ['ห้า', 5],
  ['หก', 6], ['เจ็ด', 7], ['แปด', 8], ['เก้า', 9],
]
const MULTIPLIERS: [string, number][] = [['ล้าน', 1_000_000], ['แสน', 100_000], ['หมื่น', 10_000], ['พัน', 1000], ['ร้อย', 100], ['สิบ', 10]]
const NUMBER_WORD = new RegExp(`^(?:${[...DIGIT_WORDS, ...MULTIPLIERS].map(([w]) => w).join('|')})+`)

/** reads a run of Thai number words, e.g. "สองพันห้าร้อย" -> 2500, "ยี่สิบเอ็ด" -> 21 */
export function thaiWordsToNumber(words: string): number | null {
  let total = 0, current = 0, i = 0, any = false
  while (i < words.length) {
    const d = DIGIT_WORDS.find(([w]) => words.startsWith(w, i))
    if (d) { current = d[1]; i += d[0].length; any = true; continue }
    const m = MULTIPLIERS.find(([w]) => words.startsWith(w, i))
    if (m) {
      if (m[1] >= 1_000_000) { total = (total + (current || 1)) * m[1]; current = 0 }
      else { total += (current || 1) * m[1]; current = 0 }
      i += m[0].length; any = true; continue
    }
    return null
  }
  return any ? total + current : null
}

/** a number at position i: arabic digits, Thai number words, "ครึ่ง", decimals with "จุด" or "." */
function readNumber(s: string, i: number): { value: number; end: number } | null {
  const rest = s.slice(i)
  let m = rest.match(/^\d+(?:\.\d+)?/)
  let value: number | null = null
  let len = 0
  if (m) { value = Number(m[0]); len = m[0].length }
  else {
    m = rest.match(NUMBER_WORD)
    if (m) { value = thaiWordsToNumber(m[0]); len = m[0].length }
  }
  if (value === null) {
    if (rest.startsWith('ครึ่ง')) return { value: 0.5, end: i + 'ครึ่ง'.length }
    return null
  }
  // decimals: "สองจุดห้า" / "2จุด5"
  const after = s.slice(i + len)
  if (after.startsWith('จุด')) {
    const dm = after.slice(3).match(/^(\d+)/) ?? after.slice(3).match(NUMBER_WORD)
    if (dm) {
      const digits = /^\d+$/.test(dm[0]) ? dm[0] : String(thaiWordsToNumber(dm[0]) ?? '')
      if (digits) { value = Number(`${value}.${digits}`); len += 3 + dm[0].length }
    }
  }
  return { value, end: i + len }
}

// ---------------------------------------------------------------- units

const UNIT_WORDS: [string, VoiceUnit, number][] = [
  ['กิโลกรัม', 'kg', 1], ['กิโล', 'kg', 1], ['กก.', 'kg', 1], ['กก', 'kg', 1], ['kg', 'kg', 1], ['โล', 'kg', 1], ['ขีด', 'kg', 0.1],
  ['กระสอบ', 'bag', 1], ['ถุง', 'bag', 1], ['แพ็ค', 'bag', 1], ['ห่อ', 'bag', 1],
]
const readUnit = (s: string, i: number) => {
  const u = UNIT_WORDS.find(([w]) => s.startsWith(w, i))
  return u ? { unit: u[1], factor: u[2], end: i + u[0].length } : null
}

// words that carry no meaning for the order
const FILLERS = ['แล้วก็', 'แล้ว', 'และ', 'กับ', 'อีก', 'ก็', 'เอา', 'ขอ', 'สั่ง', 'ซื้อ', 'ให้', 'ด้วย', 'หน่อย', 'ครับ', 'ค่ะ', 'คะ', 'นะ', 'จ้า', 'จ้ะ', 'ละ', 'ที่', 'เป็น', 'ของ', 'ลูกค้า', 'ชื่อ', 'บิล', 'ออเดอร์', 'รายการ', 'ข้าวสาร']

// ---------------------------------------------------------------- products

type Alias = { text: string; ids: string[]; kind: 'name' | 'brand' }

function buildAliases(products: VoiceProduct[]): Alias[] {
  const map = new Map<string, Alias>()
  const add = (raw: string, id: string, kind: Alias['kind']) => {
    const text = strip(raw)
    if (text.length < 2) return
    const a = map.get(`${kind}:${text}`) ?? { text, ids: [], kind }
    if (!a.ids.includes(id)) a.ids.push(id)
    map.set(`${kind}:${text}`, a)
  }
  for (const p of products) {
    const name = p.name || ''
    add(name, p.id, 'name')
    const plain = name.replace(/[\d.%]+/g, '').replace(/\b(กก|กิโล|ถุง)\b/g, '')
    add(plain, p.id, 'name')
    if (strip(plain).startsWith('ข้าว') && strip(plain).length > 5) add(strip(plain).slice(4), p.id, 'name')
    const brand = (p.brand || '').trim()
    if (brand) {
      add(brand, p.id, 'brand')
      if (strip(brand).startsWith('ตรา') && strip(brand).length > 4) add(strip(brand).slice(3), p.id, 'brand')
    }
  }
  return [...map.values()].sort((a, b) => b.text.length - a.text.length)
}

type Event =
  | { type: 'product'; start: number; end: number; ids: string[]; alternatives: string[] }
  | { type: 'qty'; start: number; end: number; value: number; unit?: VoiceUnit }

// ---------------------------------------------------------------- main

export function parseVoiceOrder(text: string, products: VoiceProduct[], knownCustomers: string[] = []): VoiceParse {
  const s = strip(text)
  const aliases = buildAliases(products)
  const used = new Array(s.length).fill(false)

  // 1. product mentions (longest alias first, no overlaps)
  const hits: { start: number; end: number; alias: Alias }[] = []
  for (const a of aliases) {
    let from = 0
    while (true) {
      const at = s.indexOf(a.text, from)
      if (at < 0) break
      const end = at + a.text.length
      if (!used.slice(at, end).some(Boolean)) {
        hits.push({ start: at, end, alias: a })
        for (let k = at; k < end; k++) used[k] = true
      }
      from = at + 1
    }
  }
  hits.sort((a, b) => a.start - b.start)

  // name + brand said together ("ข้าวเหนียวตราเสือดำ") form one mention
  const events: Event[] = []
  for (let i = 0; i < hits.length; i++) {
    let start = hits[i].start, end = hits[i].end
    let ids = [...hits[i].alias.ids]
    let union = [...ids]
    while (i + 1 < hits.length && hits[i + 1].start - end <= 3 && hits[i + 1].alias.kind !== hits[i].alias.kind) {
      const between = s.slice(end, hits[i + 1].start)
      if (/\d/.test(between) || readNumber(between, 0) || readUnit(between, 0)) break
      const next = hits[i + 1].alias.ids
      const both = ids.filter((id) => next.includes(id))
      if (!both.length) break
      ids = both
      union = [...new Set([...union, ...next])]
      end = hits[i + 1].end
      i++
    }
    events.push({ type: 'product', start, end, ids, alternatives: union.filter((id) => id !== ids[0]) })
  }

  // 2. amounts: a number (with optional unit / "ครึ่ง"), or a unit on its own ("ถุงนึง")
  for (let i = 0; i < s.length; i++) {
    if (used[i]) continue
    const n = readNumber(s, i)
    if (n && !used.slice(i, n.end).some(Boolean)) {
      let value = n.value, end = n.end, unit: VoiceUnit | undefined
      const u = readUnit(s, end)
      if (u) { unit = u.unit; value *= u.factor; end = u.end }
      if (s.startsWith('ครึ่ง', end) && n.value !== 0.5) { value += 0.5 * (u?.factor ?? 1); end += 'ครึ่ง'.length }
      if (s.startsWith('บาท', end)) { for (let k = i; k < end + 3; k++) used[k] = true; i = end + 2; continue } // a price, not an amount
      events.push({ type: 'qty', start: i, end, value: Math.round(value * 1000) / 1000, unit })
      for (let k = i; k < end; k++) used[k] = true
      i = end - 1
      continue
    }
    const u = readUnit(s, i)
    if (u) {
      let end = u.end, value = u.factor
      if (s.startsWith('นึง', end) || s.startsWith('หนึ่ง', end)) end += s.startsWith('นึง', end) ? 3 : 5
      else if (s.startsWith('ครึ่ง', end)) { value = 0.5 * u.factor; end += 5 }
      events.push({ type: 'qty', start: i, end, value, unit: u.unit })
      for (let k = i; k < end; k++) used[k] = true
      i = end - 1
    }
  }
  events.sort((a, b) => a.start - b.start)

  // 3. pair amounts with products ("ข้าวเหนียวสองถุง" and also "สองถุงข้าวเหนียว")
  const byId = new Map(products.map((p) => [p.id, p]))
  const items: VoiceItem[] = []
  let waiting: VoiceItem | null = null
  let pendingQty: Extract<Event, { type: 'qty' }> | null = null
  const defaultUnit = (id: string): VoiceUnit => ((byId.get(id)?.bagPrice ?? 0) > 0 || !(byId.get(id)?.kgPrice) ? 'bag' : 'kg')
  for (const e of events) {
    if (e.type === 'product') {
      const item: VoiceItem = { productId: e.ids[0], unit: defaultUnit(e.ids[0]), qty: 1, alternatives: [...e.ids.slice(1), ...e.alternatives].filter((v, k, a) => a.indexOf(v) === k), qtyGuessed: true }
      if (pendingQty && !waiting) {
        item.qty = pendingQty.value; item.unit = pendingQty.unit ?? item.unit; item.qtyGuessed = false
        pendingQty = null
        items.push(item)
      } else {
        items.push(item)
        waiting = item
      }
    } else if (waiting) {
      waiting.qty = e.value; waiting.unit = e.unit ?? waiting.unit; waiting.qtyGuessed = false
      waiting = null
    } else {
      pendingQty = e
    }
  }

  // same product and unit said twice -> add up
  const merged: VoiceItem[] = []
  for (const it of items) {
    const same = merged.find((m) => m.productId === it.productId && m.unit === it.unit)
    if (same) { same.qty = Math.round((same.qty + it.qty) * 1000) / 1000; same.qtyGuessed = same.qtyGuessed && it.qtyGuessed }
    else merged.push({ ...it })
  }

  // 4. customer: a known customer anywhere, else the words before the first product / amount
  const firstEvent = events[0]?.start ?? s.length
  let customer = ''
  const known = [...knownCustomers].filter(Boolean).sort((a, b) => b.length - a.length).find((c) => strip(c).length >= 2 && s.includes(strip(c)))
  if (known) {
    customer = known
    const at = s.indexOf(strip(known))
    for (let k = at; k < at + strip(known).length; k++) used[k] = true
  } else {
    let head = s.slice(0, firstEvent)
    const named = head.match(/(?:ลูกค้า|ชื่อ)(.+)$/)
    if (named) head = named[1]
    customer = removeFillers(head)
    for (let k = 0; k < firstEvent; k++) used[k] = true
  }

  // 5. anything left over that we could not understand (shown so the user can try again)
  const unknown: string[] = []
  let buf = ''
  for (let k = 0; k <= s.length; k++) {
    if (k < s.length && !used[k]) buf += s[k]
    else if (buf) { const left = removeFillers(buf); if (left.length >= 2) unknown.push(left); buf = '' }
  }

  return { customer, items: merged, unknown, text }
}

function removeFillers(t: string) {
  let out = t
  let changed = true
  while (changed && out) {
    changed = false
    for (const f of FILLERS) {
      if (out.startsWith(f)) { out = out.slice(f.length); changed = true }
      if (out.endsWith(f) && out.length > f.length) { out = out.slice(0, -f.length); changed = true }
    }
  }
  return FILLERS.includes(out) ? '' : out
}

/** Thai words for an amount of money, for reading the total aloud ("2,590" -> "สองพันห้าร้อยเก้าสิบ บาท") */
export function bahtText(amount: number) {
  const n = Math.round(amount * 100) / 100
  const words = (x: number): string => {
    if (x === 0) return 'ศูนย์'
    const units = ['', 'สิบ', 'ร้อย', 'พัน', 'หมื่น', 'แสน']
    const digits = ['', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า']
    if (x >= 1_000_000) return `${words(Math.floor(x / 1_000_000))}ล้าน${x % 1_000_000 ? words(x % 1_000_000) : ''}`
    const ds = String(x).split('').reverse()
    let out = ''
    ds.forEach((d, pos) => {
      const v = Number(d)
      if (!v) return
      let w = digits[v]
      if (pos === 1 && v === 1) w = ''
      if (pos === 1 && v === 2) w = 'ยี่'
      if (pos === 0 && v === 1 && ds.length > 1 && Number(ds[1]) > 0) w = 'เอ็ด'
      out = w + units[pos] + out
    })
    return out
  }
  const baht = Math.floor(n)
  const satang = Math.round((n - baht) * 100)
  return `${words(baht)}บาท${satang ? `${words(satang)}สตางค์` : 'ถ้วน'}`
}
