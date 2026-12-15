'use client'

// In-app help: a floating "?" button, a list of how-to topics, and guided tours that
// highlight the real buttons on screen and read the instructions aloud (Thai speech).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, ChevronLeft, ChevronRight, HelpCircle, Play, Volume2, VolumeX, X } from 'lucide-react'

type Tab = 'voice' | 'overview' | 'products' | 'orders' | 'insights'

type Step = {
  /** page to switch to before this step */
  tab?: Tab
  /** element to highlight; nth picks one of several matches */
  sel?: string
  nth?: number
  title: string
  text: string
  /** wait for the user to press the highlighted element, then continue */
  waitClick?: boolean
  /** shown (and read) when the element is not on screen, e.g. no products yet */
  missing?: string
}

type Topic = { id: string; icon: string; title: string; desc: string; tabs: Tab[]; steps: Step[] }

const NAV = '.sidebar nav button'

const TOPICS: Topic[] = [
  {
    id: 'voice', icon: '🎤', title: 'สั่งด้วยเสียง', desc: 'พูด หรือถ่ายรูปบิล ได้บิลพร้อมยอดรวม', tabs: ['voice'],
    steps: [
      { tab: 'voice', sel: '.vo-mic', title: 'กดปุ่มไมค์แล้วพูด', text: 'กดปุ่มไมค์ใหญ่ แล้วพูดชื่อลูกค้า สินค้า จำนวน และราคา เช่น ลุงชัย ข้าวเหนียว ตราเสือดำ หนึ่งถุง พันห้าร้อยบาท พูดหยุดได้ ระบบยังฟังอยู่' },
      { sel: '.vo-mic', title: 'กดหยุด = 1 บิล', text: 'พูดจบแล้วกดปุ่มเดิมเพื่อหยุด ระบบจะสร้างบิลและบอกยอดให้ทันที บิลถัดไปก็กดไมค์แล้วพูดใหม่' },
      { sel: '.vo-type-toggle', title: 'ถ้าฟังไม่ค่อยได้', text: 'กดพิมพ์ด้วยไมค์คีย์บอร์ด แล้วกดรูปไมค์บนคีย์บอร์ดมือถือเพื่อพูด มักฟังได้แม่นกว่า แล้วกดสร้างบิล' },
      { sel: '.vo-photo', title: 'ถ่ายรูปบิล', text: 'มีบิลกระดาษอยู่แล้ว กดถ่ายรูปบิล ถ่ายให้เห็นเต็มใบในที่สว่าง ระบบจะอ่านรายการและคำนวณยอดให้ ตรวจรายการแล้วกดบันทึกบิล' },
      { sel: '.vo-photo-mode', title: 'บิลพิมพ์ / บิลเขียนมือ', text: 'บิลที่เขียนด้วยมือ ให้กด “บิลเขียนมือ” ก่อนถ่ายรูป เขียนบรรทัดละรายการจะอ่านได้ดีที่สุด ครั้งแรกเครื่องจะโหลดตัวอ่านลายมือประมาณ 78 MB (ครั้งเดียว) ตัวเลขจากลายมืออาจผิด ต้องตรวจกับรูปทุกครั้งก่อนบันทึก' },
      { sel: '.vo-billcard', title: 'บิลวันนี้', text: 'บิลที่บันทึกแล้วจะเรียงอยู่ตรงนี้ ถ้าผิด กดแก้ไข เปลี่ยนชื่อสินค้า จำนวน หรือราคาได้ ยอดจะคำนวณใหม่ให้เอง บิลจากเสียงและรูปไม่ตัดสต็อก', missing: 'เมื่อสร้างบิลแล้ว บิลจะขึ้นตรงนี้ กดแก้ไขหรือลบบิลได้ถ้าผิด' },
      { sel: '.vo-summary-btn', title: 'สรุปยอด', text: 'ขายเสร็จแล้ว กดสรุปยอด จะเห็นยอดรวมของวัน แยกตามลูกค้า และสินค้าที่ขายได้ กดอ่านสรุปให้ฟังได้ด้วย' },
    ],
  },
  {
    id: 'intro', icon: '🧭', title: 'รู้จักหน้าจอและเมนู', desc: 'เมนูหลักแต่ละปุ่มทำอะไร', tabs: ['overview'],
    steps: [
      { tab: 'overview', sel: NAV, nth: 0, title: 'หน้าภาพรวม', text: 'เมนูหลักอยู่ด้านซ้าย ปุ่มแรกคือหน้าภาพรวม ใช้ดูยอดขายของวันนี้ และออเดอร์ล่าสุด' },
      { sel: NAV, nth: 1, title: 'สินค้าและสต็อก', text: 'ปุ่มที่สอง ใช้เพิ่มสินค้า แก้ราคาขาย เติมสต็อก และลบสินค้า' },
      { sel: NAV, nth: 2, title: 'สร้างออเดอร์', text: 'ปุ่มที่สาม ใช้ขายของ คือเลือกสินค้าให้ลูกค้า แล้วส่งออเดอร์' },
      { sel: NAV, nth: 3, title: 'ยอดขาย', text: 'ปุ่มที่สี่ ใช้ดูยอดขายย้อนหลังทีละวัน ดูยอดของลูกค้าแต่ละคน และลบออเดอร์' },
      { sel: '.stats', title: 'ตัวเลขสรุป', text: 'ตรงนี้คือยอดขายวันนี้ จำนวนออเดอร์ และจำนวนสินค้า ตัวเลขจะอัปเดตเองทุกครั้งที่ขาย' },
      { sel: '.avatar', title: 'เมนูร้าน', text: 'ปุ่มวงกลม ส มุมขวาบน คือเมนูร้าน ใช้ดาวน์โหลดรายงาน Excel สำรองข้อมูล และดูสถานะการเชื่อมต่อ Google Sheet' },
      { title: 'เรียบร้อย', text: 'ถ้าสงสัยตรงไหน กดปุ่มเครื่องหมายคำถามมุมขวาล่างได้ทุกเมื่อ แล้วเลือกเรื่องที่ต้องการให้ช่วยแนะนำ' },
    ],
  },
  {
    id: 'add-product', icon: '➕', title: 'เพิ่มสินค้าใหม่', desc: 'ใส่ชื่อ รูป ราคาขาย และสต็อก', tabs: ['products', 'overview'],
    steps: [
      { tab: 'products', sel: '.toolbar .primary', title: 'กดปุ่ม เพิ่มสินค้า', text: 'กดปุ่มสีเขียว เพิ่มสินค้า ที่ไฮไลต์อยู่', waitClick: true },
      { sel: '.image-upload', title: 'รูปสินค้า', text: 'กดเลือกไฟล์รูป เพื่อถ่ายรูปหรือเลือกรูปจากเครื่อง ถ้ายังไม่มีรูป ข้ามไปก่อนได้' },
      { sel: '.form-grid label', nth: 0, title: 'ชื่อสินค้า', text: 'พิมพ์ชื่อสินค้า เช่น ข้าวเหนียว ช่องนี้ต้องกรอก' },
      { sel: '.form-grid label', nth: 1, title: 'แบรนด์ หรือ ตรา', text: 'พิมพ์ตราสินค้า เช่น ตราเสือดำ จะแสดงเป็นหัวข้อใหญ่บนการ์ดสินค้า' },
      { sel: '.form-grid label', nth: 2, title: 'หมวดหมู่', text: 'พิมพ์หมวดหมู่ เช่น ข้าวเหนียว ถ้าเป็นหมวดใหม่ ระบบจะสร้างแท็บหมวดหมู่ให้เอง' },
      { sel: '.form-grid label', nth: 4, title: 'ราคาขายต่อถุง', text: 'ใส่ราคาขายต่อหนึ่งถุง' },
      { sel: '.form-grid label', nth: 5, title: 'ราคาขายต่อกิโล', text: 'ใส่ราคาขายต่อหนึ่งกิโลกรัม ถ้าไม่ขายแบบชั่งกิโล ใส่ศูนย์ หรือเว้นว่างไว้' },
      { sel: '.form-grid label', nth: 6, title: 'สต็อก', text: 'ใส่จำนวนถุงที่มี และจำนวนกิโลกรัมที่มี ในสองช่องนี้' },
      { sel: '.modal-actions .primary', title: 'บันทึก', text: 'กรอกครบแล้ว กดบันทึกสินค้า สินค้าจะขึ้นในรายการ และส่งขึ้น Google Sheet ให้อัตโนมัติ' },
    ],
  },
  {
    id: 'edit-product', icon: '✏️', title: 'แก้ราคาขาย / เติมสต็อก', desc: 'เปลี่ยนราคา หรือใส่สต็อกเพิ่ม', tabs: ['products'],
    steps: [
      { tab: 'products', sel: '.product-card .product-actions > div button', nth: 0, title: 'กดรูปดินสอ', text: 'หาสินค้าที่ต้องการ แล้วกดรูปดินสอบนการ์ดสินค้า', waitClick: true, missing: 'ยังไม่มีสินค้า ให้เพิ่มสินค้าก่อน ในหัวข้อ เพิ่มสินค้าใหม่' },
      { sel: '.form-grid label', nth: 4, title: 'แก้ราคาขาย', text: 'ลบราคาเดิม แล้วพิมพ์ราคาใหม่ ใส่ทศนิยมได้ ออเดอร์ที่ขายไปแล้วยังใช้ราคาเดิม' },
      { sel: '.form-grid label', nth: 5, title: 'ราคาต่อกิโล', text: 'ถ้าขายแบบชั่งกิโล แก้ราคาต่อกิโลตรงนี้' },
      { sel: '.form-grid label', nth: 6, title: 'เติมสต็อก', text: 'ใส่จำนวนสต็อกใหม่ทั้งหมดที่มีตอนนี้ เช่น เดิมเหลือ 2 ถุง ของเข้ามาอีก 10 ถุง ให้ใส่ 12' },
      { sel: '.modal-actions .primary', title: 'บันทึก', text: 'กดบันทึกสินค้า ถ้าเคยขึ้นว่าสินค้าหมด จะกลับเป็นมีสินค้าให้เอง' },
    ],
  },
  {
    id: 'delete-product', icon: '🗑️', title: 'ลบสินค้า', desc: 'เอาสินค้าที่ไม่ขายแล้วออก', tabs: ['products'],
    steps: [
      { tab: 'products', sel: '.product-card .product-actions > div button', nth: 1, title: 'กดรูปถังขยะ', text: 'กดรูปถังขยะบนการ์ดของสินค้าที่ต้องการลบ ระบบจะถามยืนยันอีกครั้งก่อนลบ ถ้ากดตกลง สินค้าจะหายจากทุกเครื่อง', missing: 'ยังไม่มีสินค้าให้ลบ' },
      { title: 'ข้อควรรู้', text: 'การลบสินค้าไม่ลบออเดอร์เก่าที่เคยขายไปแล้ว ถ้าแค่ของหมดชั่วคราว ไม่ต้องลบ ให้ใส่สต็อกเป็นศูนย์แทน' },
    ],
  },
  {
    id: 'order', icon: '🛒', title: 'ขายสินค้า / สร้างออเดอร์', desc: 'เลือกสินค้าให้ลูกค้าแล้วส่งออเดอร์', tabs: ['orders', 'overview'],
    steps: [
      { tab: 'orders', sel: '.customer-field', title: 'ชื่อลูกค้า', text: 'เริ่มจากพิมพ์ชื่อลูกค้า ลูกค้าเก่าพิมพ์บางส่วนแล้วเลือกจากรายการได้' },
      { sel: '.category-tabs', title: 'เลือกหมวดหมู่', text: 'กดแท็บหมวดหมู่เพื่อหาสินค้าได้เร็วขึ้น หรือพิมพ์ค้นหาในช่องด้านบน' },
      { sel: '.order-product .unit-qty', nth: 0, title: 'จำนวนถุง', text: 'กดปุ่มบวก เพื่อเพิ่มจำนวนถุง กดลบ เพื่อลด หรือแตะตัวเลขแล้วพิมพ์ ตัวเลขเหลือ คือสต็อกที่มี', missing: 'ยังไม่มีสินค้าให้ขาย ให้เพิ่มสินค้าก่อน' },
      { sel: '.order-product .unit-qty', nth: 1, title: 'จำนวนกิโล', text: 'ถ้าขายแบบชั่งกิโล ใส่จำนวนกิโลตรงนี้ ใส่ทศนิยมได้ เช่น สองจุดห้า' },
      { sel: '.cart-panel', title: 'สรุปออเดอร์', text: 'ตรวจรายการและยอดรวมตรงนี้ ถ้าเลือกผิด กดล้าง แล้วเลือกใหม่' },
      { sel: '.cart-panel .primary', title: 'ส่งออเดอร์', text: 'ถ้าถูกต้องแล้ว กดส่งออเดอร์ สต็อกจะลดลงเอง และจะเปิดหน้าบิลให้ดาวน์โหลด PDF ส่งให้ลูกค้า' },
    ],
  },
  {
    id: 'bill', icon: '🧾', title: 'ดาวน์โหลดบิล PDF', desc: 'เปิดออเดอร์เก่าแล้วส่งบิลให้ลูกค้า', tabs: ['overview', 'insights'],
    steps: [
      { tab: 'overview', sel: '.feed-item.clickable', title: 'กดที่ออเดอร์', text: 'กดที่ออเดอร์ที่ต้องการ', waitClick: true, missing: 'ยังไม่มีออเดอร์ ลองสร้างออเดอร์ก่อน ในหัวข้อ ขายสินค้า' },
      { sel: '.summary-grid', title: 'รายละเอียด', text: 'ตรงนี้คือยอดรวมของออเดอร์ จำนวนรายการ และชื่อลูกค้า ด้านล่างเป็นหน้าตาบิล' },
      { sel: '.modal-actions .primary', title: 'ดาวน์โหลดบิล', text: 'กดดาวน์โหลดบิล PDF ไฟล์จะถูกบันทึกในเครื่อง ส่งต่อทางไลน์ หรือพิมพ์ได้เลย' },
    ],
  },
  {
    id: 'sales', icon: '📅', title: 'ดูยอดขายย้อนหลัง', desc: 'ดูทีละวัน หรือเป็นช่วง', tabs: ['insights', 'overview'],
    steps: [
      { tab: 'insights', sel: '.date-presets', title: 'เลือกช่วงวันที่', text: 'กดเลือก วันนี้ เมื่อวาน เจ็ดวัน เดือนนี้ หรือทั้งหมด ตัวเลขทั้งหน้าจะเปลี่ยนตามช่วงที่เลือก' },
      { sel: '.date-inputs', title: 'เลือกวันเอง', text: 'หรือเลือกวันที่เอง ในช่องตั้งแต่ และถึง ถ้าดูวันเดียว จะมีลูกศรให้เลื่อนไปวันก่อนหน้า หรือวันถัดไป' },
      { sel: '.stats', title: 'ยอดรวม', text: 'ยอดขายรวม จำนวนออเดอร์ และจำนวนที่ขายไปของช่วงที่เลือก' },
      { sel: '.insights-panel', nth: 0, title: 'สรุปรายวัน', text: 'ตารางนี้สรุปยอดของแต่ละวัน กดที่วันที่ เพื่อดูออเดอร์ของวันนั้น' },
      { sel: '.history', title: 'รายการออเดอร์', text: 'ด้านล่างสุดคือรายการออเดอร์ กดที่ออเดอร์เพื่อดูบิล ดาวน์โหลด PDF หรือลบออเดอร์' },
      { sel: '.date-actions .secondary', nth: 0, title: 'ดาวน์โหลด Excel', text: 'ถ้าต้องการเก็บเป็นไฟล์ กดดาวน์โหลด Excel จะได้รายงานของช่วงวันที่ที่เลือก' },
    ],
  },
  {
    id: 'delete-order', icon: '❌', title: 'ลบออเดอร์', desc: 'ลบออเดอร์ผิด หรือล้างออเดอร์เก่า', tabs: ['insights', 'overview'],
    steps: [
      { tab: 'insights', sel: '.date-presets', title: 'เลือกวันที่', text: 'เลือกช่วงวันที่ ที่มีออเดอร์ที่ต้องการลบ เช่น ทั้งหมด' },
      { sel: '.date-actions .danger', title: 'ลบทั้งช่วง', text: 'ถ้าต้องการลบทุกออเดอร์ในช่วงที่เลือก กดปุ่มนี้ ระบบจะให้ตรวจก่อนลบ หรือถ้าจะลบทีละออเดอร์ ไปขั้นต่อไป' },
      { sel: '.history .feed-item', title: 'กดออเดอร์ที่จะลบ', text: 'กดที่ออเดอร์ที่ต้องการลบ', waitClick: true, missing: 'ไม่มีออเดอร์ในช่วงนี้ ลองกดเลือก ทั้งหมด ที่ด้านบน' },
      { sel: '.modal-actions .secondary.danger', title: 'ปุ่มลบออเดอร์', text: 'กดลบออเดอร์ ยังไม่ลบทันที จะมีหน้ายืนยันก่อน', waitClick: true },
      { sel: '.check', title: 'คืนสต็อก', text: 'ถ้าออเดอร์ถูกยกเลิก หรือลูกค้าไม่ได้รับของ ให้ติ๊กคืนสินค้ากลับเข้าสต็อก ถ้าแค่ล้างข้อมูลเก่าที่ขายไปแล้ว ไม่ต้องติ๊ก' },
      { sel: '.modal-actions .danger-fill', title: 'ยืนยันการลบ', text: 'ถ้าแน่ใจ กดปุ่มสีแดงเพื่อลบ ลบแล้วย้อนกลับไม่ได้ ถ้าไม่ต้องการลบ กดยกเลิก' },
    ],
  },
  {
    id: 'backup', icon: '💾', title: 'ดาวน์โหลด Excel / สำรองข้อมูล', desc: 'เก็บข้อมูลไว้นอกระบบ', tabs: ['overview', 'insights'],
    steps: [
      { sel: '.avatar', title: 'เปิดเมนูร้าน', text: 'กดปุ่มวงกลม ส มุมขวาบน', waitClick: true },
      { sel: '.shop-menu-pop button', nth: 2, title: 'รายงาน Excel', text: 'ดาวน์โหลดรายงาน Excel ของทุกวัน มีสรุปรายวัน ออเดอร์ สรุปตามลูกค้า และสินค้าคงเหลือ' },
      { sel: '.shop-menu-pop button', nth: 3, title: 'สำรองข้อมูล', text: 'สำรองข้อมูล จะได้ไฟล์เก็บข้อมูลทั้งหมด ไว้กู้คืนภายหลัง' },
      { sel: '.shop-menu-pop button', nth: 4, title: 'กู้คืน', text: 'ถ้าต้องการนำข้อมูลจากไฟล์สำรองกลับมา กดปุ่มนี้แล้วเลือกไฟล์' },
    ],
  },
  {
    id: 'sync', icon: '☁️', title: 'ข้อมูลไม่ตรงกัน / Google Sheet', desc: 'เช็กการเชื่อมต่อ และซิงก์ข้อมูล', tabs: ['overview', 'products', 'orders', 'insights'],
    steps: [
      { sel: '.avatar', title: 'เปิดเมนูร้าน', text: 'กดปุ่มวงกลม ส มุมขวาบน', waitClick: true },
      { sel: '.shop-menu-pop .connection', title: 'สถานะ', text: 'จุดสีเขียว แปลว่าซิงก์กับ Google Sheet แล้ว ทุกเครื่องเห็นข้อมูลเดียวกัน ถ้าเป็นสีเหลืองหรือแดง ให้ตรวจอินเทอร์เน็ต' },
      { sel: '.shop-menu-pop button', nth: 0, title: 'ซิงก์ตอนนี้', text: 'ถ้าเครื่องนี้ยังไม่เห็นข้อมูลล่าสุด กดซิงก์ตอนนี้ ปกติระบบจะซิงก์เองทุกหนึ่งนาที' },
      { title: 'ข้อควรระวัง', text: 'ให้เปิดแอปใน ซาฟารี หรือ โครม โดยตรง อย่าเปิดผ่านไลน์หรือเฟซบุ๊ก เพราะข้อมูลที่ยังไม่ได้ส่งขึ้นชีตอาจหายได้' },
    ],
  },
]

