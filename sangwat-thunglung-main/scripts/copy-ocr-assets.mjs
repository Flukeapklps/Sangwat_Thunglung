// Copies the bill-reading (OCR) engine and its Thai/English language data into public/ocr,
// so the website serves them itself: no outside service, works the same on every phone.
import { copyFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const pkgDir = (name, from) => dirname((from ? createRequire(from) : require).resolve(`${name}/package.json`))
const out = join(process.cwd(), 'public', 'ocr')
mkdirSync(join(out, 'core'), { recursive: true })
mkdirSync(join(out, 'lang'), { recursive: true })

const tess = pkgDir('tesseract.js')
copyFileSync(join(tess, 'dist', 'worker.min.js'), join(out, 'worker.min.js'))
const core = pkgDir('tesseract.js-core', join(tess, 'package.json'))
for (const f of ['tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-relaxedsimd-lstm.wasm.js']) {
  copyFileSync(join(core, f), join(out, 'core', f))
}
for (const lang of ['tha', 'eng']) {
  copyFileSync(join(pkgDir(`@tesseract.js-data/${lang}`), '4.0.0_best_int', `${lang}.traineddata.gz`), join(out, 'lang', `${lang}.traineddata.gz`))
}
console.log('OCR files copied to public/ocr')
