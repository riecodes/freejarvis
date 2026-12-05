// "Show me how to ...": an on-screen guide, after the Nus Companion (github.com/potlakai/nus-desktop, MIT). The Knot
// in window/overlay lassos the one control to use next and the voice says why; a click on it moves to the next step.
// Targets come from Windows UI Automation (gui.ps1 controls), picked by the local model from that list: no screenshot,
// no cloud model. At the end, Keep saves the walkthrough: next time each step shows only a ring, found by name with no
// model call, and "do <goal>" presses the same controls by itself (local.mjs saved steps).
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { clean, gui, ollama, saveSteps } from './local.mjs'

const HERE = fileURLToPath(new URL('.', import.meta.url))
export const WALKS_FILE = process.env.GUIDE_WALKS || join(HERE, 'tmp', 'walkthroughs.json')
const MAX_STEPS = 12, SETTLE_MS = 450, STEP_WAIT_MS = 90_000

// Not "how do I ...": that is as often a question for the orch ("how do I deploy dentease").
export const GOAL = /^(?:show me how(?: to| do i)?|show me where|guide me(?: through| to)?|walk me through)\s+(.+)$/i
export const goalOf = text => clean(text).match(GOAL)?.[1]?.replace(/[?.!]+$/, '').trim() ?? ''

// gui.ps1 controls: "In <title>:" then "Type | Name | x,y,w,h". A name may hold " | ", so the ends are split off.
export function parseControls(out) {
  const [head, ...rows] = out.split(/\r?\n/)
  const controls = rows.flatMap(row => {
    const a = row.indexOf(' | '), b = row.lastIndexOf(' | ')
    if (a < 0 || b <= a) return []
    const [x, y, w, h] = row.slice(b + 3).split(',').map(Number)
    return w > 0 && h > 0 ? [{ type: row.slice(0, a), name: row.slice(a + 3, b), x, y, w, h }] : []
  })
  return { window: head.replace(/^In (.*):$/, '$1'), controls }
}
// The app part of a title ("notes.txt - Notepad" is Notepad), so a walkthrough fits any file open in it.
export const appOf = title => title.split(/ [-\u2013\u2014] /).at(-1).trim().toLowerCase()
const keyOf = (title, goal) => `${appOf(title)}::${goal.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`
// Nus counts a click when it lands within this of the target's middle (verify.js clickHits).
export const hits = (r, x, y) => Math.hypot(x - (r.x + r.w / 2), y - (r.y + r.h / 2)) <= Math.max(24, Math.hypot(r.w, r.h) / 2 + 12)

const SYSTEM = 'You are a quiet on-screen guide. The user said what they want to do. You get a numbered list of the ' +
  'controls in the window in front: id | type | name. Name the ONE next thing to do and point at exactly one control. ' +
  'Reply with JSON only: {"instruction": "<one short imperative sentence, at most 12 words, that says why>", "id": ' +
  '<id from the list, or null>, "done": true or false}. When the goal is already reached, or the steps done so far reach it, done is true and id ' +
  'null. ' +
  'When what the goal needs is not in the list, it is often behind a menu: point at the control that opens one ' +
  '(Navigation, Menu, More options, Settings, File, View). When nothing in the list fits, id is null and the instruction says what to look for. Never point at a password, ' +
  'card or ID field. Before a click that sends, buys or deletes, the instruction says so.'
// Only what a person can click or type in, as Nus lists: groups, panes and text only distract a small model.
const ACTS = /^(Button|SplitButton|MenuItem|ListItem|TabItem|TreeItem|CheckBox|RadioButton|Hyperlink|ComboBox|Edit|Slider|Spinner)$/
async function nextStep(goal, window, all, before) {
  const controls = all.filter(c => ACTS.test(c.type)).slice(0, 150)
  const list = controls.map((c, i) => `${i} | ${c.type} | ${c.name}`).join('\n')
  const msg = await ollama([{ role: 'system', content: SYSTEM }, {
    role: 'user', content: `Goal: ${goal}\nWindow: ${window}\n${before.length ? `Done so far: ${before.join('; ')}\n` : ''}Controls:\n${list}`,
  }], { format: 'json' })
  const step = JSON.parse(msg?.content || '{}')
  const target = Number.isInteger(step.id) ? controls[step.id] : null
  return { instruction: String(step.instruction ?? '').trim(), target, done: step.done === true }
}

const loadWalks = () => { try { return JSON.parse(readFileSync(WALKS_FILE, 'utf8')) } catch { return {} } }
function keepWalk(key, goal, window, steps) {
  const all = loadWalks()
  all[key] = { goal, app: appOf(window), steps, at: new Date().toISOString() }
  writeFileSync(`${WALKS_FILE}.partial`, JSON.stringify(all, null, 2))
  renameSync(`${WALKS_FILE}.partial`, WALKS_FILE)
  // The same controls, pressed in order, for "do <goal>".
  saveSteps(goal, steps.map(s => ({ cmd: 'press', args: [s.name, '@', appOf(window)] })), `show me how to ${goal}`)
}