// ---------------------------------------------------------------- voice guide "น้องข้าวหอม"

const GUIDE_NAME = 'น้องข้าวหอม'

type VoiceStyle = 'bright' | 'soft' | 'quick'
const STYLES: Record<VoiceStyle, { label: string; rate: number; pitch: number }> = {
  // pitch stays at 1: raising it makes the built-in Thai voices sound wobbly and accented
  bright: { label: 'ปกติ', rate: 1.0, pitch: 1 },
  soft: { label: 'ช้าชัด', rate: 0.88, pitch: 1 },
  quick: { label: 'เร็ว', rate: 1.15, pitch: 1 },
}

/** turns a step's instruction into friendly, varied spoken Thai */
function narrate(topic: Topic, index: number, text: string, opts: { missing?: boolean; waitClick?: boolean }) {
  const clean = text.replace(/[\s.]+$/, '').replace(/\s*\/\s*/g, ' หรือ ')
  const polite = (t: string) => (/(ค่ะ|นะคะ|คะ)$/.test(t) ? t : `${t} ค่ะ`)
  if (opts.missing) return `อุ๊ย ${polite(clean)}`
  const last = index === topic.steps.length - 1
  const fillers = ['ต่อไปนะคะ', 'ดีมากเลยค่ะ', 'โอเคค่ะ', 'ถัดมานะคะ', 'เยี่ยมเลยค่ะ']
  let out = ''
  if (index === 0) out = `สวัสดีค่ะ ${GUIDE_NAME}เองนะคะ วันนี้จะพาไปดูเรื่อง ${topic.title.replace(/\s*\/\s*/g, ' หรือ ')} กันค่ะ. `
  else out = `${fillers[(index + topic.id.length) % fillers.length]}. `
  out += opts.waitClick ? `${clean} ลองกดเลยค่ะ` : polite(clean)
  if (last) out += `. เก่งมากเลยค่ะ! ถ้าสงสัยอะไรอีก กดปุ่มวิธีใช้ ได้ทุกเมื่อนะคะ`
  return out
}

