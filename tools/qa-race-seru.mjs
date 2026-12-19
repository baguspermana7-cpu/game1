// qa-race-seru.mjs — BALAPAN is more exciting (owner 2026-12-19: "Game balapan blippi yg pesawat dll ... buat lebih seru super keren").
// Real races, played with real mouse/keys on the real page (a bot that holds the pointer on the road ahead, like a child's finger):
//   L1 every new feature is observable in a race that is actually played:
//      F1 countdown   3 -> 2 -> 1 -> JALAN! with an opening ring each light; exhaust puffs while the engine revs; a push off the line at GO
//      F2 turbo pads  3 pads on the lap; driving over one gives TURBO!, speed lines, a camera push-in, a bigger trail
//      F3 shake       the camera kicks on a pad / lap / bump (a bump needs an obstacle: landscape arenas)
//      F4 finish      slow motion, confetti bursts, FINIS! banner, and the results card only ~1.6 s later
//      F5 position    laps announce PUTARAN n!; against the ghost the position chip + KAMU DI DEPAN! / HANTU DI DEPAN!
//   L2 0 page errors, a full 2-lap race finishes and shows its results (existing race gates are run separately)
//   L3 >= 50 fps median during the race at 390x844 (idle baseline reported)
//   L4 reduced motion: no shake, no zoom, no slow motion; banners still shown (gentler); the race still plays to the finish
//   L6 no opaque flashes: Canvas ignores an out-of-range globalAlpha and keeps the last value (1), so one bad assignment draws a solid white disc;
//      a hook on the setter counts every such assignment during the race (a puff's last frame used to do it)
//   L5 screenshots of the exciting moments at 390x844, 844x390, 1280x800 (QA_SHOTS=<dir>)
// Server: a root holding game1/ (the tree under test) and Dunia-Emosi/ side by side.
//   QA_BASE=http://127.0.0.1:8591 QA_PATH=/game1 QA_SHOTS=/tmp/shots node tools/qa-race-seru.mjs
// QA_PATH=/game1-old runs the same laws against another tree (red-before-green, and the fps of the old race).
import puppeteer from 'puppeteer'
import { mkdirSync } from 'node:fs'
const BASE = (process.env.QA_BASE || 'http://127.0.0.1:8591').replace(/\/$/, '')
const PATH = process.env.QA_PATH || '/game1'
const SHOTS = process.env.QA_SHOTS || ''
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const med = a => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0 }
let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m) } else { fail++; console.log('  FAIL ' + m) } }
const errs = []
const b = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--mute-audio', '--disable-audio-output'] })

