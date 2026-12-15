'use client'

// Check-and-fix screen for one bill: used for a photographed bill before it is saved,
// and for changing a bill that was already saved (voice mistakes, wrong price …).
// Every line can switch product, amount, unit and price; the total is worked out live.
import { useMemo, useState } from 'react'
import { AlertTriangle, Check, Plus, Trash2, X } from 'lucide-react'
import { money, type OrderItem, type Product, round2, unitPrice } from '@/lib/pos'

export type EditLine = { key: string; productId: string; name: string; unit: 'bag' | 'kg'; qty: number; price: number; unsure?: boolean; unitName?: string }

let seq = 0
export const lineKey = () => `l${Date.now().toString(36)}${(seq++).toString(36)}`
const productLabel = (p: Product) => (p.brand?.trim() ? `${p.name} ${p.brand}` : p.name)

/** bill lines from a saved order (for editing) */
export function linesFromItems(items: OrderItem[], products: Product[]): EditLine[] {
  const ids = new Set(products.map((p) => p.id))
  return items.map((i) => ({ key: lineKey(), productId: ids.has(i.id) ? i.id : '', name: i.name, unit: i.unit, qty: i.qty, price: i.price, ...(i.unitName ? { unitName: i.unitName } : {}) }))
}

/** EditLine[] -> order lines; products keep their id, anything else becomes a free-text line */
export function itemsFromLines(lines: EditLine[], products: Product[]): OrderItem[] {
  const byId = new Map(products.map((p) => [p.id, p]))
  return lines.map((l, k) => {
    const p = l.productId ? byId.get(l.productId) : undefined
    return { id: p ? p.id : `custom:${Date.now()}-${k}`, name: p ? (l.name.trim().startsWith(productLabel(p)) ? l.name.trim() : productLabel(p)) : l.name.trim(), unit: l.unit, qty: round2(l.qty), price: round2(l.price), ...(l.unitName && l.unit === 'bag' ? { unitName: l.unitName } : {}) }
  })
}

const lineProblem = (l: EditLine) =>
  !l.productId && !l.name.trim() ? 'ใส่ชื่อสินค้า' : !(l.qty > 0) ? 'ใส่จำนวน' : !(l.price > 0) ? 'ใส่ราคา' : ''

