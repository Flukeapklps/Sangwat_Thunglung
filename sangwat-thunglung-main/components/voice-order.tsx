'use client'

// "สั่งด้วยเสียง": press the microphone, say the bill, press stop -> one bill is saved.
// Say the next bill the same way. "สรุปยอด" shows the day's totals per customer.
// Built for older users: big buttons, big numbers, totals read aloud, nothing that costs money
// (speech recognition and speech come from the phone / browser itself).
import { useEffect, useMemo, useRef, useState } from 'react'
import { BarChart3, Camera, ChevronLeft, ChevronRight, FileText, ImageUp, Keyboard, Mic, PenLine, Pencil, Printer, RefreshCw, RotateCw, SkipForward, Square, Trash2, Volume2 } from 'lucide-react'
import { dateKeyOf, formatDateKey, money, type Order, type OrderItem, type Product, shiftDays, todayKey, tracksStock, unitPrice } from '@/lib/pos'
import { bahtText, parseVoiceBills, type VoiceItem, type VoiceParse, vocabScore } from '@/lib/voice-order'
import { parseBillText } from '@/lib/bill-text'
import { asPhotoError, PhotoError } from '@/lib/photo-input'
import { BillEditor, type EditLine, lineKey, linesFromItems } from './bill-editor'

export type SaveOptions = { replace?: Order; onShort?: (names: string[]) => void }
type EditorState = {
  title: string; subtitle?: string; customer: string; lines: EditLine[]; saveLabel: string
  statedTotal?: number | null; image?: string; rawText?: string; rawOpen?: boolean; replace?: Order
}
type PhotoMode = 'print' | 'hand'
type PhotoState = { label: string; value: number; file?: File; rotate: number; mode: PhotoMode; failed?: string; detail?: string; code?: string }

/**
 * Joins what was heard so far with the next piece. Some phones repeat earlier words when listening restarts
 * (iPhone) or send the same phrase twice (Android): those repeats are dropped instead of doubling the order.
 */
export function joinHeard(prev: string, next: string) {
  const a = prev.trim(), b = next.trim()
  if (!a) return b
  if (!b) return a
  if (b.startsWith(a)) return b
  if (b.length >= 6 && a.endsWith(b)) return a
  for (let k = Math.min(a.length, b.length) - 1; k >= 8; k--) if (a.endsWith(b.slice(0, k))) return a + b.slice(k)
  return `${a} ${b}`
}

type Recognition = {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number
  start: () => void; stop: () => void; abort: () => void
  onresult: ((e: any) => void) | null; onerror: ((e: any) => void) | null; onend: (() => void) | null
}
const getRecognition = (): (new () => Recognition) | null => {
  if (typeof window === 'undefined') return null
  return (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition || null
}

function say(text: string) {
  try {
    if (!('speechSynthesis' in window)) return
    window.speechSynthesis.cancel()
    const u = new SpeechSynthesisUtterance(text)
    u.lang = 'th-TH'
    const th = window.speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().replace('_', '-').startsWith('th'))
    if (th) u.voice = th
    window.speechSynthesis.speak(u)
  } catch {}
}

const unitWord = (u: 'bag' | 'kg', name?: string) => name || (u === 'bag' ? 'ถุง' : 'กก.')

