// qa-blippi-race-weather.mjs — BALAPAN arena race carries Dunia's shared weather layer (owner 2026-12-12: "speedline ...
// balapan di blippi"). Laws:
//   W1 during a race the arena holds one canvas[data-dunia-weather] (wind on land arenas, rain on taman-air),
//      pointer-events none, over the track and under the HUD (z-index below every HUD child)
//   W2 leaving the race removes it and its loop stops (no canvas left, DuniaWeather frame count stops growing)
//   W3 0 page errors
// Server: a root holding game1/ and Dunia-Emosi/ side by side.   QA_BASE=http://127.0.0.1:8090 node tools/qa-blippi-race-weather.mjs
import puppeteer from 'puppeteer'
const BASE = (process.env.QA_BASE || 'http://127.0.0.1:8090').replace(/\/$/, '')
const SHOTS = process.env.QA_SHOTS || ''
const sleep = ms => new Promise(r => setTimeout(r, ms))
let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('  ok ' + m) } else { fail++; console.log('  ✗ ' + m) } }
const b = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] })
for (const [vehicle, cat, arena, want] of [['passenger-jet', 'udara', 'wonder-lab', 'wind'], ['floatplane', 'udara', 'taman-air', 'rain']]) {
  const p = await b.newPage(), errs = []
  p.on('pageerror', e => errs.push(String(e).slice(0, 160)))
  await p.setViewport({ width: 844, height: 390, isMobile: true, hasTouch: true })
  await p.goto(BASE + '/game1/index.html', { waitUntil: 'networkidle2', timeout: 60000 })
  await sleep(1200)
  await p.evaluate((o) => { BlippiRace.select({ vehicle: o.vehicle, cat: o.cat, arena: o.arena, mode: 'bebas' }); BlippiRace.open(); BlippiRace.goto('pre') }, { vehicle, cat, arena })
  for (let i = 0; i < 60 && (await p.evaluate("!document.querySelector('[data-act=mulai-balap]') || document.querySelector('[data-act=mulai-balap]').disabled")); i++) await sleep(200)
  await p.click('[data-act=mulai-balap]').catch(() => {})
  await sleep(4500)
  const w1 = await p.evaluate(() => {
    const cs = [...document.querySelectorAll('canvas[data-dunia-weather]')], c = cs[0]
    if (!c) return { n: 0 }
    const host = c.parentNode, z = +getComputedStyle(c).zIndex || 0
    const hud = [...host.children].filter(e => e !== c && e.tagName !== 'CANVAS' && getComputedStyle(e).position !== 'static')
    const r = c.getBoundingClientRect()
    return { n: cs.length, mode: c.getAttribute('data-dunia-weather'), pe: getComputedStyle(c).pointerEvents, w: Math.round(r.width), h: Math.round(r.height),
      under: hud.every(e => { const ze = +getComputedStyle(e).zIndex || 0; return ze > z || (ze === z && (c.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING)) }), frames: window.DuniaWeather.stats().frames }
  })
  ok(w1.n === 1 && w1.mode === want && w1.pe === 'none' && w1.w > 300 && w1.h > 200 && w1.under && w1.frames > 10,
    `${arena} W1 one weather canvas during the race: ${JSON.stringify(w1)}`)
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/blippi-race-${arena}.png` })
  await p.evaluate(() => BlippiRace.goto('arena'))
  await sleep(400)
  const f0 = await p.evaluate(() => window.DuniaWeather.stats().frames)
  await sleep(800)
  const w2 = await p.evaluate(f0 => ({ left: document.querySelectorAll('canvas[data-dunia-weather]').length, grew: window.DuniaWeather.stats().frames - f0 }), f0)
  ok(w2.left === 0 && w2.grew === 0, `${arena} W2 leaving the race removes the layer and stops its loop (${JSON.stringify(w2)})`)
  ok(errs.length === 0, `${arena} W3 0 page errors ${errs.slice(0, 2)}`)
  await p.close()
}
await b.close()
console.log(`qa-blippi-race-weather: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
