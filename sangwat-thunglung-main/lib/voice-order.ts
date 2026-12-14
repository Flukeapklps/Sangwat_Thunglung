// Turns spoken Thai (speech-to-text output) into a bill, without any paid AI service.
// Example: "ฟุก ข้าวเหนียวตาเสือดำ 1 ถุง 1,500 บาท แล้วก็ข้าวเหนียวตาฉัด 2,000 บาท 1 ถุง"
//   -> customer "ฟุก"
//      ข้าวเหนียว ตราเสือดำ (a product in the shop) × 1 ถุง @ 1,500
//      ข้าวเหนียว ตราฉัด (not in the shop: kept as a free-text line) × 1 ถุง @ 2,000

export type VoiceUnit = 'bag' | 'kg'
export type VoiceProduct = { id: string; name: string; brand?: string; bagPrice: number; kgPrice: number }
export type VoiceItem = {
  /** product in the shop, or '' for a line that is not in the product list */
  productId: string
  /** display name for lines that are not in the product list */
  name?: string
  unit: VoiceUnit
  qty: number
  /** price per unit that was said ("ถุงละ 1500", or "1 ถุง 1500 บาท"); otherwise the shop price is used */
  price?: number
  /** other products the same words could mean (shown as a choice in the app) */
  alternatives: string[]
  /** true when no amount was heard and 1 was assumed */
  qtyGuessed: boolean
}
export type VoiceParse = { customer: string; items: VoiceItem[]; unknown: string[]; text: string }

// ---------------------------------------------------------------- text helpers

