// Self-check for the overlay: starts it with Electron, drives it over stdin, and compares real desktop
// screenshots (gui.ps1 shot) before and after each step. Run from the clone root: node window/overlay/check.mjs
// Touches no live voice or orch. Clicks nothing: the target is a harmless spot on the desktop.
import { spawn, execFileSync } from 'node:child_process'
import { readFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '..', '..')
const electron = join(here, '..', 'node_modules', 'electron', 'dist', 'electron.exe')
const gui = join(repo, 'gui.ps1')
const out = join(tmpdir(), 'jarvis-overlay-check')
mkdirSync(out, { recursive: true })
const TARGET = { x: 800, y: 380, w: 320, h: 90 } // physical px, an empty patch of the primary desktop

const events = []
const child = spawn(electron, [here], { windowsHide: true })
let buf = ''
child.stdout.on('data', (d) => {
  buf += d
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim()
    buf = buf.slice(i + 1)
    if (line) { try { events.push(JSON.parse(line)) } catch { events.push({ raw: line }) } }
  }
})
let stderr = ''
child.stderr.on('data', (d) => { stderr += d })
const exited = new Promise((r) => child.on('exit', (code) => r(code)))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const send = (msg) => child.stdin.write(JSON.stringify(msg) + '\n')
async function waitFor(pred, from = 0, ms = 15000) {
  const t = Date.now()
  while (Date.now() - t < ms) {
    const e = events.slice(from).find(pred)
    if (e) return e
    await sleep(50)
  }
  throw new Error('timed out waiting for an event')
}

// Minimal PNG decoder for the 8-bit RGB or RGBA files that System.Drawing writes. Returns { w, h, px, bpp }.
function decodePng(file) {
  const buf = readFileSync(file)
  let p = 8, w = 0, h = 0, type = 0
  const idat = []
  while (p < buf.length) {
    const len = buf.readUInt32BE(p)
    const kind = buf.toString('ascii', p + 4, p + 8)
    const data = buf.subarray(p + 8, p + 8 + len)
    if (kind === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4); type = data[9]
      if (data[8] !== 8 || (type !== 2 && type !== 6) || data[12] !== 0) throw new Error(`unsupported PNG ${file}`)
    } else if (kind === 'IDAT') idat.push(data)
    p += 12 + len
  }
  const bpp = type === 6 ? 4 : 3
  const raw = inflateSync(Buffer.concat(idat))
  const stride = w * bpp
  const px = Buffer.alloc(h * stride)
  const paeth = (a, b, c) => {
    const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c)
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
  }
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    const dst = px.subarray(y * stride, (y + 1) * stride)
    const prev = y ? px.subarray((y - 1) * stride, y * stride) : null
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? dst[i - bpp] : 0
      const b = prev ? prev[i] : 0
      const c = prev && i >= bpp ? prev[i - bpp] : 0
      let v = src[i]
      if (f === 1) v += a
      else if (f === 2) v += b
      else if (f === 3) v += (a + b) >> 1
      else if (f === 4) v += paeth(a, b, c)
      dst[i] = v & 255
    }
  }
  return { w, h, px, bpp }
}

// Pixels whose colour moved by more than a little between two screenshots, inside a rect (screen px).
function changed(a, b, r) {
  const x0 = Math.max(0, Math.floor(r.x)), y0 = Math.max(0, Math.floor(r.y))
  const x1 = Math.min(a.w, b.w, Math.ceil(r.x + r.w)), y1 = Math.min(a.h, b.h, Math.ceil(r.y + r.h))
  let n = 0
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * a.w + x) * a.bpp, j = (y * b.w + x) * b.bpp
      if (Math.abs(a.px[i] - b.px[j]) + Math.abs(a.px[i + 1] - b.px[j + 1]) + Math.abs(a.px[i + 2] - b.px[j + 2]) > 40) n++
    }
  }
  return n
}
const whole = (img) => ({ x: 0, y: 0, w: img.w, h: img.h })
const around = (t, pad) => ({ x: t.x - pad, y: t.y - pad, w: t.w + pad * 2, h: t.h + pad * 2 })

// The desktop with the overlay on top, as a screenshot in physical px.
function shot(name) {
  execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', gui, 'shot', join(out, name)], { windowsHide: true })
  return decodePng(join(out, name))
}

let failed = 0
function check(name, ok, detail = '') {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
}

try {
  await waitFor((e) => e.ev === 'ready', 0, 30000)
  check('ready event after load', true)

  const base = shot('0-base.png')

  // Full guidance: Knot in a corner, strand unwinds to the target, box and ring, bubble.
  send({ show: { ...TARGET, text: 'Click Save to keep your file.', kicker: 'step 1', ring: false } })
  await sleep(2500)
  const full = shot('1-full.png')
  const fullTotal = changed(base, full, whole(full))
  const fullNear = changed(base, full, around(TARGET, 40))
  check('full: Knot, strand, box and bubble drawn', fullTotal > 3000 && fullNear > 300,
    `${fullTotal} px changed, ${fullNear} near target`)

  // The chip after a session: Skip is the default and comes on its own after 12 s.
  const askFrom = events.length
  const askAt = Date.now()
  send({ ask: 'Remember this for next time?' })
  await sleep(800)
  const ask = shot('2-ask.png')
  check('ask: chip drawn', changed(full, ask, whole(ask)) > 300)
  await waitFor((e) => e.ev === 'skip', askFrom, 15000)
  const after = Date.now() - askAt
  check('ask: auto-Skip after about 12 s', after >= 11500 && after <= 13500, `${after} ms`)

  // Repeat visit: box and ring only, dimmer, no Knot and no strand.
  send({ show: { ...TARGET, text: 'Save is on the right.', ring: true } })
  await sleep(1500)
  const ring = shot('3-ring.png')
  const ringTotal = changed(base, ring, whole(ring))
  check('ring: box and caption only', changed(base, ring, around(TARGET, 40)) > 300 && ringTotal < fullTotal / 2,
    `${ringTotal} px changed vs ${fullTotal} full`)

  // Hide: the thread rewinds, then nothing is drawn and the process stays alive.
  send({ hide: true })
  await sleep(1500)
  const gone = shot('4-hidden.png')
  const leftover = changed(base, gone, whole(gone))
  check('hide: nothing left on screen', leftover < fullTotal / 10, `${leftover} px changed`)

  send({ quit: true })
  const code = await Promise.race([exited, sleep(10000).then(() => 'timeout')])
  check('exits 0 after quit', code === 0, `exit ${code}`)
} catch (err) {
  failed++
  console.log(`FAIL ${err.message}`)
} finally {
  if (child.exitCode === null && child.signalCode === null) child.kill()
  if (stderr.trim()) console.log(`stderr: ${stderr.trim().slice(0, 800)}`)
  console.log(`screenshots in ${out}`)
  console.log(failed ? `${failed} FAILED` : 'ALL PASS')
  process.exitCode = failed ? 1 : 0
}
