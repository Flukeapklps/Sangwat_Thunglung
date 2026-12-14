// Thai handwriting reader: runs the handwriting model (ONNX, TrOCR-style: image encoder + text decoder)
// inside this background worker, so the page never freezes while it reads.
// Everything happens in the browser: the model files come from this website and are kept in the browser's cache.
//
// messages in : {type:'load', modelBase, ortBase, prefer:'auto'|'wasm'}
//               {type:'read', id, images:[Float32Array 3x384x384 ...]}
// messages out: {type:'progress', loaded, total, stage}
//               {type:'ready', ep, fromCache}
//               {type:'line', id, index, text}
//               {type:'done', id, texts}
//               {type:'error', id?, code, detail}

let ort = null, enc = null, dec = null, V = null, ep = 'wasm', special = null

const post = (m) => self.postMessage(m)
class HwError extends Error { constructor(code, detail) { super(detail); this.code = code } }

function classify(e) {
  if (e instanceof HwError) return e
  const s = String((e && (e.stack || e.message)) || e)
  if (/memory|allocat|RangeError|Array buffer allocation/i.test(s)) return new HwError('memory', s)
  if (/fetch|network|Load failed|NetworkError|ERR_/i.test(s)) return new HwError('network', s)
  if (/WebAssembly|wasm|no available backend/i.test(s)) return new HwError('browser', s)
  return new HwError('engine', s)
}

// ------------------------------------------------------------------ model files (downloaded once, then cached)

const CACHE_PREFIX = 'sangwat-hw-'

async function openCache(version) {
  try {
    if (!self.caches) return null
    // drop files of older model versions
    for (const k of await caches.keys()) if (k.startsWith(CACHE_PREFIX) && k !== CACHE_PREFIX + version) await caches.delete(k)
    return await caches.open(CACHE_PREFIX + version)
  } catch { return null }
}

async function fetchParts(base, parts, cache, onBytes) {
  const out = []
  let fromCache = true
  for (const p of parts) {
    const url = new URL(p, base).href
    let buf = null
    try { const hit = cache && (await cache.match(url)); if (hit) buf = await hit.arrayBuffer() } catch {}
    if (buf) { onBytes(buf.byteLength); out.push(buf); continue }
    fromCache = false
    let res
    try { res = await fetch(url, { cache: 'no-cache' }) } catch (e) { throw new HwError('network', `${url}: ${e}`) }
    if (!res.ok) throw new HwError(res.status === 404 ? 'missing' : 'network', `${url}: HTTP ${res.status}`)
    const chunks = []
    let got = 0
    const reader = res.body.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(value); got += value.byteLength; onBytes(value.byteLength)
      }
    } catch (e) { throw new HwError('network', `${url}: download stopped after ${got} bytes: ${e}`) }
    const whole = new Uint8Array(got)
    let o = 0
    for (const c of chunks) { whole.set(c, o); o += c.byteLength }
    buf = whole.buffer
    try { await cache?.put(url, new Response(buf.slice(0), { headers: { 'content-type': 'application/octet-stream' } })) } catch {}
    out.push(buf)
  }
  const total = out.reduce((s, b) => s + b.byteLength, 0)
  const joined = new Uint8Array(total)
  let o = 0
  for (const b of out) { joined.set(new Uint8Array(b), o); o += b.byteLength }
  return { bytes: joined, fromCache }
}

