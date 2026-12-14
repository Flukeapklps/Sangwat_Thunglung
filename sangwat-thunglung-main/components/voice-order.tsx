'use client'

// "สั่งด้วยเสียง": press the microphone, say the bill, press stop -> one bill is saved.
// Say the next bill the same way. "สรุปยอด" shows the day's totals per customer.
// Built for older users: big buttons, big numbers, totals read aloud, nothing that costs money
// (speech recognition and speech come from the phone / browser itself).
import { useEffect, useMemo, useRef, useState } from 'react'
import { BarChart3, ChevronLeft, ChevronRight, FileText, Keyboard, Mic, Square, Trash2, Volume2 } from 'lucide-react'
import { dateKeyOf, formatDateKey, money, type Order, type OrderItem, type Product, shiftDays, todayKey, unitPrice } from '@/lib/pos'
import { bahtText, parseVoiceOrder, type VoiceItem } from '@/lib/voice-order'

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

const unitWord = (u: 'bag' | 'kg') => (u === 'bag' ? 'ถุง' : 'กก.')

export function VoiceOrder({ products, customers, orders, onSave, onDelete, onOpenBill }: {
  products: Product[]; customers: string[]; orders: Order[]
  onSave: (customer: string, items: OrderItem[]) => Order | null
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

  // listening keeps going through pauses until stop is pressed; the browser ends a session now
  // and then, so it is restarted and the text collected so far is kept
  const recRef = useRef<Recognition | null>(null)
  const wantRef = useRef(false)
  const committedRef = useRef('')
  const sessionRef = useRef('')
  const interimRef = useRef('')

  useEffect(() => { setSupported(!!getRecognition()) }, [])
  useEffect(() => () => { wantRef.current = false; try { recRef.current?.abort() } catch {} }, [])

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])
  const today = todayKey()
  const todays = orders.filter((o) => dateKeyOf(o.createdAt) === today)
  const todayTotal = todays.reduce((s, o) => s + o.total, 0)

  /** speech text -> bill lines -> saved bill */
  const createBill = (text: string) => {
    const clean = text.trim()
    if (!clean) { setError('ไม่ได้ยินเสียงพูด ลองกดปุ่มไมค์แล้วพูดใกล้ๆ มือถืออีกครั้ง'); return }
    const r = parseVoiceOrder(clean, products, customers)
    if (!r.items.length) {
      setError('ไม่พบสินค้าในสิ่งที่พูด ลองพูดชื่อสินค้า จำนวน และราคาอีกครั้ง')
      say('ขอโทษค่ะ ไม่พบสินค้า ลองพูดอีกครั้งนะคะ')
      return
    }
    const lines: OrderItem[] = []
    const noPrice: string[] = []
    r.items.forEach((it: VoiceItem, k) => {
      const p = it.productId ? byId.get(it.productId) : undefined
      const name = it.name ?? (p ? (p.brand?.trim() ? `${p.name} ${p.brand}` : p.name) : 'สินค้า')
      const price = it.price ?? (p ? unitPrice(p, it.unit) : 0)
      if (!price) noPrice.push(name)
      lines.push({ id: p ? p.id : `custom:${Date.now()}-${k}`, name, unit: it.unit, qty: it.qty, price })
    })
    if (noPrice.length) {
      setError(`ไม่รู้ราคาของ "${noPrice.join('", "')}" ลองพูดใหม่พร้อมราคา เช่น "1 ถุง 1,500 บาท"`)
      say('ไม่ได้ยินราคา ลองพูดใหม่พร้อมราคานะคะ')
      return
    }
    const order = onSave(r.customer || 'ลูกค้าทั่วไป', lines)
    if (!order) { say('บันทึกไม่ได้ค่ะ ลองตรวจสต็อกสินค้า'); return }
    setError('')
    setLastId(order.id)
    setNotice(r.unknown.length ? `บันทึกแล้ว (ไม่เข้าใจคำว่า: ${r.unknown.join(', ')})` : '')
    say(`บันทึกบิล ${order.customer} ${order.items.length} รายการ รวม ${bahtText(order.total)}`)
  }

  const begin = () => {
    const R = getRecognition()
    if (!R) return
    const rec = new R()
    rec.lang = 'th-TH'
    rec.continuous = true
    rec.interimResults = true
    rec.maxAlternatives = 1
    sessionRef.current = ''
    interimRef.current = ''
    rec.onresult = (e: any) => {
      let fin = '', interim = ''
      for (let i = 0; i < e.results.length; i++) {
        const t = e.results[i][0].transcript
        if (e.results[i].isFinal) fin += `${t} `
        else interim += t
      }
      sessionRef.current = fin
      interimRef.current = interim
      setLive(`${committedRef.current}${fin}${interim}`.trim())
    }
    rec.onerror = (e: any) => {
      const code = e?.error
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        wantRef.current = false
        setError('ยังไม่ได้อนุญาตให้ใช้ไมโครโฟน: กดอนุญาตไมค์ในเบราว์เซอร์ แล้วลองใหม่ หรือใช้ "พิมพ์ด้วยไมค์คีย์บอร์ด"')
      } else if (code === 'network') {
        wantRef.current = false
        setError('ฟังเสียงไม่ได้เพราะอินเทอร์เน็ตไม่เสถียร ลองใหม่ หรือใช้ "พิมพ์ด้วยไมค์คีย์บอร์ด"')
      }
      // "no-speech" / "aborted": the session ends and is restarted below while still listening
    }
    rec.onend = () => {
      // keep what this session heard (a final result, or the last words if stop came mid-sentence)
      const heard = sessionRef.current || interimRef.current
      if (heard) committedRef.current += `${heard} `
      sessionRef.current = ''
      interimRef.current = ''
      if (wantRef.current) {
        recRef.current = null
        setTimeout(() => { if (wantRef.current) { try { begin() } catch { finish() } } }, 120)
        return
      }
      finish()
    }
    recRef.current = rec
    rec.start()
  }

  const finish = () => {
    recRef.current = null
    setListening(false)
    const text = committedRef.current.trim()
    committedRef.current = ''
    if (text) { setLive(text); createBill(text) } else setError('ไม่ได้ยินเสียงพูด ลองกดปุ่มไมค์แล้วพูดใกล้ๆ มือถืออีกครั้ง')
  }

  const start = () => {
    if (!getRecognition()) { setTyping(true); setError('เบราว์เซอร์นี้ฟังเสียงเองไม่ได้ ใช้ช่องด้านล่าง แล้วกดไมค์บนคีย์บอร์ดแทน'); return }
    try { window.speechSynthesis?.cancel() } catch {}
    committedRef.current = ''
    setLive('')
    setError('')
    setNotice('')
    wantRef.current = true
    setListening(true)
    try { begin() } catch { wantRef.current = false; setListening(false); setTyping(true) }
  }

  const stop = () => {
    wantRef.current = false
    const rec = recRef.current
    if (!rec) { finish(); return } // between two listening sessions: nothing to wait for
    try { rec.stop() } catch { finish() } // otherwise the bill is made when the session ends
  }

  const removeBill = (o: Order) => {
    if (!confirm(`ลบบิลของ ${o.customer} ยอด ฿${money(o.total)} ใช่ไหม? (สินค้าจะคืนเข้าสต็อก)`)) return
    onDelete(o)
    if (lastId === o.id) setLastId(null)
  }

  if (view === 'summary') return <Summary orders={orders} onBack={() => setView('speak')} onOpenBill={onOpenBill} />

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
        {!listening && !live && <small className="vo-example">พูดชื่อลูกค้า สินค้า จำนวน และราคา เช่น<br />“ลุงชัย ข้าวเหนียว ตราเสือดำ 1 ถุง 1,500 บาท”<br />กดหยุดแล้วระบบจะสร้างบิลให้ทันที</small>}
        {live && <p className="vo-heard">“{live}”</p>}
        {error && <p className="vo-error">{error}</p>}
        {notice && <p className="vo-warn">{notice}</p>}
        <button className="vo-type-toggle" onClick={() => setTyping((t) => !t)}><Keyboard size={16} /> {typing ? 'ซ่อนช่องพิมพ์' : 'พิมพ์ด้วยไมค์คีย์บอร์ด'}</button>
        {typing && (
          <form className="vo-type" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) { setLive(typed); createBill(typed); setTyped('') } }}>
            <p>แตะช่องด้านล่าง แล้วกดรูป🎤บนคีย์บอร์ดมือถือเพื่อพูด (มักฟังได้แม่นกว่า) จากนั้นกด “สร้างบิล”</p>
            <textarea value={typed} onChange={(e) => setTyped(e.target.value)} rows={3} placeholder="เช่น ป้าแดง ข้าวเหนียว 2 ถุง ถุงละ 1,200 บาท" />
            <button className="vo-save" type="submit" disabled={!typed.trim()}>สร้างบิล</button>
          </form>
        )}
        {!supported && !typing && <p className="vo-error">เบราว์เซอร์นี้ฟังเสียงเองไม่ได้ (เช่น เปิดผ่านแอป LINE) ให้เปิดใน Chrome หรือ Safari หรือกด “พิมพ์ด้วยไมค์คีย์บอร์ด”</p>}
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
                {o.items.map((i, k) => <li key={k}><span>{i.name}</span><span>{money(i.qty)} {unitWord(i.unit)} × ฿{money(i.price)}</span><b>฿{money(i.qty * i.price)}</b></li>)}
              </ul>
              <div className="vo-billcard-actions">
                <button onClick={() => say(`บิล ${o.customer} รวม ${bahtText(o.total)}`)} aria-label="อ่านยอด"><Volume2 size={18} /> อ่านยอด</button>
                <button onClick={() => onOpenBill(o)}><FileText size={18} /> บิล PDF</button>
                <button className="danger" onClick={() => removeBill(o)}><Trash2 size={18} /> ลบบิล</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- daily summary dashboard