/** short chimes made with the Web Audio API (no sound files needed) */
function useChimes() {
  const ctxRef = useRef<AudioContext | null>(null)
  const unlock = useCallback(() => {
    try {
      const AC = window.AudioContext || (window as any).webkitAudioContext
      if (!AC) return
      if (!ctxRef.current) ctxRef.current = new AC()
      if (ctxRef.current.state === 'suspended') void ctxRef.current.resume()
    } catch {}
  }, [])
  const play = useCallback((kind: 'step' | 'done' | 'tap') => {
    const ctx = ctxRef.current
    if (!ctx) return
    const notes = kind === 'done' ? [523.25, 659.25, 783.99, 1046.5] : kind === 'tap' ? [988] : [784, 1175]
    const gap = kind === 'done' ? 0.11 : 0.08
    notes.forEach((f, i) => {
      const t = ctx.currentTime + i * gap
      const o = ctx.createOscillator(), g = ctx.createGain()
      o.type = 'sine'; o.frequency.value = f
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.08, t + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28)
      o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.3)
    })
  }, [])
  return { unlock, play }
}

const VOICE_RANK = [/premium/i, /enhanced|ปรับปรุง/i, /neural|natural/i, /narisa/i, /google/i, /kanya/i]
const rankVoice = (v: SpeechSynthesisVoice) => { const i = VOICE_RANK.findIndex((r) => r.test(v.name)); return i < 0 ? 99 : i }

