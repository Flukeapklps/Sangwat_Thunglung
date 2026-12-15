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
  /** extra words said right after the product: bag size "40K", "เชือกแดง" */
  detail?: string
  /** the counting word that was said when it is not ถุง / กิโล: "แพ็ค", "ขวด" */
  unitName?: string
}
export type VoiceParse = {
  customer: string; items: VoiceItem[]; unknown: string[]; text: string
  /** the bill total that was said ("รวมเงิน 23,650"), to check against the lines */
  total?: number
}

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
function readNumber(s: string, i: number, stop = Infinity): { value: number; end: number } | null {
  // a number never runs across a pause: "750 15 ถุง" is 750 then 15, not 75015
  const rest = s.slice(i, stop)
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
  ['กระสอบ', 'bag', 1], ['ถุง', 'bag', 1], ['แพ็ค', 'bag', 1], ['แพ็ก', 'bag', 1], ['แพค', 'bag', 1], ['แพก', 'bag', 1], ['ห่อ', 'bag', 1],
]
/** other things a shop counts: only taken as a unit right after a number ("3 ขวด") or as "ขวดละ 50" */
const COUNT_WORDS = ['แกลลอน', 'กระป๋อง', 'กล่อง', 'ขวด', 'ลัง', 'ถัง', 'มัด', 'แผง', 'ซอง', 'ชิ้น', 'โหล', 'แพ็ค', 'แพ็ก', 'แพค', 'แพก', 'ห่อ', 'กระสอบ']
const readUnit = (s: string, i: number, counted = false) => {
  const u = UNIT_WORDS.find(([w]) => s.startsWith(w, i))
  if (u) return { unit: u[1], factor: u[2], end: i + u[0].length, word: u[0] }
  const c = counted ? COUNT_WORDS.find((w) => s.startsWith(w, i)) : undefined
  return c ? { unit: 'bag' as VoiceUnit, factor: 1, end: i + c.length, word: c } : null
}
/** a unit word worth showing on the bill ("แพ็ค", "ขวด"); ถุง and กิโล are shown by the unit itself */
const unitNote = (word?: string) => (word && COUNT_WORDS.includes(word) && word !== 'กระสอบ' ? word.replace(/^แพ[็]?[คก]$/, 'แพ็ค') : undefined)
const MONEY = ['บาท', 'บ.']
/** bag size said after a product: "40K", "5 เค", "40 กิโล" */
const SIZE_K = /^(k|เค)/
const SIZE_KG = /^(กิโลกรัม|กิโล|กก\.?|kg|โล)/
/** "รวมเงิน 23650", "ยอดรวม", "ทั้งหมด": the bill total that was said */
const TOTAL_WORD = /(?:ยอดรวม|ยอดเงิน|รวมเงิน|รวมทั้งหมด|รวมทั้งสิ้น|รวมยอด|ทั้งหมด|ทั้งสิ้น|รวม)(?:เป็นเงิน|เป็น|เงิน)?/g

