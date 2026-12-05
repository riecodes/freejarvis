// The local fast path: simple commands (open an app, type, keys, a named button, media keys, saved steps) run on this
// PC through gui.ps1, picked by a local Gemma model on Ollama, without a turn of the orch and without any subscription.
// Anything it is not sure of goes on to the router and the orch as before. LOCAL=off in .env turns it off.
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const OLLAMA = process.env.OLLAMA_URL || 'http://127.0.0.1:11434'
export const MODEL = process.env.LOCAL_MODEL || 'gemma4:e2b-it-qat'
// Saved steps: { name: { said, steps: [{ cmd, args }], at } }. In tmp/, so they never reach git.
export const STEPS_FILE = process.env.LOCAL_STEPS || join(HERE, 'tmp', 'steps.json')

// The words a simple command starts with. Anything else never reaches the model, so a question costs nothing here.
const COMMAND = /^(?:please |can you |could you )?(?:open|launch|start|type|write|press|click|hit|tap|focus|switch to|go to|bring up|play|pause|resume|stop the music|next|previous|skip|mute|unmute|volume|turn (?:the volume |it )?(?:up|down)|louder|quieter)\b/i
// Always the orch's: its sessions, terminals and anything about work.
const ORCH = /\b(terminals?|sessions?|workers?|claude|jarvis|story|tests?|repo|commit|deploy|branch|folder|project)\b/i
// Apps the model may never start, whatever it heard: they run commands.
const SHELLS = /^(cmd|command|powershell|pwsh|bash|sh|wsl|wt|python\d*|py|node|reg|regedit|rundll32|msiexec|wscript|cscript|mshta|certutil|bitsadmin|schtasks|sc|net|taskkill|format|diskpart)(\.exe)?$/i

export const clean = text => text.trim().replace(/^(?:(?:hey|ok|okay|yo) )?jarvis[,.!]?\s*/i, '').replace(/[.!?]+$/, '').trim()
export const isCommand = text => COMMAND.test(clean(text)) && !ORCH.test(clean(text))

const TOOLS = [
  ['open_app', 'Start a Windows app and bring it to the front. app: its name as typed in the Start menu or its exe ' +
    '(notepad, calc, chrome, spotify, explorer). url: optional web address to open in it.', { app: 'string', url: 'string?' }],
  ['focus_window', 'Bring an open window to the front by part of its title.', { title: 'string' }],
  ['type_text', 'Type text into the window in front.', { text: 'string' }],
  ['press_keys', 'Send keys to the window in front, SendKeys notation: ^n is Ctrl+N, %{F4} Alt+F4, {ENTER}, {TAB}.', { keys: 'string' }],
  ['press_control', 'Press a button, tab or menu item by the name it shows, in the window in front or in window.', { name: 'string', window: 'string?' }],
  ['media', 'Media and volume keys: play and pause are the same key.', { action: ['play', 'pause', 'next', 'prev', 'stop', 'mute', 'up', 'down'] }],
].map(([name, description, params]) => ({
  type: 'function',
  function: {
    name, description,
    parameters: {
      type: 'object',
      properties: Object.fromEntries(Object.entries(params).map(([k, t]) => [k, Array.isArray(t) ? { type: 'string', enum: t } : { type: 'string' }])),
      required: Object.entries(params).filter(([, t]) => !String(t).endsWith('?')).map(([k]) => k),
    },
  },
}))

const SYSTEM = 'You turn one spoken command for a Windows PC into tool calls. Call tools only when they cover the whole ' +
  'request, one at a time; you get each result before the next. press_control finds a button by its name by itself, so ' +
  'you never need to see the screen. When the request needs anything else (an answer, a search, code, files, ' +
  'terminals, messages to people) or you are not sure what was meant, call no tool and reply PASS. After open_app ' +
  'the new window is already in front, so type_text goes to it. When everything asked is done, reply DONE. Pressing or ' +
  'clicking a named button is always press_control; pausing or playing music is always media.'