// in-page sampler: every 40 ms read the race state + the DOM the child sees; every frame time while racing
const SAMPLER = () => {
  const s = window.__s = { counts: [], ring: false, banners: {}, zmMax: 0, zlMax: 0, shakeMax: 0, shakeN: 0, tsMin: 1, fxMax: 0, padHits: 0, pads: 0, trailBoost: 0, partsCount: 0,
    kickBoost: 0, pos: {}, overtakes: 0, finishedAt: 0, resultAt: 0, slowSeen: false, finBursts: 0, bumps: 0, lapBanner: false, frames: [], idle: [], lastTs: 0, last: null }
  const f = ts => {
    const q = BlippiRace.qa()
    if (s.lastTs) (q && q.state === 'race' ? s.frames : s.idle).push(ts - s.lastTs)
    s.lastTs = ts
    requestAnimationFrame(f)
  }
  requestAnimationFrame(f)
  setInterval(() => {
    const q = BlippiRace.qa()
    const c = document.querySelector('.rcount')
    if (c) { const v = c.getAttribute('data-count') + ':' + c.textContent; if (s.counts[s.counts.length - 1] !== v) s.counts.push(v) }
    if (document.querySelector('.rring')) s.ring = true
    const bn = document.querySelector('.rbanner')
    if (bn && bn.textContent) s.banners[bn.textContent] = (s.banners[bn.textContent] || 0) + 1
    const pc = document.querySelector('[data-pos]')
    if (pc) s.pos[pc.getAttribute('data-pos')] = pc.textContent
    if (!s.resultAt && document.querySelector('[data-trip=result]')) s.resultAt = performance.now()
    if (!q) return
    s.last = q
    s.zmMax = Math.max(s.zmMax, q.zm || 0); s.zlMax = Math.max(s.zlMax, q.zl || 0)
    s.shakeMax = Math.max(s.shakeMax, q.shakeMax || 0); s.shakeN = Math.max(s.shakeN, q.shakeN || 0)
    s.tsMin = Math.min(s.tsMin, q.ts == null ? 1 : q.ts); s.fxMax = Math.max(s.fxMax, q.fx || 0)
    s.padHits = Math.max(s.padHits, q.padHits || 0); s.pads = Math.max(s.pads, q.pads || 0); s.trailBoost = Math.max(s.trailBoost, q.trailBoost || 0)
    s.overtakes = Math.max(s.overtakes, q.overtakes || 0); s.finBursts = Math.max(s.finBursts, q.finBursts || 0); s.bumps = Math.max(s.bumps, q.bumps || 0)
    s.slowSeen = s.slowSeen || !!q.slowSeen
    if (q.state === 'count') s.partsCount = Math.max(s.partsCount, q.parts || 0)
    if (q.state === 'race' && !s.kickBoost && q.boostT > 0 && q.clock < 600) s.kickBoost = q.boostT
    if (q.finished && !s.finishedAt) s.finishedAt = performance.now()
  }, 40)
}

async function openRace (vp, o) {
  const p = await b.newPage()
  p.on('pageerror', e => errs.push(o.tag + ': ' + String(e).slice(0, 200)))
  if (o.reduced) await p.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
  await p.setViewport({ width: vp[0], height: vp[1], isMobile: vp[0] < 800, hasTouch: vp[0] < 800 })
  await p.goto(BASE + PATH + '/index.html' + (o.laps ? '?racelaps=' + o.laps : ''), { waitUntil: 'networkidle2', timeout: 60000 })
  await sleep(1200)
  await p.evaluate(o => { BlippiRace.select({ vehicle: o.vehicle, cat: o.cat, arena: o.arena, mode: o.mode }); BlippiRace.open(); BlippiRace.goto('pre') }, o)
  if (o.ghost) await p.evaluate(o => { // a recorded ghost: fast for 4 s, then slow, so the child starts behind it and overtakes it
    const ori = BlippiRace.oriNow(), g = BlippiRace.prep(BlippiRace.R[o.arena][ori]), pp = []
    for (let i = 0; i < 700; i++) { const t = i * 0.1, s = t < 4 ? 330 * t : 1320 + 150 * (t - 4), a = BlippiRace.pointAt(g, s), n = BlippiRace.pointAt(g, s + 5)
      pp.push(Math.round(a[0]), Math.round(a[1]), Math.round(Math.atan2(n[1] - a[1], n[0] - a[0]) * 100)) }
    Blippi.commit(st => { st.race = st.race || { best: {}, ghost: {}, runs: 0 }; st.race.ghost[o.arena + ':' + ori] = { t: 60000, v: o.vehicle, p: pp } })
  }, o)
  for (let i = 0; i < 80 && (await p.evaluate("!document.querySelector('[data-act=mulai-balap]') || document.querySelector('[data-act=mulai-balap]').disabled")); i++) await sleep(200)
  await p.evaluate(() => {
    const d = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'globalAlpha'); window.__badAlpha = 0
    Object.defineProperty(CanvasRenderingContext2D.prototype, 'globalAlpha', { configurable: true, get: d.get, set (v) { if (!(v >= 0 && v <= 1)) window.__badAlpha++; d.set.call(this, v) } })
  })
  await p.evaluate(SAMPLER)
  // idle baseline: the pre-race screen, nothing racing yet
  p.idleFps = 1000 / med(await p.evaluate(() => new Promise(r => { const a = []; let l = 0, n = 0; const f = t => { if (l) a.push(t - l); l = t; if (++n < 90) requestAnimationFrame(f); else r(a) }; requestAnimationFrame(f) })))
  await p.click('[data-act=mulai-balap]')
  return p
}
const bannerUp = (p, t) => p.evaluate(t => { const b = document.querySelector('.rbanner'); return !!b && b.textContent === t && +getComputedStyle(b).opacity > 0.95 }, t)
// banner shots: freeze the banner's own animation in its full-opacity phase so the picture shows the word as the child reads it, then let it finish
const shot = async (p, name, freeze) => {
  if (!SHOTS) return
  if (freeze) await p.evaluate(() => { const b = document.querySelector('.rbanner'); if (b) b.getAnimations().forEach(a => { a.pause(); a.currentTime = 450 }) })
  await p.screenshot({ path: `${SHOTS}/${name}.png` })
  if (freeze) await p.evaluate(() => { const b = document.querySelector('.rbanner'); if (b) b.getAnimations().forEach(a => a.play()) })
}