const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙'
/** lower-case, Thai digits -> 0-9, drop thousands commas, punctuation -> space, single spaces */
const normalize = (t: string) =>
  t.toLowerCase()
    .replace(/[๐-๙]/g, (d) => String(THAI_DIGITS.indexOf(d)))
    .replace(/(\d),(?=\d{3}(?!\d))/g, "$1")
    .replace(/["'“”‘’()[\]{}!?,:;·…]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
const squash = (t: string) => normalize(t).replace(/\s+/g, '')

// ---------------------------------------------------------------- numbers

const DIGIT_WORDS: [string, number][] = [
  ['ศูนย์', 0], ['หนึ่ง', 1], ['เอ็ด', 1], ['สอง', 2], ['ยี่', 2], ['สาม', 3], ['สี่', 4], ['ห้า', 5],
  ['หก', 6], ['เจ็ด', 7], ['แปด', 8], ['เก้า', 9],
]
const MULTIPLIERS: [string, number][] = [['ล้าน', 1_000_000], ['แสน', 100_000], ['หมื่น', 10_000], ['พัน', 1000], ['ร้อย', 100], ['สิบ', 10]]
const NUMBER_WORD = new RegExp(`^(?:${[...DIGIT_WORDS, ...MULTIPLIERS].map(([w]) => w).join('|')})+`)

/**
 * Reads Thai number words: "สองพันห้าร้อย" -> 2500, "ยี่สิบเอ็ด" -> 21.
 * Market style shortcuts too: "พันห้า" -> 1500, "สองพันสาม" -> 2300, "ร้อยห้า" -> 150.
 */
export function thaiWordsToNumber(words: string): number | null {
  let total = 0, current = 0, i = 0, any = false
  let lastMult = 0, digitAfterMult = false
  while (i < words.length) {
    const d = DIGIT_WORDS.find(([w]) => words.startsWith(w, i))
    if (d) { current = d[1]; i += d[0].length; any = true; digitAfterMult = lastMult > 0; continue }
    const m = MULTIPLIERS.find(([w]) => words.startsWith(w, i))
    if (m) {
      if (m[1] >= 1_000_000) total = (total + (current || 1)) * m[1]
      else total += (current || 1) * m[1]
      current = 0; lastMult = m[1]; digitAfterMult = false
      i += m[0].length; any = true; continue
    }
    return null
  }
  if (!any) return null
  // "พันห้า": a lone digit right after พัน / ร้อย / หมื่น means the next place down
  if (current && digitAfterMult && lastMult >= 100) return total + current * (lastMult / 10)
  return total + current
}

/** a number at position i: digits, Thai number words, "ครึ่ง", decimals with "จุด" or "." */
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

// ---------------------------------------------------------------- units & words

const UNIT_WORDS: [string, VoiceUnit, number][] = [
  ['กิโลกรัม', 'kg', 1], ['กิโล', 'kg', 1], ['กก.', 'kg', 1], ['กก', 'kg', 1], ['kg', 'kg', 1], ['โล', 'kg', 1], ['ขีด', 'kg', 0.1],
  ['กระสอบ', 'bag', 1], ['ถุง', 'bag', 1], ['แพ็ค', 'bag', 1], ['ห่อ', 'bag', 1],
]
const readUnit = (s: string, i: number) => {
  const u = UNIT_WORDS.find(([w]) => s.startsWith(w, i))
  return u ? { unit: u[1], factor: u[2], end: i + u[0].length } : null
}
const MONEY = ['บาท', 'บ.']

// words that carry no meaning for the order
const FILLERS = ['แล้วก็', 'แล้ว', 'และ', 'กับ', 'อีก', 'ก็', 'เอา', 'ขอ', 'สั่ง', 'ซื้อ', 'ให้', 'ด้วย', 'หน่อย', 'ครับ', 'ค่ะ', 'คะ', 'นะ', 'จ้า', 'จ้ะ', 'ที่', 'เป็น', 'ของ', 'ลูกค้า', 'ชื่อ', 'บิล', 'ออเดอร์', 'รายการ', 'ราคา', 'รวม', 'ทั้งหมด', 'เท่าไร', 'ละ']
function removeFillers(t: string) {
  let out = t
  let changed = true
  while (changed && out) {
    changed = false
    for (const f of FILLERS) {
      if (out.startsWith(f) && out.length > f.length) { out = out.slice(f.length); changed = true }
      if (out.endsWith(f) && out.length > f.length) { out = out.slice(0, -f.length); changed = true }
    }
  }
  return FILLERS.includes(out) ? '' : out
}

// ---------------------------------------------------------------- products

type Alias = { text: string; ids: string[]; kind: 'name' | 'brand' }

function buildAliases(products: VoiceProduct[]): Alias[] {
  const map = new Map<string, Alias>()
  const add = (raw: string, id: string, kind: Alias['kind']) => {
    const text = squash(raw)
    if (text.length < 2) return
    const a = map.get(`${kind}:${text}`) ?? { text, ids: [], kind }
    if (!a.ids.includes(id)) a.ids.push(id)
    map.set(`${kind}:${text}`, a)
  }
  for (const p of products) {
    const name = squash(p.name || '')
    add(name, p.id, 'name')
    const plain = name.replace(/[\d.%]+/g, '')
    add(plain, p.id, 'name')
    if (plain.startsWith('ข้าว') && plain.length > 5) add(plain.slice(4), p.id, 'name')
    const brand = squash(p.brand || '')
    if (brand) {
      add(brand, p.id, 'brand')
      // speech recognition often writes "ตา" for "ตรา"
      if (brand.startsWith('ตรา') && brand.length > 4) { add(brand.slice(3), p.id, 'brand'); add(`ตา${brand.slice(3)}`, p.id, 'brand') }
    }
  }
  return [...map.values()].sort((a, b) => b.text.length - a.text.length)
}

type Ev =
  | { type: 'product'; start: number; end: number; ids: string[]; alternatives: string[] }
  | { type: 'qty'; start: number; end: number; value: number; unit?: VoiceUnit }
  | { type: 'price'; start: number; end: number; value: number; perUnit: boolean }
  | { type: 'number'; start: number; end: number; value: number }
  | { type: 'text'; start: number; end: number; text: string }

type Building = VoiceItem & { _total?: number; _perUnit?: number; _fromProduct?: boolean; _hasPrice?: boolean }

// ---------------------------------------------------------------- main

export function parseVoiceOrder(text: string, products: VoiceProduct[], knownCustomers: string[] = []): VoiceParse {
  // work on a copy without spaces, but remember where the spaces were (word boundaries)
  const norm = normalize(text)
  let s = ''
  const boundary = new Set<number>()
  for (const ch of norm) { if (ch === ' ') boundary.add(s.length); else s += ch }
  const used = new Array(s.length).fill(false)
  const mark = (a: number, b: number) => { for (let k = a; k < b; k++) used[k] = true }
  const free = (a: number, b: number) => !used.slice(a, b).some(Boolean)

  // 0. a customer we already know, anywhere in the sentence
  let customer = ''
  const known = [...knownCustomers].filter(Boolean).sort((a, b) => b.length - a.length)
    .find((c) => squash(c).length >= 2 && s.includes(squash(c)))
  if (known) { const at = s.indexOf(squash(known)); mark(at, at + squash(known).length); customer = known }

  // 1. product mentions (longest alias first, no overlaps)
  const aliases = buildAliases(products)
  const hits: { start: number; end: number; alias: Alias }[] = []
  for (const a of aliases) {
    let from = 0
    while (true) {
      const at = s.indexOf(a.text, from)
      if (at < 0) break
      const end = at + a.text.length
      if (free(at, end)) { hits.push({ start: at, end, alias: a }); mark(at, end) }
      from = at + 1
    }
  }
  hits.sort((a, b) => a.start - b.start)
  const events: Ev[] = []
  for (let i = 0; i < hits.length; i++) {
    let { start, end } = hits[i]
    let ids = [...hits[i].alias.ids]
    let union = [...ids]
    // name + brand said together ("ข้าวเหนียวตราเสือดำ") form one mention
    while (i + 1 < hits.length && hits[i + 1].start - end <= 3 && hits[i + 1].alias.kind !== hits[i].alias.kind) {
      const between = s.slice(end, hits[i + 1].start)
      if (/\d/.test(between) || readNumber(between, 0) || readUnit(between, 0)) break
      const both = ids.filter((id) => hits[i + 1].alias.ids.includes(id))
      if (!both.length) break
      ids = both
      union = [...new Set([...union, ...hits[i + 1].alias.ids])]
      end = hits[i + 1].end
      i++
    }
    events.push({ type: 'product', start, end, ids, alternatives: union.filter((id) => id !== ids[0]) })
  }

  // 2. amounts, prices and plain numbers
  for (let i = 0; i < s.length; i++) {
    if (used[i]) continue
    // "ถุงละ 1500" / "กิโลละ 30": price per unit
    const perUnitWord = readUnit(s, i)
    if (perUnitWord && s.startsWith('ละ', perUnitWord.end)) {
      const n = readNumber(s, perUnitWord.end + 2)
      if (n) {
        let end = n.end
        const money = MONEY.find((w) => s.startsWith(w, end))
        if (money) end += money.length
        events.push({ type: 'price', start: i, end, value: n.value, perUnit: true })
        mark(i, end); i = end - 1; continue
      }
    }
    const n = readNumber(s, i)
    if (n && free(i, n.end)) {
      let value = n.value, end = n.end
      const money = MONEY.find((w) => s.startsWith(w, end))
      if (money) {
        end += money.length
        events.push({ type: 'price', start: i, end, value, perUnit: false })
        mark(i, end); i = end - 1; continue
      }
      const u = readUnit(s, end)
      if (u) {
        value *= u.factor; end = u.end
        if (s.startsWith('ครึ่ง', end) && n.value !== 0.5) { value += 0.5 * u.factor; end += 5 }
        events.push({ type: 'qty', start: i, end, value: Math.round(value * 1000) / 1000, unit: u.unit })
      } else {
        events.push({ type: 'number', start: i, end, value })
      }
      mark(i, end); i = end - 1; continue
    }
    if (perUnitWord) {
      let end = perUnitWord.end, value = perUnitWord.factor
      if (s.startsWith('นึง', end)) end += 3
      else if (s.startsWith('หนึ่ง', end)) end += 5
      else if (s.startsWith('ครึ่ง', end)) { value = 0.5 * perUnitWord.factor; end += 5 }
      events.push({ type: 'qty', start: i, end, value, unit: perUnitWord.unit })
      mark(i, end); i = end - 1; continue
    }
    if (MONEY.some((w) => s.startsWith(w, i))) { const w = MONEY.find((x) => s.startsWith(x, i))!; mark(i, i + w.length); i += w.length - 1 }
  }

  // 3. leftover words, split at the spaces that were in the speech
  let buf = '', bufStart = -1
  const flush = (k: number) => {
    if (buf) {
      const t = removeFillers(buf)
      if (t.length >= 2) events.push({ type: 'text', start: bufStart, end: k, text: t })
    }
    buf = ''; bufStart = -1
  }
  for (let k = 0; k <= s.length; k++) {
    if (k === s.length || used[k] || boundary.has(k)) flush(k)
    if (k < s.length && !used[k]) { if (!buf) bufStart = k; buf += s[k] }
  }
  events.sort((a, b) => a.start - b.start)

  // 4. build the bill lines in the order they were said
  const byId = new Map(products.map((p) => [p.id, p]))
  const defaultUnit = (id: string): VoiceUnit => (!id || (byId.get(id)?.bagPrice ?? 0) > 0 || !(byId.get(id)?.kgPrice) ? 'bag' : 'kg')
  const items: Building[] = []
  const unknown: string[] = []
  let cur: Building | null = null
  let pendingQty: Extract<Ev, { type: 'qty' }> | null = null
  let pendingPrice: Extract<Ev, { type: 'price' }> | null = null
  const startItem = (it: Building) => {
    if (pendingQty) { it.qty = pendingQty.value; it.unit = pendingQty.unit ?? it.unit; it.qtyGuessed = false; pendingQty = null }
    if (pendingPrice) { setPrice(it, pendingPrice.value, pendingPrice.perUnit); pendingPrice = null }
    items.push(it); cur = it
  }
  const setPrice = (it: Building, value: number, perUnit: boolean) => {
    if (perUnit) it._perUnit = value
    else it._total = value
    it._hasPrice = true
  }
  const nextNonText = (from: number) => events.slice(from + 1).find((e) => e.type !== 'text')

  events.forEach((e, idx) => {
    if (e.type === 'product') {
      startItem({ productId: e.ids[0], unit: defaultUnit(e.ids[0]), qty: 1, alternatives: [...e.ids.slice(1), ...e.alternatives].filter((v, k, a) => a.indexOf(v) === k), qtyGuessed: true, _fromProduct: true })
      return
    }
    if (e.type === 'text') {
      const c = cur as Building | null
      // a brand right after a product name that is not that product's brand: "ข้าวเหนียว ตาฉัด"
      if (c && c._fromProduct && c.qtyGuessed && !c._hasPrice && /^(ตรา|ตา)/.test(e.text)) {
        const p = byId.get(c.productId)
        c.name = `${p?.name ?? ''} ${e.text.replace(/^ตา(?!ร)/, 'ตรา')}`.trim()
        c.productId = ''; c.alternatives = []; c._fromProduct = false
        return
      }
      const next = nextNonText(idx)
      const beforeAnyItem = !items.length && !customer
      const nextIsProduct = !next || next.type === 'product'
      if (beforeAnyItem && nextIsProduct) { customer = e.text; return }
      if (!nextIsProduct) {
        // words followed by an amount or price: a line that is not in the product list
        if (beforeAnyItem) {
          const following = events.slice(idx + 1).find((x) => x.type === 'text' && x.start < (next?.start ?? Infinity))
          if (following) { customer = e.text; return }
        }
        startItem({ productId: '', name: e.text, unit: 'bag', qty: 1, alternatives: [], qtyGuessed: true })
        return
      }
      unknown.push(e.text)
      return
    }
    const c = cur as Building | null
    if (e.type === 'qty') {
      if (c && c.qtyGuessed) { c.qty = e.value; c.unit = e.unit ?? c.unit; c.qtyGuessed = false }
      else pendingQty = e
      return
    }
    if (e.type === 'price') {
      if (c && !c._hasPrice) setPrice(c, e.value, e.perUnit)
      else pendingPrice = e
      return
    }
    // a plain number: an amount if the line has none yet, otherwise its price
    if (c && c.qtyGuessed && e.value < 100) { c.qty = e.value; c.qtyGuessed = false }
    else if (c && !c._hasPrice) setPrice(c, e.value, false)
    else unknown.push(String(e.value))
  })

  // 5. prices: a total for the line ("2 ถุง 3000 บาท") becomes a price per unit
  const out: VoiceItem[] = []
  for (const it of items) {
    const { _total, _perUnit, _fromProduct, _hasPrice, ...item } = it
    if (_perUnit !== undefined) item.price = _perUnit
    else if (_total !== undefined) item.price = Math.round((_total / (item.qty || 1)) * 100) / 100
    // the same shop product, unit and price said twice -> add up
    const same = out.find((m) => m.productId && m.productId === item.productId && m.unit === item.unit && m.price === item.price && !m.name && !item.name)
    if (same) { same.qty = Math.round((same.qty + item.qty) * 1000) / 1000; same.qtyGuessed = same.qtyGuessed && item.qtyGuessed }
    else out.push(item)
  }
  return { customer, items: out, unknown, text }
}

/** Thai words for an amount of money, for reading totals aloud ("2,590" -> "สองพันห้าร้อยเก้าสิบบาทถ้วน") */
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