async function sha256(bytes) {
  if (!self.crypto?.subtle) return null
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return [...h].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// ------------------------------------------------------------------ runtime + sessions

async function makeSessions(encBytes, decBytes, provider) {
  const opts = { executionProviders: [provider], graphOptimizationLevel: 'all' }
  const e = await ort.InferenceSession.create(encBytes, opts)
  const d = await ort.InferenceSession.create(decBytes, opts)
  return [e, d]
}

/** same fixed input as the reference computed when the model was converted: proves this device computes it right */
async function selfTest(e, d) {
  const t = V.meta.selftest
  if (!t) return true
  const S = V.meta.image_size, n = 3 * S * S, x = new Float32Array(n)
  for (let i = 0; i < n; i++) x[i] = ((i * 7919) % 255) / 127.5 - 1
  const { hidden } = await e.run({ pixel_values: new ort.Tensor('float32', x, [1, 3, S, S]) })
  const h = hidden.data
  for (let k = 0; k < t.idx.length; k++) if (Math.abs(h[t.idx[k]] - t.hidden[k]) > 0.05 + Math.abs(t.hidden[k]) * 0.05) return false
  const { logits } = await d.run({ input_ids: new ort.Tensor('int64', BigInt64Array.from([BigInt(V.meta.start)]), [1, 1]), encoder_hidden_states: hidden })
  let best = 0
  for (let i = 1; i < logits.data.length; i++) if (logits.data[i] > logits.data[best]) best = i
  return best === t.argmax && Math.abs(logits.data[best] - t.top) < 0.25
}

async function load({ modelBase, ortBase, prefer }) {
  if (typeof WebAssembly !== 'object') throw new HwError('browser', 'WebAssembly is not available')
  const manifest = await (await fetch(new URL('model.json', modelBase), { cache: 'no-cache' }).catch((e) => { throw new HwError('network', String(e)) })).json()
  V = await (await fetch(new URL(manifest.vocab + '?v=' + manifest.version, modelBase))).json()
  special = new Set(V.meta.special)
  const cache = await openCache(manifest.version)
  const total = manifest.encoder.bytes + manifest.decoder.bytes
  let loaded = 0
  const onBytes = (b) => { loaded += b; post({ type: 'progress', stage: 'download', loaded, total }) }
  const encF = await fetchParts(modelBase, manifest.encoder.parts, cache, onBytes)
  const decF = await fetchParts(modelBase, manifest.decoder.parts, cache, onBytes)
  post({ type: 'progress', stage: 'check', loaded, total })
  for (const [f, m] of [[encF, manifest.encoder], [decF, manifest.decoder]]) {
    const h = await sha256(f.bytes)
    if (h && h !== m.sha256) {
      try { await caches.delete(CACHE_PREFIX + manifest.version) } catch {}
      throw new HwError('corrupt-model', `checksum mismatch ${h} != ${m.sha256}`)
    }
  }
  post({ type: 'progress', stage: 'start', loaded, total })

  // a graphics chip (WebGPU) reads much faster; it is used only if it gives the same answer as the reference
  if (prefer !== 'wasm' && self.navigator?.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter()
      if (adapter) {
        ort = await import(new URL('ort.webgpu.min.mjs', ortBase).href)
        ort.env.wasm.wasmPaths = ortBase
        ort.env.wasm.numThreads = 1
        const [e, d] = await makeSessions(encF.bytes, decF.bytes, 'webgpu')
        if (await selfTest(e, d)) { enc = e; dec = d; ep = 'webgpu' }
        else { await e.release(); await d.release(); console.warn('[handwriting] WebGPU self-test mismatch: using WASM') }
      }
    } catch (e) { console.warn('[handwriting] WebGPU not usable, using WASM:', e) }
  }
  if (!enc) {
    ort = await import(new URL('ort.wasm.min.mjs', ortBase).href)
    ort.env.wasm.wasmPaths = ortBase
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1
    ;[enc, dec] = await makeSessions(encF.bytes, decF.bytes, 'wasm')
    ep = 'wasm'
  }
  post({ type: 'ready', ep, fromCache: encF.fromCache && decF.fromCache })
}

// ------------------------------------------------------------------ reading: image -> text (greedy decoding)

async function readOne(pixels, maxLen = 64) {
  const S = V.meta.image_size
  const { hidden } = await enc.run({ pixel_values: new ort.Tensor('float32', pixels, [1, 3, S, S]) })
  const ids = [V.meta.start]
  for (let s = 0; s < maxLen; s++) {
    const input = new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length])
    const { logits } = await dec.run({ input_ids: input, encoder_hidden_states: hidden })
    const L = logits.data
    let best = 0
    for (let i = 1; i < L.length; i++) if (L[i] > L[best]) best = i
    if (best === V.meta.eos) break
    ids.push(best)
    // the same piece over and over: the model is stuck, stop
    if (ids.length > 8 && ids.slice(-4).every((v) => v === best)) break
  }
  return ids.slice(1).filter((i) => !special.has(i)).map((i) => V.vocab[i]).join('').replace(/▁/g, ' ').replace(/\s+/g, ' ').trim()
}

let loading = null
self.onmessage = async ({ data: m }) => {
  if (m.type === 'load') {
    loading ??= load(m)
    try { await loading } catch (e) { loading = null; const err = classify(e); post({ type: 'error', code: err.code, detail: String(err.message) }) }
    return
  }
  if (m.type === 'read') {
    try {
      if (!enc) throw new HwError('engine', 'model not loaded')
      const texts = []
      for (let i = 0; i < m.images.length; i++) {
        texts.push(await readOne(m.images[i]))
        post({ type: 'line', id: m.id, index: i, text: texts[i] })
      }
      post({ type: 'done', id: m.id, texts, ep })
    } catch (e) { const err = classify(e); post({ type: 'error', id: m.id, code: err.code, detail: String(err.message) }) }
  }
}
