// Checks the local fast path (local.mjs) with a stand-in for Ollama and for gui.ps1: nothing is pressed on this desktop.
// node check_local.mjs          the rules, the guards, saved steps
// node check_local.mjs live     also asks the real local model (Ollama running), still pressing nothing
import assert from 'node:assert'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const live = process.argv[2] === 'live'
let reply = [], asked = 0, steps = []
const ollama = createServer((req, res) => {
  let body = ''
  req.on('data', c => (body += c)).on('end', () => {
    asked++
    const q = JSON.parse(body)
    assert.strictEqual(q.think, false)  // thinking leaks into the answer and loops tool calls (C:\dev\jarvis PLAN.md)
    if (q.format === 'json') return res.end(JSON.stringify({ message: { role: 'assistant', content: JSON.stringify(steps.shift() ?? {}) } }))
    // The model's calls once, then (fed their results) nothing more: one request's loop ends.
    const calls = q.messages.at(-1).role === 'tool' ? [] : reply
    res.end(JSON.stringify({ message: { role: 'assistant', content: calls.length ? '' : 'PASS', tool_calls: calls } }))
  })
})
await new Promise(r => ollama.listen(0, '127.0.0.1', r))
if (!live) process.env.OLLAMA_URL = `http://127.0.0.1:${ollama.address().port}`
const scratch = mkdtempSync(join(tmpdir(), 'local-'))
process.env.LOCAL_STEPS = join(scratch, 'steps.json')
process.env.GUIDE_WALKS = join(scratch, 'walks.json')
const { fast, gemmaCalls, isCommand, toStep, spoken, unsaid, MODEL } = await import('./local.mjs')
// Nothing the user didn't say: typed words verbatim; apps, windows and buttons by a shared word.
const st = (cmd, ...args) => ({ cmd, args })
for (const [step, said] of [[st('type', 'hello world'), 'open notepad and type Hello, world!'], [st('open', 'calc'), 'open the calculator'],
  [st('open', 'chrome', 'https://youtube.com'), 'open chrome to youtube'], [st('press', 'Save'), 'press the save button'],
  [st('press', 'Cancel', '@', 'Settings'), 'click cancel in settings'], [st('media', 'down'), 'quieter'], [st('focus', 'Google Chrome'), 'switch to chrome']])
  assert.strictEqual(unsaid(step, said), '', JSON.stringify(step))
for (const [step, said] of [[st('type', 'Hi boss, got it'), 'open the email from my boss and reply'], [st('open', 'Outlook'), 'open the email from my boss'],
  [st('press', 'Reply', '@', 'Outlook'), 'open the email and reply'], [st('press', 'Inbox'), 'open my mail']])
  assert(unsaid(step, said), JSON.stringify(step))
// A Gemma call Ollama left in the text still counts; other text doesn't.
assert.deepStrictEqual(gemmaCalls('press_control{name:<|"|>Save<|"|>,window:<|"|>Paint<|"|>}'), [{ function: { name: 'press_control', arguments: { name: 'Save', window: 'Paint' } } }])
for (const t of ['PASS', 'DONE', '', undefined, 'rm{x:<|"|>y<|"|>}']) assert.deepStrictEqual(gemmaCalls(t), [])
const { goalOf, guide, hits, parseControls, appOf } = await import('./guide.mjs')

const call = (name, args) => ({ function: { name, arguments: args } })
const ran = []
const run = async (cmd, args) => (ran.push([cmd, ...args]), { ok: !(cmd === 'press' && args[0] === 'Missing'), out: 'ok' })

// Only command-shaped words reach the model; the orch's own work never does.
for (const t of ['Open Notepad and type hello', 'Hey Jarvis, play', 'jarvis, turn the volume up', 'press save', 'next']) assert(isCommand(t), t)
for (const t of ['what time is it', 'open two more terminals', 'start the tests', 'tell terminal 2 to commit', 'story mode', 'how is dentease going'])
  assert(!isCommand(t), t)