export function BillEditor({ title, subtitle, products, customers, initialCustomer, initialLines, statedTotal, image, rawText, rawOpen, saveLabel, onSave, onCancel, onDelete }: {
  title: string
  subtitle?: string
  products: Product[]
  customers: string[]
  initialCustomer: string
  initialLines: EditLine[]
  /** the total written on a photographed bill, to compare with the worked-out total */
  statedTotal?: number | null
  image?: string
  rawText?: string
  /** show the text read from the photo straight away (handwriting: the user copies from it) */
  rawOpen?: boolean
  saveLabel: string
  onSave: (customer: string, items: OrderItem[]) => boolean
  onCancel: () => void
  onDelete?: () => void
}) {
  const [customer, setCustomer] = useState(initialCustomer)
  const [lines, setLines] = useState<EditLine[]>(initialLines.length ? initialLines : [{ key: lineKey(), productId: '', name: '', unit: 'bag', qty: 1, price: 0 }])
  const [showRaw, setShowRaw] = useState(!!rawOpen)
  const [tried, setTried] = useState(false)
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])
  const sorted = useMemo(() => [...products].sort((a, b) => productLabel(a).localeCompare(productLabel(b), 'th')), [products])

  const total = round2(lines.reduce((s, l) => s + (l.qty || 0) * (l.price || 0), 0))
  const problems = lines.map(lineProblem)
  const ok = lines.length > 0 && problems.every((p) => !p)
  const mismatch = statedTotal != null && statedTotal > 0 && Math.abs(statedTotal - total) >= 1

  const patch = (key: string, change: Partial<EditLine>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...change, unsure: false } : l)))
  const pickProduct = (l: EditLine, id: string) => {
    if (!id) { patch(l.key, { productId: '' }); return }
    const p = byId.get(id)!
    const oldShop = l.productId ? unitPrice(byId.get(l.productId)!, l.unit) : 0
    // take the shop price when there is no price yet, or the price was just the old product's shop price
    const price = !l.price || l.price === oldShop ? unitPrice(p, l.unit) || l.price : l.price
    patch(l.key, { productId: id, name: productLabel(p), price })
  }
  const pickUnit = (l: EditLine, unit: 'bag' | 'kg') => {
    const p = l.productId ? byId.get(l.productId) : undefined
    const price = p && (!l.price || l.price === unitPrice(p, l.unit)) ? unitPrice(p, unit) || l.price : l.price
    patch(l.key, { unit, price })
  }
  const numberIn = (v: string) => { const n = Number(v.replace(/,/g, '')); return Number.isFinite(n) ? n : 0 }

  const save = () => {
    setTried(true)
    if (!ok) return
    onSave(customer.trim() || 'ลูกค้าทั่วไป', itemsFromLines(lines, products))
  }

  return (
    <div className="modal-backdrop be-backdrop">
      <div className="modal be" role="dialog" aria-modal="true" aria-label={title}>
        <div className="be-head">
          <div><h2>{title}</h2>{subtitle && <small>{subtitle}</small>}</div>
          <button className="be-x" onClick={onCancel} aria-label="ปิด"><X size={26} /></button>
        </div>

        {image && <img className="be-photo" src={image} alt="รูปบิล" />}

        <label className="be-customer">ชื่อลูกค้า
          <input value={customer} onChange={(e) => setCustomer(e.target.value)} list="be-customers" placeholder="ลูกค้าทั่วไป" />
          <datalist id="be-customers">{customers.map((c) => <option key={c} value={c} />)}</datalist>
        </label>

        <div className="be-lines">
          {lines.map((l, k) => {
            const problem = tried ? problems[k] : ''
            return (
              <div className={`be-line ${problem ? 'bad' : ''} ${l.unsure ? 'unsure' : ''}`} key={l.key}>
                <div className="be-row">
                  <span className="be-no">{k + 1}</span>
                  <select value={l.productId} onChange={(e) => pickProduct(l, e.target.value)} aria-label="สินค้า">
                    <option value="">✏️ สินค้าอื่น (พิมพ์ชื่อ)</option>
                    {sorted.map((p) => <option key={p.id} value={p.id}>{productLabel(p)}</option>)}
                  </select>
                  <button className="be-del" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} aria-label="ลบรายการ"><Trash2 size={20} /></button>
                </div>
                {!l.productId && <input className="be-name" value={l.name} onChange={(e) => patch(l.key, { name: e.target.value })} placeholder="ชื่อสินค้า" aria-label="ชื่อสินค้า" />}
                <div className="be-nums">
                  <label>จำนวน<input inputMode="decimal" value={l.qty || ''} onChange={(e) => patch(l.key, { qty: numberIn(e.target.value) })} /></label>
                  <div className="be-unit" role="group" aria-label="หน่วย">
                    <button className={l.unit === 'bag' ? 'active' : ''} onClick={() => pickUnit(l, 'bag')}>ถุง</button>
                    <button className={l.unit === 'kg' ? 'active' : ''} onClick={() => pickUnit(l, 'kg')}>กก.</button>
                  </div>
                  <label>ราคา/หน่วย<input inputMode="decimal" value={l.price || ''} onChange={(e) => patch(l.key, { price: numberIn(e.target.value) })} /></label>
                </div>
                <div className="be-linetotal">
                  {problem ? <em>{problem}</em> : l.unsure ? <em className="soft">อ่านไม่ชัด ตรวจอีกครั้ง</em> : <span />}
                  <b>฿{money((l.qty || 0) * (l.price || 0))}</b>
                </div>
              </div>
            )
          })}
          <button className="be-add" onClick={() => setLines((ls) => [...ls, { key: lineKey(), productId: '', name: '', unit: 'bag', qty: 1, price: 0 }])}><Plus size={20} /> เพิ่มรายการ</button>
        </div>

        {mismatch && (
          <p className="be-mismatch"><AlertTriangle size={18} /> {image ? 'ยอดในรูปบิล' : 'ยอดรวมที่พูด'} ฿{money(statedTotal!)} ไม่ตรงกับที่คำนวณได้ ฿{money(total)} ลองตรวจจำนวนและราคาอีกครั้ง</p>
        )}
        <div className="be-total"><span>รวมทั้งบิล</span><strong>฿{money(total)}</strong></div>

        {rawText && (
          <div className="be-raw">
            <button onClick={() => setShowRaw((v) => !v)}>{showRaw ? 'ซ่อนข้อความที่อ่านได้จากรูป' : 'ดูข้อความที่อ่านได้จากรูป'}</button>
            {showRaw && <pre>{rawText}</pre>}
          </div>
        )}

        <div className="be-actions">
          {onDelete ? <button className="be-danger" onClick={onDelete}><Trash2 size={20} /> ลบบิล</button> : <button className="be-cancel" onClick={onCancel}>ยกเลิก</button>}
          <button className="be-save" onClick={save}><Check size={22} /> {saveLabel}</button>
        </div>
        {tried && !ok && <p className="vo-error small">ยังบันทึกไม่ได้: แก้รายการที่มีกรอบสีแดงก่อน</p>}
      </div>
    </div>
  )
}