// A model's tool call as gui.ps1 arguments, or a reason it may not run. The model reads misheard speech, so its
// output is checked here, at the edge: no shell, only web addresses, nothing past a sane length.
export function toStep(call) {
  const a = call?.function?.arguments ?? {}
  const s = v => (typeof v === 'string' ? v.trim() : '')
  switch (call?.function?.name) {
    case 'open_app': {
      const app = s(a.app), url = /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(s(a.url)) ? `https://${s(a.url)}` : s(a.url)  // "youtube.com"
      if (!/^[\w .-]{1,60}$/.test(app) || SHELLS.test(app)) return { error: `may not start "${app}"` }
      if (url && !/^https?:\/\/\S+$/i.test(url)) return { error: `not a web address: ${url}` }
      return { cmd: 'open', args: url ? [app, url] : [app] }
    }
    case 'focus_window': return s(a.title) ? { cmd: 'focus', args: [s(a.title)] } : { error: 'no title' }
    case 'type_text': return s(a.text) && a.text.length <= 2000 ? { cmd: 'type', args: [a.text] } : { error: 'no text' }
    case 'press_keys': return s(a.keys) && a.keys.length <= 60 ? { cmd: 'keys', args: [s(a.keys)] } : { error: 'no keys' }
    case 'press_control': return s(a.name)
      ? { cmd: 'press', args: s(a.window) ? [s(a.name), '@', s(a.window)] : [s(a.name)] } : { error: 'no name' }
    case 'media': return /^(play|pause|next|prev|stop|mute|up|down)$/.test(s(a.action)) ? { cmd: 'media', args: [s(a.action)] } : { error: 'no action' }
    default: return { error: `unknown tool ${call?.function?.name}` }
  }
}

// What was done, said out loud: "Opened notepad and typed it."
const DONE = { open: a => `opened ${a[0]}`, focus: a => `switched to ${a[0]}`, type: () => 'typed it', keys: () => 'sent the keys',
  press: a => `pressed ${a[0]}`, media: a => ({ play: 'play or pause', pause: 'paused', next: 'next track', prev: 'previous track', stop: 'stopped',
    mute: 'mute toggled', up: 'volume up', down: 'volume down' })[a[0]] }
export function spoken(steps) {
  const parts = steps.map(st => DONE[st.cmd](st.args))
  const line = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]
  return `${line[0].toUpperCase()}${line.slice(1)}.`
}

export const gui = (cmd, args) => new Promise(resolve =>
  execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(HERE, 'gui.ps1'), cmd, ...args],
    { timeout: 20_000, windowsHide: true }, (err, out) => resolve({ ok: !err, out: String(out).trim() })))

const loadSteps = () => { try { return JSON.parse(readFileSync(STEPS_FILE, 'utf8')) } catch { return {} } }
export function saveSteps(name, steps, said = '') {
  const all = loadSteps()
  all[name.toLowerCase()] = { said, steps, at: new Date().toISOString() }
  writeFileSync(`${STEPS_FILE}.partial`, JSON.stringify(all, null, 2))
  renameSync(`${STEPS_FILE}.partial`, STEPS_FILE)
}
// "do my morning", "run the morning steps", or a saved name said alone.
export function savedFor(text) {
  const all = loadSteps(), t = clean(text).toLowerCase()
  const name = t.match(/^(?:do|run|replay|play back|start)\s+(?:my |the )?(.+?)(?:\s+(?:steps|routine))?$/)?.[1] ?? t
  return all[name] ? { name, ...all[name] } : null
}
const SAVE = /^(?:save|remember|keep) (?:that|those steps|it) as (?:my |the )?(.+)$/i

let down = 0  // when Ollama last failed to answer: it is not asked again for a minute
// One chat turn with the local model (guide.mjs uses it too): its message, or null while Ollama is down.
export async function ollama(messages, extra = {}) {
  if (Date.now() - down < 60_000) return null
  try {
    const r = await fetch(`${OLLAMA}/api/chat`, {
      method: 'POST',
      body: JSON.stringify({ model: MODEL, stream: false, think: false, keep_alive: '30m', options: { temperature: 0 }, messages, ...extra }),
      signal: AbortSignal.timeout(Number(process.env.LOCAL_TIMEOUT_MS) || 8000),
    })
    if (!r.ok) throw new Error(`Ollama ${r.status}: ${(await r.text()).slice(0, 200)}`)
    return (await r.json()).message ?? {}
  } catch (e) {
    down = Date.now()
    throw e
  }
}
// Loads the model once at start, so the first command doesn't wait for it.
export const warm = () => fetch(`${OLLAMA}/api/generate`, { method: 'POST', body: JSON.stringify({ model: MODEL, keep_alive: '30m' }) })
  .then(r => r.ok, () => false)