// What the model says is checked before anything runs.
assert.deepStrictEqual(toStep(call('open_app', { app: 'notepad' })), { cmd: 'open', args: ['notepad'] })
assert.deepStrictEqual(toStep(call('open_app', { app: 'chrome', url: 'https://example.com' })), { cmd: 'open', args: ['chrome', 'https://example.com'] })
for (const app of ['cmd', 'powershell.exe', 'C:\\x\\evil.exe', 'wsl', 'python3']) assert(toStep(call('open_app', { app })).error, app)
assert(toStep(call('open_app', { app: 'chrome', url: 'file:///C:/x' })).error)
assert.deepStrictEqual(toStep(call('open_app', { app: 'chrome', url: 'youtube.com' })).args, ['chrome', 'https://youtube.com'])
assert.deepStrictEqual(toStep(call('press_control', { name: 'Save', window: 'Notepad' })), { cmd: 'press', args: ['Save', '@', 'Notepad'] })
assert(toStep(call('media', { action: 'shutdown' })).error)
assert(toStep(call('rm', {})).error)
assert.strictEqual(spoken([{ cmd: 'open', args: ['notepad'] }, { cmd: 'type', args: ['hi'] }]), 'Opened notepad and typed it.')
assert.strictEqual(spoken([{ cmd: 'media', args: ['next'] }]), 'Next track.')

// "Show me how to ...": the goal, the controls list, and what counts as a click on the target.
assert.strictEqual(goalOf('Hey Jarvis, show me how to save this file?'), 'save this file')
assert.strictEqual(goalOf('walk me through turning on word wrap'), 'turning on word wrap')
assert.strictEqual(goalOf('how do I deploy dentease'), '')
const listed = parseControls(`In notes.txt - Notepad:
MenuItem | File | 10,40,40,20
Button | A | B | 100,40,30,20
Broken line`)
assert.deepStrictEqual(listed.controls.map(c => c.name), ['File', 'A | B'])
assert.strictEqual(appOf(listed.window), 'notepad')
assert.strictEqual(appOf('Inbox \u2014 Mail'), 'mail')
assert(hits({ x: 10, y: 40, w: 40, h: 20 }, 30, 50) && hits({ x: 10, y: 40, w: 40, h: 20 }, 60, 50) && !hits({ x: 10, y: 40, w: 40, h: 20 }, 90, 50))