// the child's finger: hold the pointer on the road ahead (or on `target`), until the race finishes or `max` ms pass.
// `until` (async) can take screenshots at exciting moments; returns when the race is finished + results shown.
async function play (p, o, hooks = {}) {
  const t0 = Date.now()
  let down = false, shots = {}
  while (Date.now() - t0 < (o.max || 90000)) {
    const q = await p.evaluate(() => BlippiRace.qa())
    if (!q) break
    if (q.state === 'race') {
      let x = q.aim[0], y = q.aim[1]
      if (o.obstacle && !q.bumps) { const t = await p.evaluate(o => { const r = BlippiRace.R[o.arena][BlippiRace.oriNow()].obstacles[o.obstacle], c = r.reduce((a, v) => [a[0] + v[0] / r.length, a[1] + v[1] / r.length], [0, 0]); return c }, o); x = t[0] * q.k + q.ox; y = t[1] * q.k + q.oy }
      x = Math.max(8, Math.min(q.cw - 8, x)); y = Math.max(8, Math.min(q.ch - 8, y))
      await p.mouse.move(x, y)
      if (!down) { await p.mouse.down(); down = true }
    } else if (down) { await p.mouse.up(); down = false }
    if (hooks.tick) await hooks.tick(q, shots)
    if (q.finished) {
      const r = await p.evaluate(() => !!document.querySelector('[data-trip=result]'))
      if (r) break
    }
    await sleep(60)
  }
  if (down) await p.mouse.up()
  await sleep(150) // let the 40 ms sampler see the last DOM state
  return p.evaluate(() => ({ s: window.__s, q: BlippiRace.qa(), results: !!document.querySelector('[data-trip=result]'), bad: window.__badAlpha }))
}