export function VoiceOrder({ products, customers, orders, onSave, onDelete, onOpenBill }: {
  products: Product[]; customers: string[]; orders: Order[]
  onSave: (customer: string, items: OrderItem[], opts?: SaveOptions) => Order | null
  onDelete: (o: Order) => void
  onOpenBill: (o: Order) => void
}) {
  const [view, setView] = useState<'speak' | 'summary'>('speak')
  const [listening, setListening] = useState(false)
  const [live, setLive] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [lastId, setLastId] = useState<string | null>(null)
  const [typing, setTyping] = useState(false)
  const [typed, setTyped] = useState('')
  const [supported, setSupported] = useState(true)
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [photo, setPhoto] = useState<PhotoState | null>(null)
  // printed bill (Tesseract) or handwriting (handwriting model); remembered on this phone
  const [photoMode, setPhotoMode] = useState<PhotoMode>('print')
  useEffect(() => { try { if (localStorage.getItem('sw-photo-mode') === 'hand') setPhotoMode('hand') } catch {} }, [])
  const chooseMode = (m: PhotoMode) => { setPhotoMode(m); try { localStorage.setItem('sw-photo-mode', m) } catch {} }
  // several photos picked at once are read one after another (each one is checked before the next)
  const [queue, setQueue] = useState<File[]>([])
  const busyRef = useRef(false)
  const cameraRef = useRef<HTMLInputElement>(null)
  const galleryRef = useRef<HTMLInputElement>(null)
  const wakeRef = useRef<any>(null)

  // Listening is a chain of short recognition sessions: each one ends after a phrase or a pause,
  // and a new one starts at once until stop is pressed. Every session carries a number, so events
  // from an old session (still closing down) can never touch a newer recording.
  const recRef = useRef<Recognition | null>(null)
  const wantRef = useRef(false)
  const genRef = useRef(0)
  const committedRef = useRef('')
  const sessionRef = useRef('')
  const interimRef = useRef('')
  const runRef = useRef({ id: 0, finished: true })
  const lastErrorRef = useRef('')
  const failRef = useRef(0)
  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => { setSupported(!!getRecognition()) }, [])
  useEffect(() => () => { wantRef.current = false; genRef.current++; try { recRef.current?.abort() } catch {}; releaseWake() }, [])
  // switching to another app / locking the phone ends the recording cleanly (the bill is still made)
  useEffect(() => {
    const onHide = () => { if (document.hidden && wantRef.current) stop() }
    document.addEventListener('visibilitychange', onHide)
    return () => document.removeEventListener('visibilitychange', onHide)
  })
  // keep the screen on while listening, so the phone does not lock in the middle of a bill
  const holdWake = async () => { try { wakeRef.current = await (navigator as any).wakeLock?.request('screen') } catch {} }
  const releaseWake = () => { try { wakeRef.current?.release() } catch {}; wakeRef.current = null }

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])
  const today = todayKey()
  const todays = orders.filter((o) => dateKeyOf(o.createdAt) === today)
  const todayTotal = todays.reduce((s, o) => s + o.total, 0)

  const shortNotes = useRef<string[]>([])
  const onShort = (names: string[]) => { shortNotes.current.push(...names) }

  /** one bill: speech parse -> bill lines -> saved. A bill with a line that has no price opens the check screen instead */
  const saveParsed = (r: VoiceParse): { order?: Order; check?: EditorState; error?: string } => {
    const lines: OrderItem[] = []
    const edit: EditLine[] = []
    let noPrice = false
    r.items.forEach((it: VoiceItem, k) => {
      const p = it.productId ? byId.get(it.productId) : undefined
      const base = it.name ?? (p ? (p.brand?.trim() ? `${p.name} ${p.brand}` : p.name) : 'สินค้า')
      const name = it.detail ? `${base} ${it.detail}` : base
      const price = it.price ?? (p ? unitPrice(p, it.unit) : 0)
      if (!price) noPrice = true
      const unitName = it.unit === 'bag' ? it.unitName : undefined
      lines.push({ id: p ? p.id : `custom:${Date.now()}-${k}`, name, unit: it.unit, qty: it.qty, price, ...(unitName ? { unitName } : {}) })
      edit.push({ key: lineKey(), productId: p ? p.id : '', name, unit: it.unit, qty: it.qty, price, unsure: !price, ...(unitName ? { unitName } : {}) })
    })
    if (noPrice) return { check: { title: 'ใส่ราคาให้ครบก่อนบันทึก', subtitle: 'ระบบไม่ได้ยินราคาของบางรายการ', customer: r.customer, lines: edit, statedTotal: r.total, saveLabel: 'บันทึกบิล' } }
    // the total read out from the paper bill does not match the lines: check before saving
    const sum = lines.reduce((x, l) => x + l.qty * l.price, 0)
    if (r.total && Math.abs(r.total - sum) >= 1) {
      return { check: { title: 'ยอดรวมไม่ตรงกับที่พูด', subtitle: `พูดยอดรวม ฿${r.total.toLocaleString('th-TH')} แต่รายการรวมได้ ฿${sum.toLocaleString('th-TH')}`, customer: r.customer, lines: edit, statedTotal: r.total, saveLabel: 'บันทึกบิล' } }
    }
    const order = onSave(r.customer || 'ลูกค้าทั่วไป', lines, { onShort })
    return order ? { order } : { error: 'บันทึกบิลไม่ได้' }
  }

  /** speech text -> one or more bills ("บิลใหม่" / "คนต่อไป" start the next bill) */
  const createBills = (text: string) => {
    const clean = text.trim()
    if (!clean) { setError('ไม่ได้ยินเสียงพูด ลองกดปุ่มไมค์แล้วพูดใกล้ๆ มือถืออีกครั้ง'); return }
    const parsed = parseVoiceBills(clean, products, customers)
    if (!parsed.length) {
      setError('ไม่พบสินค้าในสิ่งที่พูด ลองพูดชื่อสินค้า จำนวน และราคาอีกครั้ง')
      say('ขอโทษค่ะ ไม่พบสินค้า ลองพูดอีกครั้งนะคะ')
      return
    }
    const saved: Order[] = []
    const problems: string[] = []
    let check: EditorState | null = null
    shortNotes.current = []
    for (const r of parsed) {
      const res = saveParsed(r)
      if (res.order) saved.push(res.order)
      else if (res.check && !check) check = res.check
      else if (res.check) problems.push(`${r.customer || 'บิล'}: ${res.check.title} ลองพูดบิลนี้ใหม่`)
      else if (res.error) problems.push(`${r.customer || 'บิล'}: ${res.error}`)
    }
    setError(problems.join('\n'))
    const unknown = parsed.flatMap((r) => r.unknown)
    const notes = [
      ...(unknown.length ? [`ไม่เข้าใจคำว่า: ${unknown.join(', ')}`] : []),
      ...(shortNotes.current.length ? [`สต็อกในระบบไม่พอ: ${[...new Set(shortNotes.current)].join(', ')} (บันทึกขายแล้ว สต็อกเป็น 0 ไปเติมสต็อกได้ที่หน้าสินค้า)`] : []),
    ]
    setNotice(saved.length || check ? notes.join('\n') : '')
    if (check) setEditor(check)
    if (!saved.length) { say(check ? (check.title.startsWith('ยอดรวม') ? 'ยอดรวมไม่ตรงกับที่พูด กรุณาตรวจรายการ แล้วกดบันทึกค่ะ' : 'กรุณาใส่ราคาให้ครบ แล้วกดบันทึกค่ะ') : 'ไม่ได้ยินราคา หรือบันทึกไม่ได้ ลองพูดใหม่นะคะ'); return }
    setLastId(saved[saved.length - 1].id)
    const sum = saved.reduce((x, o) => x + o.total, 0)
    say(saved.length === 1
      ? `บันทึกบิล ${saved[0].customer} ${saved[0].items.length} รายการ รวม ${bahtText(sum)}`
      : `บันทึก ${saved.length} บิล รวม ${bahtText(sum)}`)
  }

  /** the phone offers several guesses for each phrase: keep the one that fits this shop best */
  const bestGuess = (result: any) => {
    let best = result[0]?.transcript ?? ''
    let bestScore = -1
    for (let k = 0; k < result.length; k++) {
      const t = result[k]?.transcript ?? ''
      const sc = vocabScore(t, products) + (k === 0 ? 1 : 0)
      if (sc > bestScore) { best = t; bestScore = sc }
    }
    return best
  }

  const begin = () => {
    const R = getRecognition()
    if (!R || !wantRef.current) return
    const gen = ++genRef.current
    const rec = new R()
    rec.lang = 'th-TH'
    rec.continuous = false
    rec.interimResults = true
    rec.maxAlternatives = 5
    sessionRef.current = ''
    interimRef.current = ''
    let heardSomething = false
    rec.onresult = (e: any) => {
      if (gen !== genRef.current) return
      heardSomething = true
      let fin = '', interim = ''
      for (let i = 0; i < e.results.length; i++) {
        if (e.results[i].isFinal) fin = joinHeard(fin, bestGuess(e.results[i]))
        else interim = joinHeard(interim, e.results[i][0]?.transcript ?? '')
      }
      sessionRef.current = fin
      interimRef.current = interim
      setLive(joinHeard(joinHeard(committedRef.current, fin), interim))
    }
    rec.onerror = (e: any) => {
      if (gen !== genRef.current) return
      const code = String(e?.error ?? '')
      lastErrorRef.current = code
      if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture') {
        wantRef.current = false
        setError(code === 'audio-capture'
          ? 'ใช้ไมโครโฟนไม่ได้ (แอปอื่นอาจใช้อยู่) ปิดแอปอื่นแล้วลองใหม่ หรือใช้ "พิมพ์ด้วยไมค์คีย์บอร์ด"'
          : 'ยังไม่ได้อนุญาตให้ใช้ไมโครโฟน: กดอนุญาตไมค์ในเบราว์เซอร์ แล้วลองใหม่ หรือใช้ "พิมพ์ด้วยไมค์คีย์บอร์ด"')
      }
      // "no-speech", "aborted", "network": the session ends and a new one starts below
    }
    rec.onend = () => {
      if (gen !== genRef.current) return
      // words still "in progress" when the session closed are kept too
      committedRef.current = joinHeard(committedRef.current, joinHeard(sessionRef.current, interimRef.current))
      sessionRef.current = ''
      interimRef.current = ''
      recRef.current = null
      failRef.current = heardSomething ? 0 : failRef.current + 1
      if (wantRef.current && failRef.current < 25) {
        setTimeout(() => { if (wantRef.current && gen === genRef.current) begin() }, failRef.current > 3 ? 600 : 150)
        return
      }
      if (wantRef.current) {
        wantRef.current = false
        setError(`ไมค์หยุดฟังเอง (${lastErrorRef.current || 'ไม่มีเสียง'}) กดปุ่มไมค์ใหม่ หรือใช้ "พิมพ์ด้วยไมค์คีย์บอร์ด"`)
      }
      finish()
    }
    recRef.current = rec
    try { rec.start() } catch {
      // the previous session has not let go of the microphone yet: try again shortly
      recRef.current = null
      setTimeout(() => { if (wantRef.current && gen === genRef.current) begin() }, 400)
    }
  }

  /** ends the current recording once and turns what was heard into bills */
  const finish = () => {
    if (runRef.current.finished) return
    runRef.current.finished = true
    if (stopTimerRef.current) { clearTimeout(stopTimerRef.current); stopTimerRef.current = null }
    genRef.current++
    try { recRef.current?.abort() } catch {}
    recRef.current = null
    setListening(false)
    releaseWake()
    const text = joinHeard(committedRef.current, joinHeard(sessionRef.current, interimRef.current))
    committedRef.current = ''; sessionRef.current = ''; interimRef.current = ''
    if (text) { setLive(text); createBills(text) }
    else if (!lastErrorRef.current.startsWith('not-allowed')) setError('ไม่ได้ยินเสียงพูด ลองกดปุ่มไมค์แล้วพูดใกล้ๆ มือถืออีกครั้ง')
  }

  const start = () => {
    if (!getRecognition()) { setTyping(true); setError('เบราว์เซอร์นี้ฟังเสียงเองไม่ได้ ใช้ช่องด้านล่าง แล้วกดไมค์บนคีย์บอร์ดแทน'); return }
    if (wantRef.current) return
    // close anything left from the previous recording and stop the spoken total, then listen
    genRef.current++
    try { recRef.current?.abort() } catch {}
    recRef.current = null
    try { window.speechSynthesis?.cancel() } catch {}
    committedRef.current = ''; sessionRef.current = ''; interimRef.current = ''
    lastErrorRef.current = ''
    failRef.current = 0
    runRef.current = { id: runRef.current.id + 1, finished: false }
    setLive(''); setError(''); setNotice('')
    wantRef.current = true
    setListening(true)
    holdWake()
    setTimeout(() => begin(), 250)
  }

  const stop = () => {
    wantRef.current = false
    const rec = recRef.current
    if (!rec) { finish(); return }
    try { rec.stop() } catch { finish(); return }
    // the last words arrive when the session closes; never wait longer than this
    stopTimerRef.current = setTimeout(finish, 1500)
  }

  const removeBill = (o: Order) => {
    if (!confirm(`ลบบิลของ ${o.customer} ยอด ฿${money(o.total)} ใช่ไหม?${tracksStock(o) ? ' (สินค้าจะคืนเข้าสต็อก)' : ''}`)) return
    onDelete(o)
    if (lastId === o.id) setLastId(null)
  }

  // ---------------------------------------------------------------- bill photo

  const failPhoto = (file: File, rotate: number, mode: PhotoMode, err: PhotoError) => {
    console.error(`[photo] ${mode} reading failed (${err.code}):`, err.detail || err.message, file && { name: file.name, type: file.type, size: file.size })
    setPhoto({ label: '', value: 0, file, rotate, mode, failed: err.message, detail: `${err.code}${err.detail ? ': ' + err.detail : ''} · ${file?.name ?? ''} (${file?.type || '?'}, ${Math.round((file?.size ?? 0) / 1024)} KB)`, code: err.code })
  }

  const readPhoto = async (file: File, rotate = 0, mode: PhotoMode = photoMode) => {
    // one photo at a time: a second tap while reading does nothing
    if (busyRef.current) return
    busyRef.current = true
    setError(''); setNotice('')
    setPhoto({ label: 'กำลังเตรียมรูป', value: 0, file, rotate, mode })
    const progress = (label: string) => (l: string, value: number) => setPhoto((p) => p && { ...p, label: label + l, value })
    try {
      if (mode === 'hand') {
        const { readHandwriting, handwritingStatus } = await import('@/lib/handwriting/handwriting-ocr')
        const st = await handwritingStatus()
        if (!st.downloaded && !confirm(`ครั้งแรกต้องโหลดตัวอ่านลายมือประมาณ ${st.mb} MB (ครั้งต่อไปไม่ต้องโหลดอีก) แนะนำให้ใช้ Wi-Fi\nโหลดเลยไหม?`)) {
          setPhoto(null)
          return
        }
        const res = await readHandwriting(file, progress(''), rotate)
        console.info(`[photo] handwriting: ${res.pieces} pieces, ${res.ms} ms, ${res.ep}`)
        const bill = parseBillText(res.text, products, customers)
        setPhoto(null)
        const unsure = bill.lines.filter((l) => l.unsure).length
        setEditor({
          title: 'ตรวจบิลจากรูปลายมือ',
          subtitle: bill.lines.length
            ? `อ่านลายมือได้ ${bill.lines.length} รายการ${unsure ? ` · มี ${unsure} รายการที่ควรตรวจ` : ''} · ตัวเลขจากลายมืออาจผิด ตรวจกับรูปก่อนบันทึก`
            : 'อ่านลายมือได้ แต่จับคู่กับสินค้าไม่ได้ ดูข้อความที่อ่านได้ด้านล่างแล้วเพิ่มรายการเอง',
          customer: bill.customer,
          lines: bill.lines.map((l) => ({ key: lineKey(), ...l, unsure: true })),
          statedTotal: bill.statedTotal,
          image: res.preview,
          rawText: res.text || '(อ่านไม่ออก)',
          rawOpen: true,
          saveLabel: 'บันทึกบิล',
        })
        say(bill.lines.length ? `อ่านลายมือได้ ${bill.lines.length} รายการ กรุณาตรวจแล้วกดบันทึกค่ะ` : 'อ่านลายมือได้บางส่วน กรุณาตรวจแล้วเพิ่มรายการค่ะ')
        return
      }
      const { readBillPhoto } = await import('@/lib/ocr-engine')
      // a bill photographed sideways reads as nonsense with low confidence: turn the picture and read again by itself,
      // then keep the reading the engine is surest about
      const turns = rotate ? [rotate] : [0, 90, 270]
      let best: { res: { text: string; confidence: number; preview: string }; bill: ReturnType<typeof parseBillText>; turn: number } | null = null
      for (const turn of turns) {
        const label = turn === turns[0] ? '' : 'หมุนรูปแล้วลองอ่านอีกครั้ง · '
        const res = await readBillPhoto(file, progress(label), turn)
        const bill = parseBillText(res.text, products, customers)
        const score = (bill.lines.length ? 100 : 0) + res.confidence
        if (!best || score > (best.bill.lines.length ? 100 : 0) + best.res.confidence) best = { res, bill, turn }
        if (bill.lines.length && res.confidence >= 55) break
      }
      const { res, bill } = best!
      // tried upright and both sides already: the button then tries upside down
      rotate = !bill.lines.length && turns.length > 1 ? 90 : best!.turn
      if (!bill.lines.length) {
        failPhoto(file, rotate, mode, new PhotoError(res.text.trim() ? 'no-items' : 'nothing', `confidence ${Math.round(res.confidence)}`))
        return
      }
      setPhoto(null)
      const unsure = bill.lines.filter((l) => l.unsure).length
      setEditor({
        title: 'ตรวจบิลจากรูป',
        subtitle: unsure ? `อ่านได้ ${bill.lines.length} รายการ · มี ${unsure} รายการที่ควรตรวจ (กรอบสีเหลือง)` : `อ่านได้ ${bill.lines.length} รายการ · ตรวจให้ถูกต้องแล้วกดบันทึก`,
        customer: bill.customer,
        lines: bill.lines.map((l) => ({ key: lineKey(), ...l })),
        statedTotal: bill.statedTotal,
        image: res.preview,
        rawText: res.text.trim(),
        saveLabel: 'บันทึกบิล',
      })
      say(`อ่านได้ ${bill.lines.length} รายการ กรุณาตรวจแล้วกดบันทึกค่ะ`)
    } catch (e) {
      failPhoto(file, rotate, mode, asPhotoError(e))
    } finally {
      busyRef.current = false
    }
  }
  const pickPhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])]
    e.target.value = ''
    if (!files.length || busyRef.current) return
    setQueue(files.slice(1))
    readPhoto(files[0])
  }
  // the next picked photo starts when the previous bill was saved or put aside
  const nextPhoto = () => {
    if (!queue.length) { setPhoto(null); return }
    const [f, ...rest] = queue
    setQueue(rest)
    setPhoto(null)
    readPhoto(f)
  }
  useEffect(() => {
    if (!editor && !photo && queue.length && !busyRef.current) nextPhoto()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, photo, queue.length])
  const openPhoto = (ref: React.RefObject<HTMLInputElement | null>) => {
    if (listening) stop()
    if (photoMode === 'print') import('@/lib/ocr-engine').then((m) => m.warmUpOcr()).catch(() => {})
    else import('@/lib/handwriting/handwriting-ocr').then(async (m) => { if ((await m.handwritingStatus()).downloaded) m.warmUpHandwriting() }).catch(() => {})
    ref.current?.click()
  }

  const saveFromEditor = (customer: string, items: OrderItem[]) => {
    if (!editor) return false
    shortNotes.current = []
    const order = onSave(customer, items, { replace: editor.replace, onShort })
    if (!order) return false
    setEditor(null)
    setLastId(order.id)
    setError('')
    setNotice(shortNotes.current.length ? `สต็อกในระบบไม่พอ: ${[...new Set(shortNotes.current)].join(', ')} (บันทึกขายแล้ว สต็อกเป็น 0)` : '')
    say(`${editor.replace ? 'แก้ไขบิล' : 'บันทึกบิล'} ${order.customer} รวม ${bahtText(order.total)}`)
    return true
  }
  const editBill = (o: Order) => setEditor({
    title: 'แก้ไขบิล', subtitle: `${o.customer} · ${new Date(o.createdAt).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' })}`,
    customer: o.customer, lines: linesFromItems(o.items, products), saveLabel: 'บันทึกการแก้ไข', replace: o,
  })

  const editorView = editor && (
    <BillEditor
      title={editor.title} subtitle={editor.subtitle} products={products} customers={customers}
      initialCustomer={editor.customer} initialLines={editor.lines} statedTotal={editor.statedTotal}
      image={editor.image} rawText={editor.rawText} saveLabel={editor.saveLabel}
      onSave={saveFromEditor} onCancel={() => setEditor(null)} rawOpen={editor.rawOpen}
      onDelete={editor.replace ? () => { const o = editor.replace!; if (confirm(`ลบบิลของ ${o.customer} ยอด ฿${money(o.total)} ใช่ไหม?${tracksStock(o) ? ' (สินค้าจะคืนเข้าสต็อก)' : ''}`)) { onDelete(o); setEditor(null) } } : undefined}
    />
  )

  if (view === 'summary') return <><Summary orders={orders} onBack={() => setView('speak')} onOpenBill={onOpenBill} onEdit={editBill} />{editorView}</>

  return (
    <div className="vo">
      <div className="vo-today">
        <div><span>วันนี้ขายได้</span><strong>฿{money(todayTotal)}</strong><small>{todays.length} บิล</small></div>
        <button className="vo-summary-btn" onClick={() => setView('summary')}><BarChart3 size={22} /> สรุปยอด</button>
      </div>

      <div className={`vo-mic-card ${listening ? 'on' : ''}`}>
        <button className={`vo-mic ${listening ? 'on' : ''}`} onClick={() => (listening ? stop() : start())} aria-label={listening ? 'หยุด และสร้างบิล' : 'กดแล้วพูด'}>
          {listening ? <Square size={50} fill="currentColor" /> : <Mic size={58} />}
        </button>
        <b className="vo-mic-label">{listening ? 'กำลังฟัง… พูดจบแล้วกดหยุด' : 'กดแล้วพูด 1 บิล'}</b>
        {!listening && !live && <small className="vo-example">พูดชื่อลูกค้า สินค้า จำนวน และราคา เช่น<br />“ลุงชัย ข้าวเหนียว ตราเสือดำ 1 ถุง 1,500 บาท”<br />กดหยุดแล้วระบบจะสร้างบิลให้ทันที · พูด “บิลใหม่” เพื่อขึ้นบิลถัดไป<br />พูดผิด: “ยกเลิก” หรือ “ไม่ใช่ 3 ถุง”<br />พูดชื่อสินค้าอะไรก็ได้ ไม่ต้องมีในหน้าสินค้า (บิลจากเสียงไม่ตัดสต็อก)<br />อ่านบิลกระดาษ: อ่านทีละบรรทัดตามบิลได้เลย เช่น “15 ถุง กระต่ายทอง 40K 750” แล้วปิดท้ายด้วย “รวมเงิน 79,000” ระบบจะเช็กยอดให้</small>}
        {live && <p className="vo-heard">“{live}”</p>}
        {error && <p className="vo-error">{error}</p>}
        {notice && <p className="vo-warn">{notice}</p>}
        <button className="vo-type-toggle" onClick={() => setTyping((t) => !t)}><Keyboard size={16} /> {typing ? 'ซ่อนช่องพิมพ์' : 'พิมพ์ด้วยไมค์คีย์บอร์ด'}</button>
        {typing && (
          <form className="vo-type" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) { setLive(typed); createBills(typed); setTyped('') } }}>
            <p>แตะช่องด้านล่าง แล้วกดรูป🎤บนคีย์บอร์ดมือถือเพื่อพูด (มักฟังได้แม่นกว่า) จากนั้นกด “สร้างบิล”</p>
            <textarea value={typed} onChange={(e) => setTyped(e.target.value)} rows={3} placeholder="เช่น ป้าแดง ข้าวเหนียว 2 ถุง ถุงละ 1,200 บาท" />
            <button className="vo-save" type="submit" disabled={!typed.trim()}>สร้างบิล</button>
          </form>
        )}
        {!supported && !typing && <p className="vo-error">เบราว์เซอร์นี้ฟังเสียงเองไม่ได้ (เช่น เปิดผ่านแอป LINE) ให้เปิดใน Chrome หรือ Safari หรือกด “พิมพ์ด้วยไมค์คีย์บอร์ด”</p>}
      </div>

      <div className="vo-photo-card">
        <div className="vo-photo-mode" role="radiogroup" aria-label="ชนิดบิล">
          <button role="radio" aria-checked={photoMode === 'print'} className={photoMode === 'print' ? 'on' : ''} onClick={() => chooseMode('print')} disabled={!!photo && !photo.failed}><Printer size={18} /> บิลพิมพ์</button>
          <button role="radio" aria-checked={photoMode === 'hand'} className={photoMode === 'hand' ? 'on' : ''} onClick={() => chooseMode('hand')} disabled={!!photo && !photo.failed}><PenLine size={18} /> บิลเขียนมือ</button>
        </div>
        <div className="vo-photo-btns">
          <button className="vo-photo" onClick={() => openPhoto(cameraRef)} disabled={!!photo && !photo.failed}><Camera size={30} /> ถ่ายรูปบิล</button>
          <button className="vo-photo alt" onClick={() => openPhoto(galleryRef)} disabled={!!photo && !photo.failed}><ImageUp size={26} /> เลือกรูปจากเครื่อง</button>
        </div>
        <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={pickPhoto} />
        <input ref={galleryRef} type="file" accept="image/*,.heic,.heif" multiple hidden onChange={pickPhoto} />
        {photo && !photo.failed && (
          <div className="vo-progress" role="status">
            <span>{photo.label}… {Math.round(photo.value * 100)}%</span>
            <div><i style={{ width: `${Math.max(4, photo.value * 100)}%` }} /></div>
          </div>
        )}
        {queue.length > 0 && <small className="vo-queue">รออ่านอีก {queue.length} รูป</small>}
        {photo?.failed && (
          <div className="vo-photo-fail">
            <p className="vo-error">{photo.failed}</p>
            <div>
              <button onClick={() => readPhoto(photo.file!, photo.rotate, photo.mode)}><RefreshCw size={18} /> ลองใหม่</button>
              {!['empty', 'too-big', 'unsupported', 'pdf', 'heic', 'corrupt', 'missing', 'browser'].includes(photo.code ?? '') && (
                <button onClick={() => readPhoto(photo.file!, (photo.rotate + 90) % 360, photo.mode)}><RotateCw size={18} /> หมุนรูปแล้วอ่านใหม่</button>
              )}
              {!['empty', 'too-big', 'unsupported', 'pdf', 'heic', 'corrupt'].includes(photo.code ?? '') && (
                photo.mode === 'print'
                  ? <button onClick={() => { chooseMode('hand'); readPhoto(photo.file!, 0, 'hand') }}><PenLine size={18} /> อ่านแบบลายมือ</button>
                  : <button onClick={() => { chooseMode('print'); readPhoto(photo.file!, 0, 'print') }}><Printer size={18} /> อ่านแบบบิลพิมพ์</button>
              )}
              <button onClick={() => { setPhoto(null); setQueue([]); start() }}><Mic size={18} /> พูดรายการแทน</button>
              <button onClick={() => { setPhoto(null); setEditor({ title: 'กรอกบิลเอง', customer: '', lines: [], saveLabel: 'บันทึกบิล' }) }}><Pencil size={18} /> กรอกบิลเอง</button>
              {queue.length > 0 && <button onClick={nextPhoto}><SkipForward size={18} /> ข้ามไปรูปถัดไป</button>}
            </div>
            {photo.detail && <details className="vo-detail"><summary>รายละเอียดทางเทคนิค</summary><code>{photo.detail}</code></details>}
          </div>
        )}
        {!photo && <small>{photoMode === 'hand'
          ? 'ลายมือ: เขียนบรรทัดละรายการ ถ่ายตรง ๆ ในที่สว่าง อ่านในเครื่องนี้ทั้งหมด (ครั้งแรกโหลดตัวอ่าน ~78 MB) · ตัวเลขลายมือต้องตรวจทุกครั้ง'
          : 'ถ่ายให้เห็นบิลเต็มใบ ตรง ๆ ในที่สว่าง · เลือกได้หลายรูปพร้อมกัน · ระบบจะให้ตรวจทุกครั้งก่อนบันทึก'}</small>}
        <small className="vo-build">เวอร์ชัน {(process.env.NEXT_PUBLIC_BUILD_ID ?? 'dev').split('-').pop()}</small>
      </div>

      {todays.length > 0 && (
        <div className="vo-bills">
          <h3>บิลวันนี้</h3>
          {todays.map((o) => (
            <div className={`vo-billcard ${o.id === lastId ? 'new' : ''}`} key={o.id}>
              <div className="vo-billcard-top">
                <span><b>{o.customer}</b><small>{new Date(o.createdAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })} น.{o.id === lastId ? ' · บิลล่าสุด' : ''}</small></span>
                <strong>฿{money(o.total)}</strong>
              </div>
              <ul>
                {o.items.map((i, k) => <li key={k}><span>{i.name}</span><span>{money(i.qty)} {unitWord(i.unit, i.unitName)} × ฿{money(i.price)}</span><b>฿{money(i.qty * i.price)}</b></li>)}
              </ul>
              <div className="vo-billcard-actions">
                <button onClick={() => say(`บิล ${o.customer} รวม ${bahtText(o.total)}`)} aria-label="อ่านยอด"><Volume2 size={18} /> อ่านยอด</button>
                <button onClick={() => editBill(o)}><Pencil size={18} /> แก้ไข</button>
                <button onClick={() => onOpenBill(o)}><FileText size={18} /> บิล PDF</button>
                <button className="danger" onClick={() => removeBill(o)}><Trash2 size={18} /> ลบบิล</button>
              </div>
            </div>
          ))}
        </div>
      )}
      {editorView}
    </div>
  )
}