// The overlay: one Electron process, started on first use, JSON lines both ways (window/overlay/main.cjs).
const ELECTRON = join(HERE, 'window', 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'Electron.app/Contents/MacOS/Electron')
export function startOverlay(log = () => {}) {
  const { ELECTRON_RUN_AS_NODE, ...plain } = process.env
  const child = spawn(ELECTRON, [join(HERE, 'window', 'overlay')], { env: plain, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  const waiting = new Set()
  createInterface({ input: child.stdout }).on('line', line => {
    let ev; try { ev = JSON.parse(line) } catch { return }
    for (const w of [...waiting]) w(ev)
  })
  child.on('error', e => log(`overlay failed: ${e.message}`))
  return {
    send: cmd => child.stdin.writable && child.stdin.write(`${JSON.stringify(cmd)}\n`),
    // The first event that `want` takes, or null after ms.
    next: (want, ms) => new Promise(resolve => {
      const done = v => (waiting.delete(w), clearTimeout(t), resolve(v))
      const w = ev => want(ev) && done(ev)
      const t = setTimeout(() => done(null), ms)
      waiting.add(w)
    }),
    alive: () => child.exitCode === null && !child.killed,
  }
}

let overlay = null, running = false
// One walkthrough, start to end. say(text) speaks a line. Resolves when it is over; never throws.
export async function guide(goal, { say, log = () => {}, run = gui, view = null }) {
  if (running) return say('I am already showing you something. Press Escape to stop it.')
  running = true
  try {
    if (!view && !(overlay?.alive())) {
      if (!existsSync(ELECTRON)) return say('The guide needs the window installed: npm install --prefix window.')
      overlay = startOverlay(log)
      if (!await overlay.next(ev => ev.ev === 'ready', 15_000)) return say("The guide's overlay didn't start.")
    }
    const o = view ?? overlay
    const first = parseControls((await run('controls', [])).out)
    const key = keyOf(first.window, goal), saved = loadWalks()[key]
    const done = []
    for (let i = 0; i < (saved ? saved.steps.length : MAX_STEPS); i++) {
      const { window, controls } = i ? parseControls((await run('controls', [])).out) : first
      let step
      if (saved) {
        // Kept from last time: found again by name, no model, and only a ring.
        const s = saved.steps[i]
        const target = controls.find(c => c.name === s.name && c.type === s.type) ?? controls.find(c => c.name === s.name)
        if (!target) return (o.send({ hide: true }), say(`I can't find ${s.name} this time. Ask me again and I'll look afresh.`))
        step = { instruction: s.instruction, target, done: false }
      } else {
        try { step = await nextStep(goal, window, controls, done.map(d => d.instruction)) } catch (e) { log(`guide: ${e.message}`); step = null }
        if (!step) return (o.send({ hide: true }), say("I couldn't work out the next step. The local model didn't answer."))
        log(`guide: step ${i + 1} in ${window}: ${JSON.stringify({ ...step, target: step.target?.name })}`)
        if (step.done) break
        if (!step.target) return (o.send({ hide: true }), say(step.instruction || "I can't see what to press for that here."))
        // The same control again after it was used: the click changed nothing it can see (Nus says the same).
        if (done.at(-1)?.name === step.target.name) return (o.send({ hide: true }), say("That didn't seem to take. Try it once more, or ask me again."))
      }
      const t = step.target
      o.send({ show: { x: t.x, y: t.y, w: t.w, h: t.h, text: step.instruction, kicker: `step ${i + 1}${saved ? ' · from last time' : ''}`, ring: !!saved, next: true } })
      say(step.instruction)
      const ev = await o.next(e => e.ev === 'esc' || e.ev === 'next' || (e.ev === 'click' && hits(t, e.x, e.y)), STEP_WAIT_MS)
      if (!ev || ev.ev === 'esc') return (o.send({ hide: true }), ev ? null : say('Stopping the guide.'))
      done.push({ instruction: step.instruction, name: t.name, type: t.type })
      await new Promise(r => setTimeout(r, SETTLE_MS))
    }
    if (saved || !done.length) return (o.send({ hide: true }), say(done.length ? 'That was the last step.' : 'You are already there.'))
    say('Done. Keep these steps for next time?')
    o.send({ ask: 'Remember this for next time?' })
    const answer = await o.next(e => e.ev === 'keep' || e.ev === 'skip' || e.ev === 'esc', 15_000)
    o.send({ hide: true })
    if (answer?.ev === 'keep') {
      keepWalk(key, goal, first.window, done)
      say(`Kept. Say "show me how to ${goal}" for the rings, or "do ${goal}" and I'll do it.`)
    }
  } finally {
    running = false
  }
}