// words that carry no meaning for the order
const FILLERS = ['แล้วก็', 'แล้ว', 'และ', 'กับ', 'อีก', 'ก็', 'เอา', 'ขอ', 'สั่ง', 'ซื้อ', 'ให้', 'ด้วย', 'หน่อย', 'ครับ', 'ค่ะ', 'คะ', 'นะ', 'จ้า', 'จ้ะ', 'ที่', 'เป็น', 'ของ', 'ลูกค้า', 'ชื่อ', 'บิล', 'ออเดอร์', 'รายการ', 'ราคา', 'รวม', 'ทั้งหมด', 'เท่าไร', 'ละ']
// two-letter fillers ("ขอ", "ละ", "นะ") are only dropped as whole words: "ขอนเชียง", "ท่อนสาละ" are names
const FILLERS_LONGEST_FIRST = [...FILLERS].filter((f) => f.length >= 3).sort((a, b) => b.length - a.length)
function removeFillers(t: string) {
  let out = t
  let changed = true
  while (changed && out) {
    changed = false
    for (const f of FILLERS_LONGEST_FIRST) {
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
    // "อรุ่นทอง 40K" is also said "อรุ่นทอง 40 กิโล" / "อรุ่นทอง 40 เค", or just "อรุ่นทอง"
    const size = name.match(/(\d+(?:\.\d+)?)(k|เค|กิโลกรัม|กิโล|กก\.?|kg)/)
    if (size) {
      for (const w of ['k', 'เค', 'กิโล', 'กก', 'โล']) add(name.replace(size[0], size[1] + w), p.id, 'name')
      add(name.replace(size[0], ''), p.id, 'name')
    }
    // "ช้าง 5 ดาว" is also heard as "ช้างห้าดาว"
    if (/\d/.test(name)) add(name.replace(/\d+/g, (d) => numberWords(Number(d))), p.id, 'name')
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
  | { type: 'qty'; start: number; end: number; value: number; unit?: VoiceUnit; word?: string }
  | { type: 'size'; start: number; end: number; text: string }
  | { type: 'price'; start: number; end: number; value: number; perUnit: boolean }
  | { type: 'number'; start: number; end: number; value: number }
  | { type: 'text'; start: number; end: number; text: string; named: boolean }
  | { type: 'cancel'; start: number; end: number }
  | { type: 'correct'; start: number; end: number }

type Building = VoiceItem & { _total?: number; _perUnit?: number; _fromProduct?: boolean; _hasPrice?: boolean; _qtyFirst?: boolean }

// ---------------------------------------------------------------- main

export function parseVoiceOrder(text: string, products: VoiceProduct[], knownCustomers: string[] = []): VoiceParse {
  // work on a copy without spaces, but remember where the spaces were (word boundaries)
  const norm = normalize(text)
  let s = ''
  const boundary = new Set<number>()
  for (const ch of norm) { if (ch === ' ') boundary.add(s.length); else s += ch }
  const used = new Array(s.length).fill(false)
  const pauseAfter = (i: number) => { let k = i + 1; while (k < s.length && !boundary.has(k)) k++; return k }
  const mark = (a: number, b: number) => { for (let k = a; k < b; k++) used[k] = true }
  const free = (a: number, b: number) => !used.slice(a, b).some(Boolean)

  // 0. a customer we already know, anywhere in the sentence
  let customer = ''
  const known = [...knownCustomers].filter(Boolean).sort((a, b) => b.length - a.length)
    .find((c) => squash(c).length >= 2 && s.includes(squash(c)))
  if (known) { const at = s.indexOf(squash(known)); mark(at, at + squash(known).length); customer = known }

  // 0b. spoken corrections: "ยกเลิก" drops the last line, "ไม่ใช่ / แก้เป็น ..." changes the last line
  const commands: Ev[] = []
  for (const [re, type] of [[/ยกเลิก(?:รายการ)?(?:สุดท้าย|ล่าสุด|อันนี้|อันเมื่อกี้)?/g, 'cancel'], [/(?:ไม่ใช่|แก้เป็น|แก้ใหม่เป็น|เปลี่ยนเป็น|ขอแก้เป็น)/g, 'correct']] as const) {
    for (const m of s.matchAll(re)) if (free(m.index!, m.index! + m[0].length)) { commands.push({ type, start: m.index!, end: m.index! + m[0].length }); mark(m.index!, m.index! + m[0].length) }
  }

  // 0c. "รวมเงิน 23650 บาท": the total of the bill, not a line
  let total: number | undefined
  for (const m of s.matchAll(TOTAL_WORD)) {
    const at = m.index!, after = at + m[0].length
    if (!free(at, after)) continue
    const n = readNumber(s, after, pauseAfter(after))
    if (!n || n.value < 1 || readUnit(s, n.end) || !free(after, n.end)) continue
    let end = n.end
    const money = MONEY.find((w) => s.startsWith(w, end))
    if (money) end += money.length
    total = n.value
    mark(at, end)
  }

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
  const sizes = new Map<number, string>()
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
    // bag size right after the name: "กระต่ายทอง 40K", "กระต่ายทอง 40 กิโล 15 ถุง" (not "ข้าวขาว 10 กิโล" = 10 kg)
    const n = readNumber(s, end, pauseAfter(end))
    if (n && free(end, n.end)) {
      const k = s.slice(n.end).match(SIZE_K) ?? s.slice(n.end).match(SIZE_KG)
      if (k && free(n.end, n.end + k[0].length)) {
        const after = n.end + k[0].length
        let isSize = SIZE_K.test(k[0])
        if (!isSize) {
          const q = readNumber(s, after, pauseAfter(after))
          const u = readUnit(s, q ? q.end : after)
          isSize = !!u && u.unit === 'bag' && (!!q || s.startsWith('ละ', u.end))
        }
        if (isSize) { sizes.set(start, `${n.value}K`); mark(end, after); end = after }
      }
    }
    events.push({ type: 'product', start, end, ids, alternatives: union.filter((id) => id !== ids[0]) })
  }

  // 2. amounts, prices and plain numbers
  for (let i = 0; i < s.length; i++) {
    if (used[i]) continue
    // "ถุงละ 1500" / "กิโลละ 30": price per unit
    const perUnitWord = readUnit(s, i, s.startsWith('ละ', i + (COUNT_WORDS.find((w) => s.startsWith(w, i))?.length ?? 0)))
    if (perUnitWord && s.startsWith('ละ', perUnitWord.end)) {
      const n = readNumber(s, perUnitWord.end + 2, pauseAfter(perUnitWord.end + 2))
      if (n) {
        let end = n.end
        const money = MONEY.find((w) => s.startsWith(w, end))
        if (money) end += money.length
        events.push({ type: 'price', start: i, end, value: n.value, perUnit: true })
        mark(i, end); i = end - 1; continue
      }
    }
    let n = readNumber(s, i, pauseAfter(i))
    // Thai number words inside a name are not numbers: "แสนดีชมพู", "ช้างห้าดาว"
    if (n && !/\d/.test(s[i]) && !s.startsWith('ครึ่ง', i)) {
      const unitAfter = !!readUnit(s, n.end, true) || MONEY.some((w) => s.startsWith(w, n!.end))
      const edgeBefore = i === 0 || boundary.has(i) || used[i - 1]
      const edgeAfter = n.end >= s.length || boundary.has(n.end) || used[n.end] || /\d/.test(s[n.end])
      if (!unitAfter && !(edgeBefore && edgeAfter)) n = null
    }
    if (n && free(i, n.end)) {
      let value = n.value, end = n.end
      // bag size: "40K", "5 เค", or "40 กิโล" followed by an amount in bags ("40 กิโล 15 ถุง")
      const k = s.slice(end).match(SIZE_K) ?? s.slice(end).match(SIZE_KG)
      if (k && free(end, end + k[0].length)) {
        const after = end + k[0].length
        let isSize = SIZE_K.test(k[0])
        if (!isSize) {
          const q = readNumber(s, after, pauseAfter(after))
          const u = readUnit(s, q ? q.end : after, true)
          isSize = !!u && u.unit === 'bag' && (!!q || s.startsWith('ละ', u.end))
        }
        if (isSize) { events.push({ type: 'size', start: i, end: after, text: `${n.value}K` }); mark(i, after); i = after - 1; continue }
      }
      const money = MONEY.find((w) => s.startsWith(w, end))
      if (money) {
        end += money.length
        events.push({ type: 'price', start: i, end, value, perUnit: false })
        mark(i, end); i = end - 1; continue
      }
      const u = readUnit(s, end, true)
      if (u) {
        value *= u.factor; end = u.end
        if (s.startsWith('ครึ่ง', end) && n.value !== 0.5) { value += 0.5 * u.factor; end += 5 }
        events.push({ type: 'qty', start: i, end, value: Math.round(value * 1000) / 1000, unit: u.unit, word: u.word })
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

  // 2b. close-enough product words (speech recognition slips: "หอมมลิ", "เข้าเหนียว", "ตาเสือดํา")
  for (const span of freeSpans(used)) {
    let { start, end } = span
    while (end - start >= 3) {
      const best = fuzzyFind(s.slice(start, end), aliases)
      if (!best) break
      const a = start + best.at, b = a + best.len
      events.push({ type: 'product', start: a, end: b, ids: best.alias.ids, alternatives: [] })
      mark(a, b)
      // look again in what is left on the right of the match
      start = b
    }
  }
  events.push(...commands)

  // 3. leftover words, split at the spaces that were in the speech
  let buf = '', bufStart = -1
  const flush = (k: number) => {
    if (buf) {
      const t = removeFillers(buf)
      // "ให้ลุงชัย", "ของป้าแดง", "ลูกค้าชื่อ…", or a form of address: this is the customer
      const named = /^(ให้|ของ|ลูกค้า|ชื่อ)/.test(buf) || HONORIFICS.some((h) => t.startsWith(h) && t.length > h.length)
      if (t.length >= 2) events.push({ type: 'text', start: bufStart, end: k, text: t, named })
    }
    buf = ''; bufStart = -1
  }
  for (let k = 0; k <= s.length; k++) {
    if (k === s.length || used[k] || boundary.has(k)) flush(k)
    if (k < s.length && !used[k]) { if (!buf) bufStart = k; buf += s[k] }
  }
  events.sort((a, b) => a.start - b.start)

  // 3b. a small number inside a name that is not in the shop: "ช้าง 5 ดาว 5 ถุง"
  for (let k = 1; k + 2 < events.length; k++) {
    const [a, n, b, after] = [events[k - 1], events[k], events[k + 1], events[k + 2]]
    if (a.type !== 'text' || n.type !== 'number' || b.type !== 'text' || n.value >= 100 || a.named) continue
    if (!(k - 1 > 0 || customer) || !after || after.type === 'text' || after.type === 'product') continue
    events.splice(k - 1, 3, { type: 'text', start: a.start, end: b.end, text: `${a.text} ${n.value} ${b.text}`, named: false })
  }

  // 4. build the bill lines in the order they were said
  const byId = new Map(products.map((p) => [p.id, p]))
  const defaultUnit = (id: string): VoiceUnit => (!id || (byId.get(id)?.bagPrice ?? 0) > 0 || !(byId.get(id)?.kgPrice) ? 'bag' : 'kg')
  const items: Building[] = []
  const unknown: string[] = []
  let cur: Building | null = null
  let pendingQty: Extract<Ev, { type: 'qty' }> | null = null
  let pendingPrice: Extract<Ev, { type: 'price' }> | null = null
  let correcting = false
  const startItem = (it: Building) => {
    if (pendingQty) { it.qty = pendingQty.value; it.unit = pendingQty.unit ?? it.unit; it.unitName = unitNote(pendingQty.word); it.qtyGuessed = false; it._qtyFirst = true; pendingQty = null }
    if (pendingPrice) { setPrice(it, pendingPrice.value, pendingPrice.perUnit); pendingPrice = null }
    items.push(it); cur = it; curAt = items.length && events.indexOf(evNow!)
  }
  let curAt = -1
  let evNow: Ev | null = null
  const setPrice = (it: Building, value: number, perUnit: boolean) => {
    if (perUnit) it._perUnit = value
    else it._total = value
    it._hasPrice = true
  }
  const nextNonText = (from: number) => events.slice(from + 1).find((e) => e.type !== 'text')

  events.forEach((e, idx) => {
    evNow = e
    if (e.type === 'size') {
      const c = cur as Building | null
      if (c && !c._hasPrice) c.detail = c.detail ? `${e.text} ${c.detail}` : e.text
      return
    }
    if (e.type === 'product') {
      startItem({ productId: e.ids[0], unit: defaultUnit(e.ids[0]), qty: 1, alternatives: [...e.ids.slice(1), ...e.alternatives].filter((v, k, a) => a.indexOf(v) === k), qtyGuessed: true, _fromProduct: true, ...(sizes.has(e.start) ? { detail: sizes.get(e.start) } : {}) })
      return
    }
    if (e.type === 'cancel') { items.pop(); cur = items[items.length - 1] ?? null; correcting = false; return }
    if (e.type === 'correct') { correcting = true; return }
    if (e.type === 'text') {
      if (e.named && !customer) { customer = e.text; return }
      const c = cur as Building | null
      // a brand right after a product name that is not that product's brand: "ข้าวเหนียว ตาฉัด"
      if (c && c._fromProduct && c.qtyGuessed && !c._hasPrice && /^(ตรา|ตา)/.test(e.text)) {
        const p = byId.get(c.productId)
        c.name = `${p?.name ?? ''} ${e.text.replace(/^ตา(?!ร)/, 'ตรา')}`.trim()
        c.productId = ''; c.alternatives = []; c._fromProduct = false
        return
      }
      // words right after a name, before its price: "อรุ่นทอง 40K เชือกแดง 21 ถุง"
      const rightAfterName = curAt >= 0 && curAt < idx && events.slice(curAt + 1, idx).every((x) => x.type === 'size')
      if (c && rightAfterName && !c._hasPrice && !e.named && nextNonText(idx) && nextNonText(idx)?.type !== 'product') {
        c.detail = c.detail ? `${c.detail} ${e.text}` : e.text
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
          // amount first, as bills are written: "ช้อไทรสิน 5 ถุง หันดี 880"
          const k = events.indexOf(next!)
          const then = events[k + 1], after = events.slice(k + 2).find((x) => x.type !== 'text')
          if (next?.type === 'qty' && (then?.type === 'product' || then?.type === 'text') && after && after.type !== 'qty') { customer = e.text; return }
        }
        startItem({ productId: '', name: e.text, unit: 'bag', qty: 1, alternatives: [], qtyGuessed: true })
        return
      }
      unknown.push(e.text)
      return
    }
    const c = cur as Building | null
    if (e.type === 'qty') {
      if (c && (c.qtyGuessed || correcting)) { c.qty = e.value; c.unit = e.unit ?? c.unit; c.unitName = unitNote(e.word); c.qtyGuessed = false; correcting = false }
      else pendingQty = e
      return
    }
    if (e.type === 'price') {
      if (c && (!c._hasPrice || correcting)) { delete c._total; delete c._perUnit; setPrice(c, e.value, e.perUnit); correcting = false }
      else pendingPrice = e
      return
    }
    // a plain number: an amount if the line has none yet, otherwise its price
    if (c && c.qtyGuessed && e.value < 100) { c.qty = e.value; c.qtyGuessed = false }
    // amount said before the name ("15 ถุง ท่อนสาละ 760", as bills are written): the number is the price of one
    else if (c && !c._hasPrice) setPrice(c, e.value, !!c._qtyFirst)
    else unknown.push(String(e.value))
  })

  // 5. prices: a total for the line ("2 ถุง 3000 บาท") becomes a price per unit
  const out: VoiceItem[] = []
  for (const it of items) {
    const { _total, _perUnit, _fromProduct, _hasPrice, _qtyFirst, ...item } = it
    if (!item.unitName) delete item.unitName
    if (_perUnit !== undefined) item.price = _perUnit
    else if (_total !== undefined) item.price = totalOrEach(_total, item)
    // the same shop product, unit and price said twice -> add up
    const same = out.find((m) => m.productId && m.productId === item.productId && m.unit === item.unit && m.price === item.price && !m.name && !item.name && m.detail === item.detail)
    if (same) { same.qty = Math.round((same.qty + item.qty) * 1000) / 1000; same.qtyGuessed = same.qtyGuessed && item.qtyGuessed }
    else out.push(item)
  }
  return { customer, items: out, unknown, text, ...(total !== undefined ? { total } : {}) }

  /**
   * "2 ถุง 3000" is 3000 for the line, but "15 ถุง 750" (as written on a bill) is 750 a bag:
   * a line price that would make one bag far too cheap is the price of one bag.
   */
  function totalOrEach(value: number, item: VoiceItem) {
    const qty = item.qty || 1
    const each = value / qty
    const p = byId.get(item.productId)
    const ref = (p ? (item.unit === 'bag' ? p.bagPrice : p.kgPrice) : 0) || 0
    const cheap = ref > 0 ? each < 0.4 * ref && value >= 0.4 * ref && value <= 2.5 * ref : item.unit === 'bag' && each < 100 && value >= 100
    return qty > 1 && cheap ? value : Math.round(each * 100) / 100
  }
}


// ---------------------------------------------------------------- language helpers

/** words people put before a name: "ลุงชัย", "ป้าแดง", "ร้านสมใจ" */
const HONORIFICS = ['ลุง', 'ป้า', 'พี่', 'น้า', 'ยาย', 'คุณ', 'ร้าน', 'เจ๊', 'เฮีย', 'อา', 'น้อง', 'เสี่ย', 'หมอ', 'ครู', 'กำนัน', 'ผู้ใหญ่', 'แม่', 'พ่อ']

function freeSpans(used: boolean[]) {
  const spans: { start: number; end: number }[] = []
  let st = -1
  for (let k = 0; k <= used.length; k++) {
    if (k < used.length && !used[k]) { if (st < 0) st = k }
    else if (st >= 0) { spans.push({ start: st, end: k }); st = -1 }
  }
  return spans
}

function levenshtein(a: string, b: string) {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]
    prev[0] = i
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1))
      diag = tmp
    }
  }
  return prev[b.length]
}