// ======== A: portrait 390x844, passenger-jet, wonder-lab, LAWAN HANTU, 2 laps (the full race + fps + position) ========
console.log('A  390x844 passenger-jet / wonder-lab / hantu / 2 laps')
let A
{
  const o = { tag: 'A', vehicle: 'passenger-jet', cat: 'udara', arena: 'wonder-lab', mode: 'hantu', ghost: true, laps: 2 }
  const p = await openRace([390, 844], o)
  const got = {}
  A = await play(p, o, { tick: async (q) => {
    if (SHOTS) {
      if (q.state === 'count' && !got.c) { const c = await p.evaluate(() => (document.querySelector('.rcount') || {}).textContent); if (c === '2') { got.c = 1; await shot(p, 'A-390x844-countdown') } }
      if (q.zm > 0.3 && !got.b && await bannerUp(p, 'TURBO!')) { got.b = 1; await shot(p, 'A-390x844-turbo', 1) }
      if (/DEPAN/.test(q.banner || '') && !got.o) { const t = await p.evaluate(() => (document.querySelector('.rbanner') || {}).textContent); if (t && /DEPAN/.test(t)) { got.o = 1; await shot(p, 'A-390x844-position', 1) } }
      if (q.finished && q.ts < 1 && !got.f) { got.f = 1; await sleep(150); await shot(p, 'A-390x844-finish', 1) }
    }
  } })
  A.idleFps = p.idleFps
  await p.close()
}
{
  const s = A.s, q = A.q
  const seq = s.counts.map(x => x.split(':')[0]).join('>')
  console.log(`     counts ${seq}  banners ${JSON.stringify(s.banners)}  pads ${s.pads} hits ${s.padHits}  zmMax ${s.zmMax.toFixed(2)}  shakeN ${s.shakeN}  tsMin ${s.tsMin}  fxMax ${s.fxMax}  pos ${JSON.stringify(s.pos)}`)
  ok(/^3(>2)(>1)(>0)$/.test(seq) && s.counts.some(c => c === '0:JALAN!'), `F1 countdown shows 3 > 2 > 1 > JALAN! (got ${seq})`)
  ok(s.ring, 'F1 an opening ring accompanies each light (.rring)')
  ok(s.partsCount >= 3, `F1 exhaust puffs while the engine revs (${s.partsCount} particles before GO)`)
  ok(s.kickBoost > 0, `F1 a push off the line at GO (boostT ${s.kickBoost.toFixed ? s.kickBoost.toFixed(2) : s.kickBoost} in the first 0.6 s)`)
  ok(s.pads >= 3 && s.padHits >= 1, `F2 turbo pads on the lap (${s.pads}) and driven over (${s.padHits} hits)`)
  ok((s.banners['TURBO!'] || 0) > 0, 'F2 TURBO! banner shown')
  ok(s.zmMax > 0.6 && s.zlMax > 0.6, `F2 camera push-in ${s.zmMax.toFixed(2)} and speed lines ${s.zlMax.toFixed(2)} while boosting`)
  ok(s.trailBoost > 0, `F2 the vehicle trail grows while boosting (${s.trailBoost} boosted puffs)`)
  ok(s.shakeN >= 1 && s.shakeMax >= 3, `F3 camera kick on a pad / lap (${s.shakeN} kicks, peak ${s.shakeMax}px)`)
  ok(s.slowSeen && s.tsMin <= 0.35, `F4 finish in slow motion (time scale ${s.tsMin})`)
  ok(s.fxMax >= 3 && s.finBursts >= 3, `F4 confetti bursts at the line (${s.finBursts} bursts, ${s.fxMax} effects alive at once)`)
  ok((s.banners['FINIS!'] || 0) > 0, 'F4 FINIS! banner shown')
  ok(s.finishedAt && s.resultAt && s.resultAt - s.finishedAt >= 1200, `F4 results card waits for the finish to play out (${Math.round(s.resultAt - s.finishedAt)} ms after the line)`)
  ok((s.banners['PUTARAN 2!'] || 0) > 0, 'F5 PUTARAN 2! banner on the second lap')
  ok(s.pos['1'] && s.pos['2'] && s.overtakes >= 2, `F5 position chip showed both places and ${s.overtakes} overtakes were announced`)
  ok((s.banners['HANTU DI DEPAN!'] || 0) > 0 && (s.banners['KAMU DI DEPAN!'] || 0) > 0, 'F5 KAMU DI DEPAN! and HANTU DI DEPAN! banners')
  ok(q.finished && A.results, 'L2 the full 2-lap race finishes and shows its results')
  ok(A.bad === 0, `L6 no out-of-range globalAlpha during the whole race (${A.bad} bad assignments)`)
  const fps = 1000 / med(s.frames)
  console.log(`     fps median in race ${fps.toFixed(1)} (frames ${s.frames.length}), idle before the race ${A.idleFps.toFixed(1)}`)
  ok(fps >= 50, `L3 >= 50 fps median during the race at 390x844 (${fps.toFixed(1)}; idle baseline ${A.idleFps.toFixed(1)})`)
}