// ---------------------------------------------------------------- daily summary dashboard

function Summary({ orders, onBack, onOpenBill, onEdit }: { orders: Order[]; onBack: () => void; onOpenBill: (o: Order) => void; onEdit: (o: Order) => void }) {
  const [day, setDay] = useState(todayKey())
  const list = orders.filter((o) => dateKeyOf(o.createdAt) === day)
  const total = list.reduce((s, o) => s + o.total, 0)
  const byCustomer = [...list.reduce((m, o) => {
    const c = m.get(o.customer) ?? { name: o.customer, bills: 0, total: 0 }
    c.bills++; c.total += o.total; m.set(o.customer, c); return m
  }, new Map<string, { name: string; bills: number; total: number }>()).values()].sort((a, b) => b.total - a.total)
  const byProduct = [...list.flatMap((o) => o.items).reduce((m, i) => {
    const key = `${i.name}|${i.unit}|${i.unitName ?? ''}`
    const p = m.get(key) ?? { name: i.name, unit: i.unit, unitName: i.unitName, qty: 0, total: 0 }
    p.qty += i.qty; p.total += i.qty * i.price; m.set(key, p); return m
  }, new Map<string, { name: string; unit: 'bag' | 'kg'; unitName?: string; qty: number; total: number }>()).values()].sort((a, b) => b.total - a.total)
  const max = Math.max(1, ...byCustomer.map((c) => c.total))
  const isToday = day === todayKey()

  const readOut = () => {
    if (!list.length) { say('วันนี้ยังไม่มีบิลค่ะ'); return }
    const top = byCustomer.slice(0, 3).map((c) => `${c.name} ${bahtText(c.total)}`).join(' ')
    say(`${isToday ? 'วันนี้' : formatDateKey(day, { day: 'numeric', month: 'long' })} ขายได้ทั้งหมด ${bahtText(total)} จาก ${list.length} บิล ลูกค้า ${byCustomer.length} คน ${top}`)
  }

  return (
    <div className="vo">
      <button className="vo-back" onClick={onBack}><ChevronLeft size={22} /> กลับไปสั่งด้วยเสียง</button>
      <div className="vo-day">
        <button onClick={() => setDay(shiftDays(day, -1))} aria-label="วันก่อนหน้า"><ChevronLeft size={26} /></button>
        <b>{isToday ? 'วันนี้' : ''} {formatDateKey(day, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</b>
        <button onClick={() => setDay(shiftDays(day, 1))} disabled={isToday} aria-label="วันถัดไป"><ChevronRight size={26} /></button>
      </div>
      <div className="vo-sum-total">
        <span>ยอดขายรวม</span>
        <strong>฿{money(total)}</strong>
        <small>{list.length} บิล · ลูกค้า {byCustomer.length} คน</small>
        <button onClick={readOut}><Volume2 size={22} /> อ่านสรุปให้ฟัง</button>
      </div>

      <div className="vo-panel">
        <h3>แยกตามลูกค้า</h3>
        {byCustomer.map((c) => (
          <div className="vo-cust" key={c.name}>
            <div className="vo-cust-top"><b>{c.name}</b><strong>฿{money(c.total)}</strong></div>
            <div className="vo-bar"><i style={{ width: `${(c.total / max) * 100}%` }} /></div>
            <small>{c.bills} บิล</small>
          </div>
        ))}
        {!list.length && <p className="vo-empty">{isToday ? "ยังไม่มีบิลในวันนี้" : "ไม่มีบิลในวันที่เลือก"}</p>}
      </div>

      {byProduct.length > 0 && (
        <div className="vo-panel">
          <h3>สินค้าที่ขายได้</h3>
          {byProduct.map((p) => (
            <div className="vo-prod" key={`${p.name}${p.unit}`}><span>{p.name}</span><span>{money(p.qty)} {unitWord(p.unit, p.unitName)}</span><b>฿{money(p.total)}</b></div>
          ))}
        </div>
      )}

      {list.length > 0 && (
        <div className="vo-panel">
          <h3>บิลทั้งหมด</h3>
          {list.map((o) => (
            <div className="vo-billrow-wrap" key={o.id}>
              <button className="vo-billrow" onClick={() => onOpenBill(o)}>
                <span><b>{o.customer}</b><small>{new Date(o.createdAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })} น. · {o.items.length} รายการ</small></span>
                <strong>฿{money(o.total)}</strong>
              </button>
              <button className="vo-billrow-edit" onClick={() => onEdit(o)} aria-label={`แก้ไขบิล ${o.customer}`}><Pencil size={20} /></button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
