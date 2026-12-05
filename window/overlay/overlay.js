// Ported from Nus Companion (https://github.com/potlakai/nus-desktop, companion/renderer/renderer.js guide bubble and keep chip), MIT License, Copyright (c) 2026 Pranav Desu.
// Glue for the overlay page: main.cjs says show, ask or hide, and this places the Knot, the strand, the bubble
// and the chip. Coordinates are window CSS px (the window is the display).
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const knotCanvas = $('knot-canvas');
  const bubble = $('guide-bubble');
  const chip = $('keep-chip');
  const caption = $('caption');
  const KNOT = 360;     // canvas side: the open tail reaches about two radii, so the box keeps it on the canvas
  const INSET = 150;    // how far in from the display edge the Knot sits
  const GAP = 9;        // the strand stops this far short of the target box, as in Nus
  const ASK_MS = 12000; // no answer = Skip, as in Nus

  const W = () => window.innerWidth;
  const H = () => window.innerHeight;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const send = (msg) => window.overlay.send(msg);

  // Built once and paused: a Knot that draws while nothing is shown is wasted CPU.
  const knot = window.NusKnot3D.mount(knotCanvas, { ground: false, scale: 0.2, focusGate: false, pauseWhenHidden: false });
  knot.pause();
  const strand = window.NusStrand.mount($('strand-layer'), knot, { onArrive, onRewound: finish });

  let rect = null;      // target box, window CSS px
  let mode = null;      // 'full' (Knot + strand) | 'ring' (box only) | null
  let knotAt = null;    // Knot centre while it is out
  let pendingBubble = null;
  let askTimer = null;

  // Clickable rects go to main, which keeps the window click-through except over them.
  function reportRects() {
    const list = [];
    for (const b of document.querySelectorAll('#guide-bubble button, #keep-chip button')) {
      if (!b.getClientRects().length) continue;
      const r = b.getBoundingClientRect();
      list.push({ x: r.left, y: r.top, w: r.width, h: r.height });
    }
    send({ ev: 'rects', list });
  }

  function placeAt(el, x, y) {
    el.style.left = clamp(x, 8, W() - el.offsetWidth - 8) + 'px';
    el.style.top = clamp(y, 8, H() - el.offsetHeight - 8) + 'px';
  }

  // Beside an anchor point, on the side away from the target box, so the caption never covers what it points at.
  function placeAway(el, p, box) {
    const w = el.offsetWidth, h = el.offsetHeight;
    const dx = (p.x - (box.x + box.w / 2)) / (box.w / 2 + 1);
    const dy = (p.y - (box.y + box.h / 2)) / (box.h / 2 + 1);
    if (Math.abs(dx) >= Math.abs(dy)) placeAt(el, dx >= 0 ? p.x + GAP + 6 : p.x - GAP - 6 - w, p.y - h / 2);
    else placeAt(el, p.x - w / 2, dy >= 0 ? p.y + GAP + 6 : p.y - GAP - 6 - h);
  }

  // Where the strand meets the box: the box edge on the line from its centre toward p.
  function edgeToward(box, p) {
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
    let ux = p.x - cx, uy = p.y - cy;
    const d = Math.hypot(ux, uy) || 1;
    ux /= d; uy /= d;
    const hw = box.w / 2 + GAP, hh = box.h / 2 + GAP;
    const t = Math.min(Math.abs(ux) > 1e-4 ? hw / Math.abs(ux) : Infinity, Math.abs(uy) > 1e-4 ? hh / Math.abs(uy) : Infinity);
    return { x: cx + ux * t, y: cy + uy * t };
  }

  // The Knot goes to the corner farthest from the target, so its thread has the whole screen to cross.
  function pickCorner(box) {
    let best = null, bestD = -1;
    for (const x of [INSET, W() - INSET]) {
      for (const y of [INSET, H() - INSET]) {
        const d = Math.hypot(x - (box.x + box.w / 2), y - (box.y + box.h / 2));
        if (d > bestD) { bestD = d; best = { x, y }; }
      }
    }
    return best;
  }

  function setBubble(p) {
    $('gb-kicker').textContent = p.kicker || '';
    $('gb-text').textContent = p.text || '';
    const actions = $('gb-actions');
    actions.replaceChildren();
    if (p.next) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'primary';
      b.textContent = 'Next';
      b.addEventListener('click', () => send({ ev: 'next' }));
      actions.append(b);
    }
  }

  // Called by strand.js when the tip lands: only now does the bubble appear, beside the tip.
  function onArrive() {
    if (mode !== 'full' || !pendingBubble) return;
    bubble.classList.remove('hidden');
    placeAway(bubble, edgeToward(rect, knotAt), rect);
    reportRects();
  }

  function showFull(box, p) {
    const c = pickCorner(box);
    knotAt = c;
    knotCanvas.style.left = (c.x - KNOT / 2) + 'px';
    knotCanvas.style.top = (c.y - KNOT / 2) + 'px';
    knotCanvas.classList.remove('off');
    // Turn the open tail toward the target: measure it unrotated, then rotate about the Knot's centre.
    knot.setRotate(0);
    const tail = knot.getTailAnchor(1);
    const want = Math.atan2(box.y + box.h / 2 - c.y, box.x + box.w / 2 - c.x);
    const have = Math.atan2(tail.y - c.y, tail.x - c.x);
    knot.setRotate(want - have);
    knot.resume();
    pendingBubble = p;
    setBubble(p);
    bubble.classList.add('hidden');
    strand.setTarget(box);
  }

  // Repeat visit: no Knot, no thread, just the box and ring, with the text in a pill beside it.
  function showRing(box, p) {
    knotAt = null;
    knotCanvas.classList.add('off');
    knot.setUnravel(0);
    knot.pause();
    strand.clear();
    strand.ring(box);
    caption.textContent = p.text || '';
    caption.classList.remove('hidden');
    const below = box.y + box.h + 70 < H();
    placeAway(caption, { x: box.x + box.w / 2, y: below ? box.y + box.h + 6 : box.y - 6 }, box);
  }

  function onShow(s) {
    rect = { x: s.rect.x, y: s.rect.y, w: s.rect.w, h: s.rect.h };
    bubble.classList.add('hidden');
    caption.classList.add('hidden');
    hideChip();
    if (s.ring) { mode = 'ring'; showRing(rect, s); }
    else { mode = 'full'; showFull(rect, s); }
    reportRects();
  }

  // Ask: the chip sits by the Knot (or under the target in ring mode). Skip is the default and the timeout.
  function onAsk(text) {
    $('keep-text').textContent = text;
    $('keep-yes').classList.remove('hidden');
    $('keep-no').classList.remove('hidden');
    chip.classList.remove('hidden');
    if (knotAt) placeAt(chip, knotAt.x - chip.offsetWidth / 2, knotAt.y < H() / 2 ? knotAt.y + 110 : knotAt.y - 110 - chip.offsetHeight);
    else if (rect) placeAt(chip, rect.x + rect.w / 2 - chip.offsetWidth / 2, rect.y + rect.h + 20);
    else placeAt(chip, W() / 2 - chip.offsetWidth / 2, H() / 2);
    clearTimeout(askTimer);
    askTimer = setTimeout(() => answer(false, true), ASK_MS);
    reportRects();
  }

  function answer(keep, auto) {
    clearTimeout(askTimer);
    if (chip.classList.contains('hidden')) return;
    send({ ev: keep ? 'keep' : 'skip' });
    $('keep-text').textContent = keep ? 'Remembered.' : (auto ? 'Forgotten.' : 'Forgotten. Nothing kept.');
    $('keep-yes').classList.add('hidden');
    $('keep-no').classList.add('hidden');
    reportRects();
    askTimer = setTimeout(hideChip, auto ? 500 : 1600);
  }

  function hideChip() {
    clearTimeout(askTimer);
    chip.classList.add('hidden');
    reportRects();
  }

  // Everything is gone: the Knot is paused and out of sight, the canvas is clear.
  function finish() {
    strand.clear();
    knot.setUnravel(0);
    knot.pause();
    knotCanvas.classList.add('off');
    knotAt = null;
    reportRects();
  }

  // Hide: rewind the thread first so it leaves the way it came (finish runs when it is back), then draw nothing.
  function onHide() {
    const wasRing = mode === 'ring';
    bubble.classList.add('hidden');
    caption.classList.add('hidden');
    hideChip();
    pendingBubble = null;
    mode = null;
    if (wasRing || strand.getState() === 'idle') finish();
    else strand.rewind();
  }

  $('keep-yes').addEventListener('click', () => answer(true, false));
  $('keep-no').addEventListener('click', () => answer(false, false));

  window.overlay.onCommand((name, data) => {
    if (name === 'show') onShow(data);
    else if (name === 'ask') onAsk(String(data.text || ''));
    else if (name === 'hide') onHide();
  });
  send({ ev: 'rects', list: [] });
})();
