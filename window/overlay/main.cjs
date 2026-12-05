// Ported from Nus Companion (https://github.com/potlakai/nus-desktop, companion/index.js createOverlayWindow), MIT License, Copyright (c) 2026 Pranav Desu.
// The guide overlay: one click-through window over the display that holds the target. It runs as its own
// Electron app, so its single-instance lock never meets the Jarvis window's. Driven by JSON lines on stdin
// (see check.mjs for the full protocol); answers with JSON lines on stdout.
const { app, BrowserWindow, screen, globalShortcut, ipcMain } = require('electron')
const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')
const net = require('net')

const out = (obj) => { try { fs.writeSync(1, JSON.stringify(obj) + '\n') } catch {} }

// Windows reports physical pixels to the UI Automation and mouse side; Electron wants DIPs.
// Other platforms already agree, so the conversion is skipped there.
const winOnly = process.platform === 'win32'
const rectToDip = (r) => (winOnly && screen.screenToDipRect ? screen.screenToDipRect(null, r) : r)
const pointToDip = (p) => (winOnly && screen.screenToDipPoint ? screen.screenToDipPoint(p) : p)

let win = null
let watcher = null
let origin = { x: 0, y: 0 }     // display origin in DIPs; the window covers that display
let shown = false
let buttons = []                // clickable rects the page reports, window-local DIPs
let ignoring = null             // last setIgnoreMouseEvents state, so we only change it on a flip
let escOn = false

function send(name, data) { if (win && !win.isDestroyed()) win.webContents.send('overlay:cmd', name, data) }

function hitsButton(p) {
  return buttons.some((r) => p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h)
}

// Escape goes to us only while something is shown: holding it globally otherwise would steal it from every app.
function setEscape(on) {
  if (on && !escOn) escOn = globalShortcut.register('Escape', () => out({ ev: 'esc' }))
  if (!on && escOn) { globalShortcut.unregister('Escape'); escOn = false }
}

// Move the window to the display that holds the target; return the target in window-local DIPs.
function place(show) {
  const dip = rectToDip({ x: show.x, y: show.y, width: show.w, height: show.h })
  const b = screen.getDisplayMatching(dip).bounds
  const cur = win.getBounds()
  if (cur.x !== b.x || cur.y !== b.y || cur.width !== b.width || cur.height !== b.height) win.setBounds(b)
  origin = { x: b.x, y: b.y }
  return { x: dip.x - b.x, y: dip.y - b.y, w: dip.width, h: dip.height }
}

function onShow(show) {
  const rect = place(show)
  shown = true
  setEscape(true)
  win.showInactive()
  send('show', { rect, text: show.text || '', kicker: show.kicker || '', ring: !!show.ring, next: !!show.next })
}

function onAsk(text) {
  shown = true
  setEscape(true)
  win.showInactive()
  send('ask', { text })
}

function onHide() {
  shown = false
  buttons = []
  setEscape(false)
  send('hide')
}

// A click on Keep, Skip or Next is the user answering, not pointing: the page already sent that event,
// so the watcher's copy of the same click is dropped here. Every other click is reported as it is.
function onClick(x, y) {
  const p = pointToDip({ x, y })
  if (shown && hitsButton({ x: p.x - origin.x, y: p.y - origin.y })) return
  out({ ev: 'click', x, y })
}

function dispatch(msg) {
  if (msg.show) return onShow(msg.show)
  if (msg.ask) return onAsk(String(msg.ask))
  if (msg.hide) return onHide()
  if (msg.quit) return quit()
}

// Exit now: the watcher goes with us. A pending stdin read would hold a plain exit, so the socket is dropped first.
function quit() {
  if (watcher) watcher.kill()
  globalShortcut.unregisterAll()
  app.exit(0)
}

function createWindow() {
  win = new BrowserWindow({
    width: 800, height: 600, show: false, frame: false, transparent: true, hasShadow: false,
    resizable: false, movable: false, skipTaskbar: true, alwaysOnTop: true, fullscreenable: false,
    focusable: false, // never takes the keyboard
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  win.setContentProtection(false)
  win.setAlwaysOnTop(true)
  win.setIgnoreMouseEvents(true, { forward: true })
  ignoring = true
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('did-finish-load', () => out({ ev: 'ready' }))
  win.loadFile(path.join(__dirname, 'index.html'))
  win.showInactive()

  // Windows can drop topmost after a fullscreen app takes the front; put it back, not every tick.
  setInterval(() => { if (!win.isDestroyed() && !win.isAlwaysOnTop()) win.setAlwaysOnTop(true) }, 2000)

  // Click-through, except over a button. Polled, since forwarded mouse moves are unreliable while click-through.
  setInterval(() => {
    if (win.isDestroyed()) return
    const c = screen.getCursorScreenPoint()
    const want = !(shown && hitsButton({ x: c.x - origin.x, y: c.y - origin.y }))
    if (want === ignoring) return
    ignoring = want
    if (want) win.setIgnoreMouseEvents(true, { forward: true })
    else win.setIgnoreMouseEvents(false)
  }, 120)
}

// Left clicks anywhere, from the same watcher the Jarvis GUI uses (gui.ps1 watch, repo root two folders up).
function startWatcher() {
  const script = path.resolve(__dirname, '..', '..', 'gui.ps1')
  watcher = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, 'watch'], { windowsHide: true })
  let buf = ''
  watcher.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const m = /^click (-?\d+) (-?\d+)$/.exec(buf.slice(0, i).trim())
      buf = buf.slice(i + 1)
      if (m) onClick(Number(m[1]), Number(m[2]))
    }
  })
}

// The voice process owns our stdin: when it goes away, so do we. Electron's process.stdin reports end at once
// on Windows, so a raw socket on fd 0 reads the pipe instead.
const stdin = new net.Socket({ fd: 0, readable: true, writable: false })
stdin.setEncoding('utf8')
let inBuf = ''
stdin.on('data', (d) => {
  inBuf += d
  let i
  while ((i = inBuf.indexOf('\n')) >= 0) {
    const line = inBuf.slice(0, i)
    inBuf = inBuf.slice(i + 1)
    try { dispatch(JSON.parse(line)) } catch {}
  }
})
stdin.on('end', quit)
stdin.on('error', quit)

// The page's Keep, Skip and Next clicks, and its list of clickable rects (for click-through).
ipcMain.on('overlay:ev', (_e, msg) => {
  if (msg.ev === 'rects') buttons = Array.isArray(msg.list) ? msg.list : []
  else if (msg.ev === 'keep' || msg.ev === 'skip' || msg.ev === 'next') out({ ev: msg.ev })
})

app.whenReady().then(() => { createWindow(); startWatcher() })