// ======== B: landscape 844x390, police-suv, kota-roda, a real bump, 1 lap ========
console.log('B  844x390 police-suv / kota-roda / waktu / 1 lap, steered into an obstacle')
{
  const o = { tag: 'B', vehicle: 'police-suv', cat: 'darat', arena: 'kota-roda', mode: 'waktu', laps: 1, obstacle: 1 }
  const p = await openRace([844, 390], o)
  let sh = 0
  const r = await play(p, o, { tick: async (q) => {
    if (SHOTS && q.zm > 0.3 && !(sh & 1) && await bannerUp(p, 'TURBO!')) { sh |= 1; await shot(p, 'B-844x390-turbo', 1) }
    if (SHOTS && q.finished && q.ts < 1 && !(sh & 2)) { sh |= 2; await sleep(150); await shot(p, 'B-844x390-finish', 1) }
  } })
  console.log(`     bumps ${r.s.bumps} shakeMax ${r.s.shakeMax} banners ${JSON.stringify(r.s.banners)}`)
  ok(r.s.bumps >= 1 && r.s.shakeMax >= 9, `F3 a bump kicks the camera hard (${r.s.bumps} bumps, peak ${r.s.shakeMax}px)`)
  ok(r.q.finished && r.results, 'L2 the landscape race finishes and shows its results')
  ok(r.bad === 0, `L6 no out-of-range globalAlpha in the landscape race (${r.bad} bad assignments)`)
  await p.close()
}

// ======== C: reduced motion 390x844, no shake / zoom / slow motion, still playable ========
console.log('C  390x844 reduced motion, 1 lap')
{
  const o = { tag: 'C', vehicle: 'speedboat', cat: 'air', arena: 'pelabuhan', mode: 'waktu', laps: 1, reduced: true }
  const p = await openRace([390, 844], o)
  const r = await play(p, o)
  const s = r.s
  console.log(`     banners ${JSON.stringify(s.banners)} pads hit ${s.padHits} zmMax ${s.zmMax} shakeN ${s.shakeN} tsMin ${s.tsMin} zlMax ${s.zlMax.toFixed(2)}`)
  ok(s.padHits >= 1 && (s.banners['TURBO!'] || 0) > 0, 'L4 pads still give a TURBO! banner (gentler, not absent)')
  ok(s.zmMax === 0 && s.shakeN === 0 && s.shakeMax === 0 && s.tsMin === 1 && !s.slowSeen, 'L4 no zoom, no shake, no slow motion')
  ok(s.zlMax > 0.1 && s.zlMax < 0.6, `L4 speed lines stay but softer (${s.zlMax.toFixed(2)})`)
  ok((s.banners['FINIS!'] || 0) > 0 && r.q.finished && r.results, 'L4 the race still plays to the finish and shows results')
  await p.close()
}