function Summary({ orders, onBack, onOpenBill }: { orders: Order[]; onBack: () => void; onOpenBill: (o: Order) => void }) {
  const [day, setDay] = useState(todayKey())
  const list = orders.filter((o) => dateKeyOf(o.createdAt) === day)
  const total = list.reduce((s, o) => s + o.total, 0)
  const byCustomer = [...list.reduce((m, o) => {
    const c = m.get(o.customer) ?? { name: o.customer, bills: 0, total: 0 }
    c.bills++; c.total += o.total; m.set(o.customer, c); return m
  }, new Map<string, { name: string; bills: number; total: number }>()).values()].sort((a, b) => b.total - a.total)
  const byProduct = [...list.flatMap((o) => o.items).reduce((m, i) => {
    const key = `${i.name}|${i.unit}`
    const p = m.get(key) ?? { name: i.name, unit: i.unit, qty: 0, total: 0 }
    p.qty += i.qty; p.total += i.qty * i.price; m.set(key, p); return m
  }, new Map<string, { name: string; unit: 'bag' | 'kg'; qty: number; total: number }>()).values()].sort((a, b) => b.total - a.total)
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
            <div className="vo-prod" key={`${p.name}${p.unit}`}><span>{p.name}</span><span>{money(p.qty)} {unitWord(p.unit)}</span><b>฿{money(p.total)}</b></div>
          ))}
        </div>
      )}

      {list.length > 0 && (
        <div className="vo-panel">
          <h3>บิลทั้งหมด</h3>
          {list.map((o) => (
            <button className="vo-billrow" key={o.id} onClick={() => onOpenBill(o)}>
              <span><b>{o.customer}</b><small>{new Date(o.createdAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })} น. · {o.items.length} รายการ</small></span>
              <strong>฿{money(o.total)}</strong>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