// A small model fills gaps: asked to "open the email from my boss and reply" it opened Outlook and typed a reply it made
// up. So what it types must be in the request word for word, and an app, window or button must share a word with it
// ("calc" for "calculator" counts). Otherwise nothing runs and the orch gets the request.
const words = s => String(s).toLowerCase().replace(/\.exe\b/g, '').match(/[\p{L}\p{N}]+/gu) ?? []
export function unsaid(step, text) {
  const heard = words(clean(text))
  if (step.cmd === 'type') return words(text).join(' ').includes(words(step.args[0]).join(' ')) ? '' : `"${step.args[0]}" was not said`
  if (!['open', 'focus', 'press'].includes(step.cmd)) return ''
  const names = step.cmd === 'press' && step.args[1] === '@' ? [step.args[0], step.args[2]] : [step.args[0]]
  const miss = names.find(n => !words(n).some(w => heard.some(h => h.startsWith(w) || (w.length > 3 && w.startsWith(h)))))
  return miss ? `"${miss}" was not said` : ''
}

// Ollama now and then leaves a Gemma tool call in the text, unparsed: press_control{name:<|"|>Save<|"|>}.
export function gemmaCalls(text) {
  const m = String(text ?? '').trim().match(/^(?:call:)?(\w+)\{(.*)\}$/s)
  if (!m || !TOOLS.some(t => t.function.name === m[1])) return []
  const args = Object.fromEntries([...m[2].matchAll(/(\w+):<\|"\|>(.*?)<\|"\|>/gs)].map(x => [x[1], x[2]]))
  return [{ function: { name: m[1], arguments: args } }]
}

let last = null  // the steps run last, for "save that as ..."
const failed = (steps, st, out) => ({ note: `(From the voice: the local model ran ${JSON.stringify(steps)} with gui.ps1, and ` +
  `"${st.cmd}" failed with "${out}". Finish the request.)` })
// One heard request: { say } when it was done here, { note } when the orch should finish it, null when it isn't one.
export async function fast(text, log = () => {}, run = gui) {
  const save = clean(text).match(SAVE)
  if (save && last) {
    saveSteps(save[1], last.steps, last.said)
    return { say: `Saved. Say "do ${save[1]}" to run it again.` }
  }
  const saved = savedFor(text)
  if (saved) {
    for (const [i, st] of saved.steps.entries()) {
      const r = await run(st.cmd, st.args)
      log(`local: gui ${st.cmd} ${JSON.stringify(st.args)}: ${r.out}`)
      if (!r.ok) return failed(saved.steps.slice(0, i + 1), st, r.out)
    }
    last = { steps: saved.steps, said: clean(text) }
    return { say: `Done, ${saved.name}.` }
  }
  if (!isCommand(text)) return null
  // Gemma calls one tool a turn, so each runs and the model is asked again with its result, up to 5 steps.
  const messages = [{ role: 'system', content: SYSTEM }, { role: 'user', content: clean(text) }], steps = []
  for (let turn = 0; turn < 5; turn++) {
    const t = Date.now()
    let msg
    try { msg = await ollama(messages, { tools: TOOLS }) } catch (e) { log(`local: ${e.message}`); break }
    const calls = msg?.tool_calls?.length ? msg.tool_calls : gemmaCalls(msg?.content)
    log(`local: ${MODEL} in ${Date.now() - t} ms: ${calls.length ? JSON.stringify(calls.map(c => c.function)) : `"${String(msg?.content ?? '').slice(0, 80)}"`}`)
    if (!calls.length) break
    messages.push(msg)
    for (const call of calls) {
      const st = toStep(call)
      st.error ||= unsaid(st, text)
      if (st.error) return (log(`local: not run, ${st.error}`), steps.length ? failed(steps, { cmd: call.function?.name }, st.error) : null)
      // The same step again: the model is going round in circles, so what ran is the answer.
      if (steps.some(p => JSON.stringify(p) === JSON.stringify(st))) { turn = 5; break }
      const r = await run(st.cmd, st.args)
      log(`local: gui ${st.cmd} ${JSON.stringify(st.args)}: ${r.out}`)
      steps.push(st)
      if (!r.ok) return failed(steps, st, r.out)
      messages.push({ role: 'tool', tool_name: call.function.name, content: r.out || 'Done.' })
    }
  }
  if (!steps.length) return null
  last = { steps, said: clean(text) }
  return { say: spoken(steps) }
}