// ======== D: desktop 1280x800 (screenshots) + keyboard-only steering ========
console.log('D  1280x800 desktop, arrow keys')
{
  const o = { tag: 'D', vehicle: 'biplane', cat: 'udara', arena: 'taman-air', mode: 'waktu', laps: 1 }
  const p = await openRace([1280, 800], o)
  let sh = 0
  const t0 = Date.now()
  let r
  while (Date.now() - t0 < 90000) {
    const q = await p.evaluate(() => BlippiRace.qa())
    if (!q) break
    if (q.state === 'race') { // arrow keys toward the road ahead: left/right by the sign of the angle to the aim point
      const want = Math.atan2(q.aim[1] - q.vy, q.aim[0] - q.vx), d = Math.atan2(Math.sin(want - q.hd), Math.cos(want - q.hd))
      await p.keyboard.up('ArrowLeft'); await p.keyboard.up('ArrowRight')
      if (d > 0.12) await p.keyboard.down('ArrowRight'); else if (d < -0.12) await p.keyboard.down('ArrowLeft')
    }
    if (SHOTS && q.zm > 0.3 && !(sh & 1) && await bannerUp(p, 'TURBO!')) { sh |= 1; await shot(p, 'D-1280x800-turbo', 1) }
    if (SHOTS && q.finished && q.ts < 1 && !(sh & 2)) { sh |= 2; await sleep(150); await shot(p, 'D-1280x800-finish', 1) }
    if (q.finished && await p.evaluate(() => !!document.querySelector('[data-trip=result]'))) break
    await sleep(80)
  }
  r = await p.evaluate(() => ({ s: window.__s, q: BlippiRace.qa(), results: !!document.querySelector('[data-trip=result]') }))
  ok(r.q.finished && r.results, 'L2 a race steered with the arrow keys alone finishes')
  ok(r.s.padHits >= 1 || r.s.pads >= 3, `F2 pads exist on the desktop plate too (${r.s.pads})`)
  await p.close()
}

// ======== E: L7 the big word and Blippi's bubble never overlap (landscape 844x390 had "Oops" on TURBO!) ========
console.log('E  L7 banner vs bubble at 844x390, 390x844, 1280x800, both orders')
for (const vp of [[844, 390], [390, 844], [1280, 800]]) {
  const o = { tag: 'E', vehicle: 'police-suv', cat: 'darat', arena: 'kota-roda', mode: 'waktu', laps: 1 }
  const p = await openRace(vp, o)
  for (let i = 0; i < 60 && (await p.evaluate(() => BlippiRace.qa().state)) !== 'race'; i++) await sleep(200)
  // the countdown word (JALAN!) fades first: a turbo pad is never reached while it is up
  for (let i = 0; i < 30 && await p.evaluate(() => { const c = document.querySelector('.rcount'); return !!c && !!c.textContent && +getComputedStyle(c).opacity > 0.05 }); i++) await sleep(200)
  for (const order of ['say-first', 'banner-first']) {
    const r = await p.evaluate(order => {
      const ui = BlippiRace.ui(), say = () => ui.say('Oops, pelan-pelan ya!'), ban = () => ui.banner('TURBO!', 'turbo')
      if (order === 'say-first') { say(); ban() } else { ban(); say() }
      const b = document.querySelector('.rbanner'), s = document.querySelector('.tsay')
      b.getAnimations().forEach(a => { a.pause(); a.currentTime = a.effect.getTiming().duration * 0.14 })   // the word at its peak, scale(1.06)
      s.style.transition = 'none'; s.getBoundingClientRect()
      const br = b.getBoundingClientRect(), sr = s.getBoundingClientRect(), G = 6, hit = br.left < sr.right + G && br.right > sr.left - G && br.top < sr.bottom + G && br.bottom > sr.top - G   // 6 px air between them
      return { hit, inside: br.left >= 0 && br.right <= innerWidth && br.top >= 0 && br.bottom <= innerHeight, b: [br.left, br.top, br.right, br.bottom].map(Math.round), s: [sr.left, sr.top, sr.right, sr.bottom].map(Math.round) }
    }, order)
    ok(!r.hit && r.inside, `L7 ${vp.join('x')} ${order}: TURBO! ${r.b} clear of the bubble ${r.s}, inside the screen`)
    if (SHOTS && order === 'say-first') await shot(p, `E-${vp.join('x')}-bubble-banner`)
    await sleep(1200)
  }
  await p.close()
}

ok(errs.length === 0, 'L2 0 page errors ' + errs.slice(0, 3).join(' | '))
await b.close()
console.log(`qa-race-seru ${PATH}: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
