'use client'

// "สั่งด้วยเสียง": speak an order, get a bill with the total. Built for older users:
// one big microphone button, big text, the total read aloud, and nothing that costs money
// (speech recognition and speech come from the phone / browser itself).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Keyboard, Mic, MicOff, Minus, Plus, RotateCcw, Trash2, Volume2 } from 'lucide-react'
import { money, type OrderItem, type Product, stockOf, unitPrice } from '@/lib/pos'
import { bahtText, parseVoiceOrder, type VoiceItem, type VoiceUnit } from '@/lib/voice-order'

type Recognition = {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number
  start: () => void; stop: () => void; abort: () => void
  onresult: ((e: any) => void) | null; onerror: ((e: any) => void) | null; onend: (() => void) | null
}

const getRecognition = (): (new () => Recognition) | null => {
  if (typeof window === 'undefined') return null
  return (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition || null
}

const unitWord = (u: VoiceUnit) => (u === 'bag' ? 'ถุง' : 'กก.')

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

export function VoiceOrder({ products, customers, todayTotal, todayCount, onSave }: {
  products: Product[]; customers: string[]; todayTotal: number; todayCount: number
  onSave: (customer: string, items: OrderItem[]) => boolean
}) {
  const [listening, setListening] = useState(false)
  const [heard, setHeard] = useState('')
  const [customer, setCustomer] = useState('')
  const [items, setItems] = useState<VoiceItem[]>([])
  const [unknown, setUnknown] = useState<string[]>([])
  const [typing, setTyping] = useState(false)
  const [typed, setTyped] = useState('')
  const [error, setError] = useState('')
  const [supported, setSupported] = useState(true)
  const recRef = useRef<Recognition | null>(null)
  const appendRef = useRef(false)
  const finalRef = useRef('')

  useEffect(() => { setSupported(!!getRecognition()) }, [])
  useEffect(() => () => { try { recRef.current?.abort() } catch {} }, [])

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])
  const lines = items
    .map((it) => ({ it, p: byId.get(it.productId) }))
    .filter((x): x is { it: VoiceItem; p: Product } => !!x.p)
  const total = lines.reduce((s, { it, p }) => s + unitPrice(p, it.unit) * it.qty, 0)

  /** turns what was heard into bill lines; "append" adds to the current bill */
  const apply = (text: string, append: boolean) => {
    const r = parseVoiceOrder(text, products, customers)
    setUnknown(r.unknown)
    // only take a customer name from speech that also contained products; when adding to a bill,
    // keep the name already there unless a known customer was clearly said
    if (r.items.length) {
      const isKnown = customers.includes(r.customer)
      if (!append || !customer.trim() || isKnown) setCustomer(r.customer || (append ? customer : ''))
    }
    const next = append ? [...items] : []
    for (const it of r.items) {
      const same = next.find((x) => x.productId === it.productId && x.unit === it.unit)
      if (same) same.qty = Math.round((same.qty + it.qty) * 1000) / 1000
      else next.push(it)
    }
    setItems(next)
    if (!r.items.length) {
      setError('ไม่พบชื่อสินค้าในสิ่งที่พูด ลองพูดชื่อสินค้าหรือตราให้ชัดอีกครั้ง')
      say('ขอโทษค่ะ ไม่พบชื่อสินค้า ลองพูดอีกครั้งนะคะ')
      return
    }
    setError('')
    const sum = next.reduce((s, it) => { const p = byId.get(it.productId); return s + (p ? unitPrice(p, it.unit) * it.qty : 0) }, 0)
    say(`${next.length} รายการ รวม ${bahtText(sum)}`)
  }

  const start = (append: boolean) => {
    const R = getRecognition()
    if (!R) { setTyping(true); return }
    try { recRef.current?.abort() } catch {}
    try { window.speechSynthesis?.cancel() } catch {}
    const rec = new R()
    rec.lang = 'th-TH'
    rec.interimResults = true
    rec.continuous = false
    rec.maxAlternatives = 1
    appendRef.current = append
    finalRef.current = ''
    setHeard('')
    setError('')
    rec.onresult = (e: any) => {
      let finalText = '', interim = ''
      for (let i = 0; i < e.results.length; i++) {
        const t = e.results[i][0].transcript
        if (e.results[i].isFinal) finalText += t
        else interim += t
      }
      finalRef.current = finalText || finalRef.current
      setHeard(finalText || interim)
    }
    rec.onerror = (e: any) => {
      const code = e?.error
      setError(code === 'not-allowed' || code === 'service-not-allowed'
        ? 'ยังไม่ได้อนุญาตให้ใช้ไมโครโฟน: กดอนุญาตไมค์ในเบราว์เซอร์ แล้วลองใหม่'
        : code === 'no-speech' ? 'ไม่ได้ยินเสียง ลองกดปุ่มแล้วพูดใกล้ๆ มือถืออีกครั้ง' : 'ฟังเสียงไม่สำเร็จ ลองใหม่อีกครั้ง หรือกด "พิมพ์แทน"')
    }
    rec.onend = () => {
      setListening(false)
      recRef.current = null
      const text = finalRef.current.trim()
      if (text) apply(text, appendRef.current)
    }
    recRef.current = rec
    try { rec.start(); setListening(true) } catch { setListening(false); setTyping(true) }
  }

  const stop = () => { try { recRef.current?.stop() } catch {} }

  const update = (idx: number, patch: Partial<VoiceItem>) => setItems((xs) => xs.map((x, i) => (i === idx ? { ...x, ...patch, qtyGuessed: false } : x)))
  const remove = (idx: number) => setItems((xs) => xs.filter((_, i) => i !== idx))
  const clear = () => { setItems([]); setCustomer(''); setHeard(''); setUnknown([]); setError('') }

  const save = () => {
    const orderItems: OrderItem[] = lines.map(({ it, p }) => ({ id: p.id, name: p.name, unit: it.unit, qty: it.qty, price: unitPrice(p, it.unit) }))
    if (onSave(customer.trim() || 'ลูกค้าทั่วไป', orderItems)) {
      say(`บันทึกแล้ว ยอดบิลนี้ ${bahtText(total)} วันนี้ขายได้ทั้งหมด ${bahtText(todayTotal + total)}`)
      clear()
    }
  }

  const productLabel = (p: Product) => (p.brand?.trim() ? `${p.name} ${p.brand}` : p.name)

  return (
    <div className="vo">
      <div className="vo-today">
        <span>วันนี้ขายได้</span>
        <strong>฿{money(todayTotal)}</strong>
        <small>{todayCount} บิล</small>
      </div>

      <div className={`vo-mic-card ${listening ? 'on' : ''}`}>
        <button className={`vo-mic ${listening ? 'on' : ''}`} onClick={() => (listening ? stop() : start(items.length > 0))} aria-label={listening ? 'หยุดฟัง' : 'กดแล้วพูด'}>
          {listening ? <MicOff size={54} /> : <Mic size={58} />}
        </button>
        <b className="vo-mic-label">{listening ? 'กำลังฟัง… พูดได้เลย' : items.length ? 'กดเพื่อพูดสินค้าเพิ่ม' : 'กดแล้วพูดรายการ'}</b>
        {!listening && !items.length && <small className="vo-example">ตัวอย่าง: “ลุงชัย ข้าวเหนียว ตราเสือดำ สองถุง หอมมะลิ ห้ากิโล”</small>}
        {heard && <p className="vo-heard">“{heard}”</p>}
        {error && <p className="vo-error">{error}</p>}
        {!supported && <p className="vo-error">เบราว์เซอร์นี้ฟังเสียงไม่ได้ ให้เปิดลิงก์ใน Chrome (Android) หรือ Safari (iPhone) หรือพิมพ์แทนด้านล่าง</p>}
        <button className="vo-type-toggle" onClick={() => setTyping((t) => !t)}><Keyboard size={16} /> {typing ? 'ซ่อนช่องพิมพ์' : 'พิมพ์แทน'}</button>
        {typing && (
          <form className="vo-type" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) { apply(typed, items.length > 0); setHeard(typed); setTyped('') } }}>
            <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="เช่น ป้าแดง ข้าวเหนียว 2 ถุง" />
            <button className="primary" type="submit">ตกลง</button>
          </form>
        )}
      </div>

      {(lines.length > 0 || customer) && (
        <div className="vo-bill">
          <label className="vo-customer">ลูกค้า<input value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder="ลูกค้าทั่วไป" list="vo-customers" /></label>
          <datalist id="vo-customers">{customers.map((c) => <option key={c} value={c} />)}</datalist>

          {lines.map(({ it, p }, idx) => {
            const over = it.qty > stockOf(p, it.unit)
            return (
              <div className="vo-line" key={`${it.productId}-${it.unit}-${idx}`}>
                <div className="vo-line-top">
                  {it.alternatives.length > 0 ? (
                    <select value={it.productId} onChange={(e) => update(idx, { productId: e.target.value, alternatives: [it.productId, ...it.alternatives].filter((x) => x !== e.target.value) })}>
                      {[it.productId, ...it.alternatives].map((id) => byId.get(id)).filter(Boolean).map((x) => <option key={x!.id} value={x!.id}>{productLabel(x!)}</option>)}
                    </select>
                  ) : <b>{productLabel(p)}</b>}
                  <button className="vo-remove" onClick={() => remove(idx)} aria-label="ลบรายการ"><Trash2 size={20} /></button>
                </div>
                <div className="vo-line-mid">
                  <div className="vo-qty">
                    <button onClick={() => update(idx, { qty: Math.max(0, Math.round((it.qty - 1) * 1000) / 1000) })} aria-label="ลด"><Minus size={22} /></button>
                    <span><b>{money(it.qty)}</b></span>
                    <button onClick={() => update(idx, { qty: Math.round((it.qty + 1) * 1000) / 1000 })} aria-label="เพิ่ม"><Plus size={22} /></button>
                  </div>
                  <div className="vo-unit">
                    {(['bag', 'kg'] as VoiceUnit[]).map((u) => <button key={u} className={it.unit === u ? 'active' : ''} onClick={() => update(idx, { unit: u })}>{unitWord(u)}</button>)}
                  </div>
                </div>
                <div className="vo-line-bottom">
                  <span>{money(it.qty)} {unitWord(it.unit)} × ฿{money(unitPrice(p, it.unit))}</span>
                  <strong>฿{money(unitPrice(p, it.unit) * it.qty)}</strong>
                </div>
                {it.qtyGuessed && <p className="vo-warn">ไม่ได้ยินจำนวน ใส่ไว้ 1 {unitWord(it.unit)} กด + / − เพื่อแก้</p>}
                {over && <p className="vo-error small">สต็อกเหลือ {money(stockOf(p, it.unit))} {unitWord(it.unit)} ไม่พอ</p>}
              </div>
            )
          })}
          {unknown.length > 0 && <p className="vo-warn">ไม่เข้าใจคำว่า: {unknown.join(', ')}</p>}

          <div className="vo-total">
            <span>รวมทั้งหมด</span>
            <strong>฿{money(total)}</strong>
            <button onClick={() => say(`รวม ${bahtText(total)}`)} aria-label="อ่านยอดรวม"><Volume2 size={22} /></button>
          </div>
          <div className="vo-actions">
            <button className="vo-clear" onClick={clear}><RotateCcw size={20} /> เริ่มใหม่</button>
            <button className="vo-save" onClick={save} disabled={!lines.length}><Check size={26} /> บันทึกบิล</button>
          </div>
        </div>
      )}
    </div>
  )
}