function useThaiSpeech() {
  const [enabled, setEnabled] = useState(true)
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  const [voiceName, setVoiceName] = useState('')
  const [style, setStyleState] = useState<VoiceStyle>('bright')
  const [supported, setSupported] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const chimes = useChimes()
  useEffect(() => {
    try {
      if (localStorage.getItem('sangwat-help-sound') === 'off') setEnabled(false)
      const st = localStorage.getItem('sangwat-help-style') as VoiceStyle | null
      if (st && st in STYLES) setStyleState(st)
      setVoiceName(localStorage.getItem('sangwat-help-voice') || '')
    } catch {}
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
    setSupported(true)
    const load = () => setVoices(window.speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().replace('_', '-').startsWith('th')).sort((a, b) => rankVoice(a) - rankVoice(b)))
    load()
    window.speechSynthesis.addEventListener?.('voiceschanged', load)
    return () => window.speechSynthesis.removeEventListener?.('voiceschanged', load)
  }, [])
  const voice = voices.find((v) => v.name === voiceName) ?? voices[0] ?? null
  const stop = useCallback(() => { try { window.speechSynthesis?.cancel() } catch {}; setSpeaking(false) }, [])
  const speak = useCallback((text: string) => {
    if (!enabled || !supported) return
    try {
      window.speechSynthesis.cancel()
      const u = new SpeechSynthesisUtterance(text)
      u.lang = 'th-TH'
      if (voice) u.voice = voice
      u.rate = STYLES[style].rate
      u.pitch = STYLES[style].pitch
      u.onstart = () => setSpeaking(true)
      u.onend = () => setSpeaking(false)
      u.onerror = () => setSpeaking(false)
      window.speechSynthesis.speak(u)
    } catch {}
  }, [enabled, supported, voice, style])
  /** iPhone only allows sound that starts from a tap: call this inside click handlers */
  const prime = useCallback(() => {
    chimes.unlock()
    if (!enabled || !supported) return
    try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; u.lang = 'th-TH'; window.speechSynthesis.speak(u) } catch {}
  }, [enabled, supported, chimes])
  const chime = useCallback((kind: 'step' | 'done' | 'tap') => { if (enabled) chimes.play(kind) }, [enabled, chimes])
  const toggle = useCallback(() => {
    setEnabled((e) => {
      const next = !e
      try { localStorage.setItem('sangwat-help-sound', next ? 'on' : 'off') } catch {}
      if (!next) { try { window.speechSynthesis?.cancel() } catch {} }
      return next
    })
  }, [])
  const setStyle = useCallback((st: VoiceStyle) => { setStyleState(st); try { localStorage.setItem('sangwat-help-style', st) } catch {} }, [])
  const chooseVoice = useCallback((name: string) => { setVoiceName(name); try { localStorage.setItem('sangwat-help-voice', name) } catch {} }, [])
  return { enabled, toggle, speak, stop, prime, chime, supported, speaking, hasThai: voices.length > 0, voices, voice, chooseVoice, style, setStyle }
}