if (!live) {
  // A walkthrough: each step lassoed, a click on it moves on, and Keep saves it for next time.
  const CONTROLS = `In notes.txt - Notepad:
MenuItem | File | 10,40,40,20
MenuItem | Save | 10,80,80,20
Edit | Text editor | 0,120,800,600`
  const runGuide = async (sent, events, said) => guide('save this file', {
    say: line => said.push(line), run: async cmd => (assert.strictEqual(cmd, 'controls'), { ok: true, out: CONTROLS }),
    view: { send: c => sent.push(c), next: async want => { for (;;) { const ev = events.shift(); if (!ev) return null; if (want(ev)) return ev } } },
  })
  steps = [{ instruction: 'Open the File menu to find Save.', id: 0, done: false }, { instruction: 'Click Save to keep it.', id: 1, done: false }, { done: true, id: null }]
  let sent = [], said = []
  await runGuide(sent, [{ ev: 'click', x: 500, y: 500 }, { ev: 'click', x: 30, y: 50 }, { ev: 'click', x: 50, y: 90 }, { ev: 'keep' }], said)
  assert.deepStrictEqual(sent.filter(c => c.show).map(c => [c.show.text, c.show.ring, c.show.x]), [['Open the File menu to find Save.', false, 10], ['Click Save to keep it.', false, 10]])
  assert(sent.some(c => c.ask) && sent.at(-1).hide && said.at(-1).startsWith('Kept'), JSON.stringify(said))
  const walks = JSON.parse(readFileSync(process.env.GUIDE_WALKS, 'utf8'))
  assert.deepStrictEqual(walks['notepad::save this file'].steps.map(s => s.name), ['File', 'Save'])
  assert.deepStrictEqual(JSON.parse(readFileSync(process.env.LOCAL_STEPS, 'utf8'))['save this file'].steps[1], { cmd: 'press', args: ['Save', '@', 'notepad'] })
  // Next time: rings only, found by name, no model.
  const n0 = asked
  sent = [], said = []
  await runGuide(sent, [{ ev: 'click', x: 30, y: 50 }, { ev: 'click', x: 50, y: 90 }], said)
  assert.strictEqual(asked, n0)
  assert.deepStrictEqual(sent.filter(c => c.show).map(c => [c.show.ring, c.show.kicker]), [[true, 'step 1 · from last time'], [true, 'step 2 · from last time']])
  assert.strictEqual(said.at(-1), 'That was the last step.')
  // Escape stops it, with nothing saved over.
  steps = [{ instruction: 'Open the File menu.', id: 0, done: false }]
  sent = [], said = []
  await guide('print this', { say: l => said.push(l), run: async () => ({ ok: true, out: CONTROLS }),
    view: { send: c => sent.push(c), next: async () => ({ ev: 'esc' }) } })
  assert(sent.at(-1).hide && !JSON.parse(readFileSync(process.env.GUIDE_WALKS, 'utf8'))['notepad::print this'])

  // A command: the model's calls run in order and the reply says what was done.
  reply = [call('open_app', { app: 'notepad' }), call('type_text', { text: 'hello' })]
  assert.deepStrictEqual(await fast('Hey Jarvis, open Notepad and type hello.', undefined, run), { say: 'Opened notepad and typed it.' })
  assert.deepStrictEqual(ran.splice(0), [['open', 'notepad'], ['type', 'hello']])
  // Not a command: no model, nothing run.
  const before = asked
  assert.strictEqual(await fast('what is the weather like', undefined, run), null)
  assert.strictEqual(asked, before)
  // The model passes: on to the orch.
  reply = []
  assert.strictEqual(await fast('open the thing from yesterday', undefined, run), null)
  // A step that fails stops there, and the orch gets what was tried.
  reply = [call('press_control', { name: 'Missing' }), call('type_text', { text: 'x' })]
  const { note } = await fast('press missing', undefined, run)
  assert(note.includes('"press" failed') && ran.splice(0).length === 1, note)
  // A call the guard refuses runs nothing.
  reply = [call('open_app', { app: 'cmd', url: '' })]
  assert.strictEqual(await fast('open cmd', undefined, run), null)
  assert.strictEqual(ran.length, 0)

  // Saved steps: kept by name, replayed with no model call.
  reply = [call('media', { action: 'play' }), call('media', { action: 'up' })]
  await fast('play', undefined, run)
  ran.length = 0
  assert.match((await fast('save that as music time', undefined, run)).say, /^Saved/)
  assert.strictEqual(JSON.parse(readFileSync(process.env.LOCAL_STEPS, 'utf8'))['music time'].steps.length, 2)
  const n = asked
  assert.deepStrictEqual(await fast('Jarvis, do music time', undefined, run), { say: 'Done, music time.' })
  assert.deepStrictEqual(await fast('music time', undefined, run), { say: 'Done, music time.' })
  assert.strictEqual(asked, n)
  assert.deepStrictEqual(ran.splice(0), [['media', 'play'], ['media', 'up'], ['media', 'play'], ['media', 'up']])

  // Ollama gone: no error, nothing run, and it isn't asked again for a minute.
  ollama.close()
  reply = [call('media', { action: 'play' })]
  assert.strictEqual(await fast('pause', undefined, run), null)
  assert.strictEqual(ran.length, 0)
} else {
  // The real model, timed. Nothing runs: run only records.
  for (const [said, want] of [
    ['open notepad and type hello', 'open,type'], ['next song', 'media'], ['turn the volume down', 'media'],
    ['press the save button', 'press'], ['open chrome to youtube.com', 'open'], ['open the email from my boss and reply', ''],
  ]) {
    const t = Date.now()
    const out = await fast(said, undefined, run)
    const got = ran.splice(0).map(r => r[0]).join(',')
    console.log(`${MODEL} ${Date.now() - t} ms  "${said}" -> ${got || 'PASS'} ${JSON.stringify(out)}`)
    assert.strictEqual(got, want, said)
  }
  ollama.close()
}
console.log('ALL PASS')
