// Copies the bill-reading (OCR) engine and its Thai/English language data into public/ocr,
// so the website serves them itself: no outside service, works the same on every phone.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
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

// handwriting reader runtime (ONNX Runtime Web): loaded by public/hw/handwriting-worker.mjs
const ortDist = join(process.cwd(), 'node_modules', 'onnxruntime-web', 'dist')
mkdirSync(join(process.cwd(), 'public', 'hw', 'ort'), { recursive: true })
for (const f of ['ort.wasm.min.mjs', 'ort.webgpu.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']) {
  copyFileSync(join(ortDist, f), join(process.cwd(), 'public', 'hw', 'ort', f))
}
console.log('Handwriting runtime copied to public/hw/ort')

// build id: the open page compares it with public/version.json to notice a newer deploy (phones keep old tabs for days)
const buildId = (process.env.GITHUB_SHA || '').slice(0, 7) + '-' + Date.now().toString(36)
writeFileSync(join(process.cwd(), 'public', 'version.json'), JSON.stringify({ id: buildId }))
console.log('Build id', buildId)