// ---------------------------------------------------------------- component

export function HelpCenter({ tab, setTab, manualUrl }: { tab: Tab; setTab: (t: Tab) => void; manualUrl: string }) {
  const [open, setOpen] = useState(false)
  const [tour, setTour] = useState<{ topic: Topic; index: number } | null>(null)
  const [rect, setRect] = useState<DOMRect | null>(null)
  const [missing, setMissing] = useState(false)
  const speech = useThaiSpeech()
  const targetRef = useRef<Element | null>(null)

  // topics mainly about the current page first, then the rest
  const [hereTopics, otherTopics] = useMemo(() => [TOPICS.filter((t) => t.tabs[0] === tab), TOPICS.filter((t) => t.tabs[0] !== tab)], [tab])
  const step = tour ? tour.topic.steps[tour.index] : null
  const isLast = !!tour && tour.index === tour.topic.steps.length - 1

  const start = (topic: Topic) => { speech.prime(); setOpen(false); setTour({ topic, index: 0 }) }
  const close = useCallback(() => { speech.stop(); setTour(null); setRect(null); targetRef.current = null }, [speech])
  const go = useCallback((delta: number) => {
    setTour((t) => {
      if (!t) return t
      const index = t.index + delta
      if (index < 0) return t
      if (index >= t.topic.steps.length) { speech.stop(); return null }
      return { ...t, index }
    })
  }, [speech])

  // switch page, find the element (it may appear a moment later, e.g. a dialog), speak
  useEffect(() => {
    if (!step) return
    if (step.tab && step.tab !== tab) setTab(step.tab)
    setMissing(false)
    setRect(null)
    targetRef.current = null
    let cancelled = false
    let tries = 0
    const find = () => {
      if (cancelled) return
      const el = step.sel ? document.querySelectorAll(step.sel)[step.nth ?? 0] : null
      if (el) {
        targetRef.current = el
        el.scrollIntoView({ block: 'center', behavior: 'smooth' })
        setTimeout(() => !cancelled && setRect(el.getBoundingClientRect()), 350)
        speech.chime('step')
        speech.speak(narrate(tour!.topic, tour!.index, step.text, { waitClick: step.waitClick }))
      } else if (step.sel && tries++ < 15) {
        setTimeout(find, 200)
      } else {
        if (step.sel) setMissing(true)
        speech.chime('step')
        speech.speak(narrate(tour!.topic, tour!.index, step.sel && step.missing ? step.missing : step.text, { missing: !!(step.sel && step.missing) }))
      }
    }
    const t = setTimeout(find, step.tab && step.tab !== tab ? 300 : 60)
    return () => { cancelled = true; clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tour])

  // keep the highlight on the element while the page scrolls / resizes
  useEffect(() => {
    if (!tour) return
    let raf = 0
    const loop = () => {
      const el = targetRef.current
      if (el && el.isConnected) {
        const r = el.getBoundingClientRect()
        setRect((old) => (old && Math.abs(old.top - r.top) < 0.5 && Math.abs(old.left - r.left) < 0.5 && Math.abs(old.width - r.width) < 0.5 && Math.abs(old.height - r.height) < 0.5 ? old : r))
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [tour])

  // "press the highlighted button" steps continue by themselves once it is pressed
  useEffect(() => {
    if (!step?.waitClick || !step.sel) return
    const onClick = (e: MouseEvent) => {
      const el = targetRef.current
      if (el && e.target instanceof Node && el.contains(e.target)) { speech.chime('tap'); setTimeout(() => go(1), 250) }
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [step, go, speech.chime])

  useEffect(() => { if (!tour) return; const k = (e: KeyboardEvent) => e.key === 'Escape' && close(); document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k) }, [tour, close])

  // tooltip sits at the bottom of the screen, or at the top when the highlight is low on the screen
  const dockTop = !!rect && rect.top + rect.height / 2 > window.innerHeight * 0.55
  const pad = 6

  return (
    <>
      {!tour && (
        <button className="help-fab tour-ui" aria-label="ช่วยเหลือ วิธีใช้งาน" onClick={() => setOpen((o) => !o)}>
          {open ? <X size={22} /> : <HelpCircle size={24} />}
          {!open && <span>วิธีใช้</span>}
        </button>
      )}

      {open && !tour && (
        <div className="help-panel tour-ui" role="dialog" aria-label="ช่วยเหลือ">
          <div className="help-head">
            <div><b>ต้องการให้ช่วยเรื่องอะไร?</b><small>เลือกหัวข้อ ระบบจะพาไปกดทีละขั้น พร้อมเสียงอธิบาย</small></div>
            <button className="help-sound" onClick={speech.toggle} aria-label={speech.enabled ? 'ปิดเสียง' : 'เปิดเสียง'} title={speech.enabled ? 'ปิดเสียง' : 'เปิดเสียง'}>
              {speech.enabled ? <Volume2 size={18} /> : <VolumeX size={18} />}
            </button>
          </div>
          {speech.enabled && speech.supported && (
            <div className="voice-box">
              <span className="guide-face small" aria-hidden>🌾</span>
              <div className="voice-main">
                <b>เสียงแนะนำ: {GUIDE_NAME}</b>
                <div className="voice-styles">
                  {(Object.keys(STYLES) as VoiceStyle[]).map((k) => (
                    <button key={k} className={speech.style === k ? 'active' : ''} onClick={() => speech.setStyle(k)}>{STYLES[k].label}</button>
                  ))}
                </div>
                {speech.voices.length > 1 && (
                  <select value={speech.voice?.name ?? ''} onChange={(e) => speech.chooseVoice(e.target.value)} aria-label="เลือกเสียง">
                    {speech.voices.map((v) => <option key={v.name} value={v.name}>{v.name}</option>)}
                  </select>
                )}
              </div>
              <button className="voice-test" onClick={() => { speech.prime(); speech.chime('step'); speech.speak(`สวัสดีค่ะ ${GUIDE_NAME}เองนะคะ เลือกหัวข้อที่อยากรู้ได้เลย เดี๋ยวพาไปทีละขั้นค่ะ`) }}><Play size={14} /> ลองฟัง</button>
            </div>
          )}
          {speech.enabled && speech.supported && !speech.hasThai && (
            <p className="help-note">เครื่องนี้อาจไม่มีเสียงภาษาไทย ถ้าไม่ได้ยินเสียง ให้อ่านข้อความบนจอแทน</p>
          )}
          {[['สำหรับหน้านี้', hereTopics, 'here'], ['หัวข้ออื่น', otherTopics, '']].map(([label, list, cls]) => (list as Topic[]).length > 0 && (
            <div key={label as string}>
              <div className="help-group">{label as string}</div>
              <div className="help-list">
                {(list as Topic[]).map((t) => (
                  <button key={t.id} className={cls as string} onClick={() => start(t)}>
                    <span className="help-icon">{t.icon}</span>
                    <span><b>{t.title}</b><small>{t.desc}</small></span>
                    <Play size={15} />
                  </button>
                ))}
              </div>
            </div>
          ))}
          <a className="help-manual" href={manualUrl} target="_blank" rel="noreferrer"><BookOpen size={16} /> เปิดคู่มือฉบับเต็ม (PDF)</a>
        </div>
      )}

      {tour && step && (
        <>
          {rect && !missing ? (
            <div className="tour-spot" style={{ top: rect.top - pad, left: rect.left - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 }} />
          ) : (
            <div className="tour-dim" />
          )}
          <div className={`tour-card tour-ui ${dockTop ? 'top' : 'bottom'}`} role="dialog" aria-live="polite">
            <div className="tour-top">
              <div className={`guide ${speech.speaking ? 'talking' : ''}`}>
                <span className="guide-face" aria-hidden>🌾</span>
                <span><b>{GUIDE_NAME}</b><small>{tour.topic.title} · ขั้นที่ {tour.index + 1}/{tour.topic.steps.length}</small></span>
                {speech.speaking && <span className="guide-wave" aria-hidden><i /><i /><i /><i /></span>}
              </div>
              <div>
                <button onClick={() => { speech.prime(); speech.speak(narrate(tour.topic, tour.index, missing && step.missing ? step.missing : step.text, { missing: missing && !!step.missing, waitClick: step.waitClick })) }} aria-label="ฟังอีกครั้ง" title="ฟังอีกครั้ง" disabled={!speech.enabled}><Volume2 size={16} /></button>
                <button onClick={speech.toggle} aria-label={speech.enabled ? 'ปิดเสียง' : 'เปิดเสียง'} title={speech.enabled ? 'ปิดเสียง' : 'เปิดเสียง'}>{speech.enabled ? <VolumeX size={16} /> : <Volume2 size={16} />}</button>
                <button onClick={close} aria-label="ปิดคำแนะนำ"><X size={16} /></button>
              </div>
            </div>
            <b className="tour-title">{step.title}</b>
            <p>{missing && step.missing ? step.missing : step.text}</p>
            {step.waitClick && !missing && <p className="tour-hint">👆 กดที่ปุ่มที่มีกรอบกระพริบ แล้วระบบจะพาไปขั้นต่อไปเอง</p>}
            <div className="tour-progress"><i style={{ width: `${((tour.index + 1) / tour.topic.steps.length) * 100}%` }} /></div>
            <div className="tour-actions">
              <button className="secondary" onClick={() => { speech.prime(); go(-1) }} disabled={tour.index === 0}><ChevronLeft size={16} /> ย้อนกลับ</button>
              {isLast
                ? <button className="primary" onClick={() => { speech.chime('done'); close() }}>เข้าใจแล้ว ✓</button>
                : <button className={step.waitClick && !missing ? 'secondary' : 'primary'} onClick={() => { speech.prime(); go(1) }}>{step.waitClick && !missing ? 'ข้าม' : 'ถัดไป'} <ChevronRight size={16} /></button>}
            </div>
          </div>
        </>
      )}
    </>
  )
}