/** best close match of any product word inside text (only for words long enough to be safe) */
function fuzzyFind(text: string, aliases: Alias[]) {
  let best: { at: number; len: number; alias: Alias; score: number } | null = null
  for (const alias of aliases) {
    const L = alias.text.length
    if (L < 5) continue
    const need = L >= 8 ? 0.75 : 0.8
    for (let len = L - 2; len <= L + 2; len++) {
      if (len < 4 || len > text.length) continue
      for (let at = 0; at + len <= text.length; at++) {
        const score = 1 - levenshtein(text.slice(at, at + len), alias.text) / Math.max(L, len)
        if (score >= need && (!best || score > best.score || (score === best.score && L > best.alias.text.length))) best = { at, len, alias, score }
      }
    }
  }
  return best
}

/** how well a heard sentence fits this shop (used to pick the best of the phone's guesses) */
export function vocabScore(text: string, products: VoiceProduct[]) {
  const s = squash(text)
  let score = 0
  for (const a of buildAliases(products)) if (s.includes(a.text)) score += a.text.length
  score += (s.match(/\d+|บาท|ถุง|กิโล|โล|กระสอบ|แพ็?[คก]/g) ?? []).length * 2
  return score
}

/** "บิลใหม่", "คนต่อไป", "ลูกค้าใหม่" split one recording into several bills */
const BILL_BREAK = /\s*(?:ขึ้น)?บิล(?:ใหม่|ต่อไป|ถัดไป)|\s*(?:ลูกค้า)?คน(?:ต่อไป|ถัดไป)|\s*ลูกค้าใหม่/g
export function parseVoiceBills(text: string, products: VoiceProduct[], knownCustomers: string[] = []): VoiceParse[] {
  return normalize(text).split(BILL_BREAK).map((part) => part.trim()).filter(Boolean)
    .map((part) => parseVoiceOrder(part, products, knownCustomers))
    .filter((r) => r.items.length > 0)
}

/** Thai words for a whole number: 5 -> "ห้า", 21 -> "ยี่สิบเอ็ด" */
function numberWords(n: number) { return bahtText(n).replace(/บาทถ้วน$/, '') }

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
