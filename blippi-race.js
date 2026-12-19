/* G32 Blippi -- BALAPAN: arena racing core (state machine, simulation, canvas draw, peek cycle, ghost, save). UI is in blippi-race-ui.js.
 * Contract (docs/CLAUDE-HANDOFF-COMPLETE.md section 6): start/respawn in `standard`; 6000 ms cycle 30% standard / 70% blippi_peek; 120 ms crossfade of
 * the SAME logical view; both layers switch to the new view together when the heading changes; clock resets on countdown / respawn / hide / restart and
 * only runs while driving input is live; reduced motion = instantaneous matched-angle swap at 30%.
 * Routes (centerline / width / start / obstacles / occluders / HUD) are AUTHORED in data/blippi-race-routes.js and never inferred from pixels. */
(function (w) {
  'use strict'
  var RD = w.BlippiRaceData
  var RR = w.BlippiRaceRoutes
  var V = w.BlippiVFX || {}
  var NAMES = { ambulance: 'AMBULANS', 'fire-engine': 'MOBIL PEMADAM', 'police-suv': 'MOBIL POLISI', 'recycling-truck': 'TRUK DAUR ULANG', 'school-bus': 'BUS SEKOLAH',
    biplane: 'PESAWAT SAYAP DUA', floatplane: 'PESAWAT LAUT', 'light-plane': 'PESAWAT KECIL', 'passenger-jet': 'PESAWAT PENUMPANG', turboprop: 'PESAWAT BALING-BALING',
    sailboat: 'KAPAL LAYAR', speedboat: 'KAPAL CEPAT', submarine: 'KAPAL SELAM', tugboat: 'KAPAL TUNDA', workboat: 'KAPAL KERJA' }
  var ANAMES = { 'kota-roda': 'Kota Roda', 'taman-air': 'Taman Air', 'eco-park': 'Eco Park', 'kebun-ceria': 'Kebun Ceria', pelabuhan: 'Pelabuhan', 'wonder-lab': 'Wonder Lab', 'hutan-lumpur': 'Hutan Lumpur', konstruksi: 'Konstruksi' }
  var VIEWS = RD.views
  var CYCLE = RD.peek.default_cycle_ms
  var STD_MS = CYCLE * RD.peek.standard_ratio
  var XFADE = 120
  var SPEED = 250
  var TURN = 3.4
  var ZOOM = 0.09 // camera push-in while boosting, as a fraction of the base zoom
  var PADS = [0.2, 0.5, 0.8] // turbo pads, as a fraction of the lap
  var cache = {}
  var R = null // live race
  var raf = 0
  var UI = null
  var down = null

  function B () { return w.Blippi }
  function reduced () { return !!(w.matchMedia && w.matchMedia('(prefers-reduced-motion: reduce)').matches) }
  function clamp (v, a, b) { return v < a ? a : v > b ? b : v }
  function vehicle (id) { for (var i = 0; i < RD.vehicles.length; i++) if (RD.vehicles[i].id === id) return RD.vehicles[i]; return null }
  function arenaRec (id) { for (var i = 0; i < RD.arenas.length; i++) if (RD.arenas[i].id === id) return RD.arenas[i]; return null }
  function oriNow () { return w.innerWidth < w.innerHeight ? 'portrait' : 'landscape' }
  function vurl (id, state, view) { return 'assets/race/' + id + '/' + state + '-' + view + '.webp' }
  function aurl (id, ori) { return 'assets/arena/' + id + '-' + ori + '.webp' }

  function load (urls, cb) {
    var left = 0
    var done = false
    urls.forEach(function (u) { if (cache[u] === undefined) left++ })
    if (!left) { cb(); return }
    urls.forEach(function (u) {
      if (cache[u] !== undefined) return
      var im = new Image()
      im.onload = function () { cache[u] = im; if (--left === 0 && !done) { done = true; cb() } }
      im.onerror = function () { cache[u] = false; if (--left === 0 && !done) { done = true; cb() } }
      im.src = u
    })
  }
  function vehicleUrls (id) {
    var o = []
    VIEWS.forEach(function (v) { o.push(vurl(id, 'standard', v)); o.push(vurl(id, 'blippi_peek', v)) })
    return o
  }

  /* ---------- route geometry ---------- */
  function prep (route) {
    var pts = route.centerline
    var cum = [0]
    var i
    for (i = 0; i < pts.length; i++) {
      var a = pts[i]
      var b = pts[(i + 1) % pts.length]
      cum.push(cum[i] + Math.hypot(b[0] - a[0], b[1] - a[1]))
    }
    return { pts: pts, cum: cum, L: cum[pts.length], n: pts.length, tw: route.trackWidth, obs: route.obstacles, occ: route.occluders, start: route.start }
  }
  // nearest point on the loop within a window of segments around `hint` (so a shortcut across the infield never counts)
  function nearest (g, x, y, hint) {
    var best = 1e9
    var out = { d: 0, s: 0, seg: hint, px: 0, py: 0, tx: 1, ty: 0 }
    var k
    for (k = -3; k <= 4; k++) {
      var si = ((hint + k) % g.n + g.n) % g.n
      var a = g.pts[si]
      var b = g.pts[(si + 1) % g.n]
      var dx = b[0] - a[0]
      var dy = b[1] - a[1]
      var l2 = dx * dx + dy * dy
      var t = l2 ? clamp(((x - a[0]) * dx + (y - a[1]) * dy) / l2, 0, 1) : 0
      var qx = a[0] + dx * t
      var qy = a[1] + dy * t
      var d = Math.hypot(x - qx, y - qy)
      if (d < best) { best = d; out = { d: d, s: g.cum[si] + t * Math.sqrt(l2), seg: si, px: qx, py: qy, tx: dx / Math.sqrt(l2 || 1), ty: dy / Math.sqrt(l2 || 1) } }
    }
    return out
  }
  function pointAt (g, s) {
    s = ((s % g.L) + g.L) % g.L
    var i = 0
    while (i < g.n - 1 && g.cum[i + 1] <= s) i++
    var a = g.pts[i]
    var b = g.pts[(i + 1) % g.n]
    var l = g.cum[i + 1] - g.cum[i]
    var t = l ? (s - g.cum[i]) / l : 0
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
  }
  function inPoly (poly, x, y) {
    var c = false
    var i
    var j = poly.length - 1
    for (i = 0; i < poly.length; i++) {
      if ((poly[i][1] > y) !== (poly[j][1] > y) && x < (poly[j][0] - poly[i][0]) * (y - poly[i][1]) / (poly[j][1] - poly[i][1]) + poly[i][0]) c = !c
      j = i
    }
    return c
  }

  /* ---------- view selection (matched angle, mirror east) ---------- */
  function viewFor (heading) {
    var vx = Math.cos(heading)
    var vy = Math.sin(heading)
    var th = Math.atan2(Math.abs(vx), vy) * 180 / Math.PI // 0 = toward camera (south), 180 = away (north)
    var best = 0
    var bd = 999
    var i
    for (i = 0; i < VIEWS.length; i++) {
      var d = Math.abs(th - RD.angles[VIEWS[i]])
      if (d < bd) { bd = d; best = i }
    }
    return { view: VIEWS[best], mirror: vx > 0.05 } // native side/3-4 art faces left, so heading east is the mirrored case
  }

  /* ---------- turbo pads, ghost progress, shake ---------- */
  function nearObstacle (g, x, y, pad) {
    var i
    for (i = 0; i < g.obs.length; i++) {
      if (inPoly(g.obs[i], x, y)) return true
      var poly = g.obs[i]
      var q
      for (q = 0; q < poly.length; q++) if (Math.hypot(poly[q][0] - x, poly[q][1] - y) < pad) return true
    }
    return false
  }
  function makePads (g) { // authored fractions of the lap, nudged along the road when an obstacle sits on one; never inferred from pixels
    var out = []
    PADS.forEach(function (f) {
      var s = f * g.L
      var tries = 0
      var pt = pointAt(g, s)
      while (nearObstacle(g, pt[0], pt[1], 90) && tries++ < 8) { s += 0.02 * g.L; pt = pointAt(g, s) }
      var nx = pointAt(g, s + 6)
      out.push({ x: pt[0], y: pt[1], a: Math.atan2(nx[1] - pt[1], nx[0] - pt[0]), s: s, cd: 0, hit: 0 })
    })
    return out
  }
  function ghostProgress (g, p) { // arc length of every recorded ghost sample, unwrapped over laps, so "who is ahead" is a subtraction
    var out = []
    var seg = 0
    var prev = 0
    var i
    for (i = 0; i + 2 < p.length; i += 3) {
      var nr = nearest(g, p[i], p[i + 1], seg)
      seg = nr.seg
      var cur = nr.s + Math.floor(prev / g.L) * g.L
      if (cur - prev < -g.L / 2) cur += g.L
      else if (cur - prev > g.L / 2) cur -= g.L
      prev = Math.max(prev, cur)
      out.push(prev)
    }
    return out
  }
  function kick (amp) { // camera shake, screen px; reduced motion never shakes
    if (!R || reduced()) return
    R.shake = Math.max(R.shake, amp)
    R.shakeN++
    R.shakeMax = Math.max(R.shakeMax, amp)
  }
  function banner (text, kind) {
    if (!R) return
    R.st.banners++
    R.st.last = text
    if (UI && UI.banner) UI.banner(text, kind)
  }
  function turbo (r, secs) {
    r.boostT = Math.max(r.boostT, secs)
    r.speed = Math.max(r.speed, SPEED * 1.05)
    B().sfx('boost')
    spawnFx('speed', r.x, r.y, 260)
  }

  /* ---------- start / loop ---------- */
  function start (o) {
    stop()
    var ori = oriNow()
    var route = RR[o.arena] && RR[o.arena][ori]
    if (!route) return false
    var g = prep(route)
    var veh = vehicle(o.vehicle)
    var cv = o.canvas
    var laps = o.laps || 2
    var mm = /[?&]racelaps=([0-9.]+)/.exec(w.location.search)
    if (mm) laps = parseFloat(mm[1])
    R = {
      o: o, g: g, ori: ori, veh: veh, cv: cv, c: cv.getContext('2d'), mode: o.mode, laps: laps, W: ori === 'portrait' ? 941 : 1672, H: ori === 'portrait' ? 1672 : 941,
      state: 'count', x: g.start.x, y: g.start.y, hd: g.start.dir * Math.PI / 180, speed: 0, seg: 0, s: 0, sPrev: 0, lap: 0, lapT: 0, laptimes: [], t: 0, clock: 0,
      slowT: 0, bumpCool: 0, view: 'front', mirror: false, blend: 0, off: false, wrong: 0, fx: [], rec: [], recT: 0, ghost: null, ghostT: 0, finished: false,
      in: { down: false, px: 0, py: 0, kx: 0 }, k: 1, ox: 0, oy: 0, zc: 1, camX: 0, camY: 0, cvx: 0, cvy: 0, roll: 0, pt: [], ptN: 0, ptT: 0, boostT: 0, zb: 1, zm: 0, zl: 0, shake: 0, shakeN: 0, shakeMax: 0, ts: 1, slowSeen: false, pads: [], padHits: 0, st: { banners: 0, last: '', trailBoost: 0, overtakes: 0, kick: 0, zmMax: 0, finBursts: 0 }, lead: null, gs: null, leadSign: 0, leadT: 0, fbT: 0, mini: null, vh: 0, cw: 0, ch: 0, work: [], bumps: 0, input: false
    }
    var vv = viewFor(R.hd)
    R.view = vv.view
    R.mirror = vv.mirror
    R.pads = makePads(g)
    if (R.mode === 'hantu') {
      var gh = (B().state().race.ghost || {})[o.arena + ':' + ori]
      if (gh && gh.p && gh.p.length > 6) { R.ghost = gh; R.gs = ghostProgress(g, gh.p) }
    }
    bind(cv)
    resize()
    last = 0
    raf = w.requestAnimationFrame(frame)
    return true
  }
  function stop () {
    if (raf) w.cancelAnimationFrame(raf)
    raf = 0
    if (R && R.cv) unbind(R.cv)
    R = null
  }
  function resize () {
    if (!R) return
    var p = R.cv.parentNode.getBoundingClientRect()
    var cw = Math.max(200, Math.round(p.width))
    var ch = Math.max(200, Math.round(p.height))
    var dpr = Math.min(w.devicePixelRatio || 1, 1.25)
    R.cv.width = Math.round(cw * dpr)
    R.cv.height = Math.round(ch * dpr)
    R.cv.style.width = cw + 'px'
    R.cv.style.height = ch + 'px'
    R.dpr = dpr
    R.cw = cw
    R.ch = ch
    R.k = Math.min(cw / R.W, ch / R.H)
    R.ox = (cw - R.W * R.k) / 2
    R.oy = (ch - R.H * R.k) / 2
    R.zb = R.k * 2.1 // follow camera: the plate is drawn ~2x larger than the fit-to-screen size
    R.zc = R.zb * (1 + ZOOM * R.zm) // boost / finish push the camera in a little (never under reduced motion)
    R.mini = null
    if (!R.camInit) { R.camInit = true; R.camX = R.x; R.camY = R.y; camTarget(R, 1); R.camX = R.tx; R.camY = R.ty }
  }
  w.addEventListener('resize', function () {
    if (!R) return
    if (oriNow() !== R.ori) { if (UI && UI.orientationChanged) UI.orientationChanged(); return }
    resize()
  })

  // camera: look-ahead along the heading, vehicle held in the lower-middle third, clamped to the plate, critically damped (SmoothDamp)
  function camTarget (r, snap) {
    var hw = r.cw / (2 * r.zc)
    var hh = r.ch / (2 * r.zc)
    var look = 110
    var tx = r.x + Math.cos(r.hd) * look
    var ty = r.y + Math.sin(r.hd) * look - r.ch * 0.1 / r.zc
    r.tx = clamp(tx, hw, r.W - hw)
    r.ty = clamp(ty, hh, r.H - hh)
    void snap
  }
  function camStep (r, dt) {
    camTarget(r)
    var om = 5.5 // rad/s, critical damping
    var x = om * dt
    var e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x)
    var dx = r.camX - r.tx
    var dy = r.camY - r.ty
    var tx = (r.cvx + om * dx) * dt
    var ty = (r.cvy + om * dy) * dt
    r.cvx = (r.cvx - om * tx) * e
    r.cvy = (r.cvy - om * ty) * e
    r.camX = r.tx + (dx + tx) * e
    r.camY = r.ty + (dy + ty) * e
    var hw = r.cw / (2 * r.zc)
    var hh = r.ch / (2 * r.zc)
    r.camX = clamp(r.camX, hw, r.W - hw)
    r.camY = clamp(r.camY, hh, r.H - hh)
  }

  // boost / finish visuals: speed lines, a small push-in of the camera, shake decay, finish confetti. Eased, transform-free maths only.
  function fxStep (r, dt, rdt) {
    var hot = (r.boostT > 0 || (r.finished && r.state === 'settle')) ? 1 : 0
    var rm = reduced()
    r.zl += (hot * (rm ? 0.5 : 1) - r.zl) * Math.min(1, dt * 7) // speed lines stay, softer, under reduced motion
    r.zm += ((rm ? 0 : hot) - r.zm) * Math.min(1, dt * 5) // no zoom under reduced motion
    if (r.zm < 0.001) r.zm = 0
    r.st.zmMax = Math.max(r.st.zmMax, r.zm)
    var zc = r.zb * (1 + ZOOM * r.zm)
    r.zc = zc
    r.shake *= Math.exp(-rdt * 7)
    if (r.shake < 0.15) r.shake = 0
    if (r.finished) {
      r.fbT += rdt
      var due = [0.2, 0.45, 0.75]
      if (r.st.finBursts < due.length && r.fbT >= due[r.st.finBursts]) {
        var k = r.st.finBursts++
        spawnFx('confetti', r.x + (k - 1) * 170, r.y - 140 - k * 24, 330)   // above the vehicle: over it, the confetti washed the car out
        if (k === 1) spawnFx('gold-star', r.x, r.y - 190, 300)
      }
    }
  }

  var last = 0
  function frame (ts) {
    raf = 0
    if (!R) return
    var rdt = last ? Math.min(0.05, (ts - last) / 1000) : 0.016
    last = ts
    var w0 = w.performance.now()
    // finish: the last moments run in slow motion (a gentler, un-slowed finish under reduced motion)
    R.ts = R.finished && !reduced() ? 0.3 : 1
    if (R.ts < 1) R.slowSeen = true
    var dt = rdt * R.ts
    if (R.state === 'race' || R.state === 'settle') step(dt)
    else if (R.state === 'count' && !reduced()) { R.ptT -= rdt; if (R.ptT <= 0) { R.ptT = 0.09; emit(R) } } // the engine revs while the lights count down
    R.t += dt
    fxStep(R, dt, rdt)
    camStep(R, dt)
    draw(dt)
    if (UI && UI.tick) UI.tick(R)
    R.work.push(w.performance.now() - w0)
    if (R.work.length > 240) R.work.shift()
    raf = w.requestAnimationFrame(frame)
  }

  function begin () { // driving input becomes live: the 30/70 clock starts here
    if (!R) return
    R.state = 'race'
    R.clock = 0
    R.input = true
    R.blend = 0
    R.lapT = 0
    R.t0 = R.t
    R.recT = 0
    R.rec = []
    R.ghostT = 0
    R.st.kick++ // the lights go out: a short push off the line
    R.boostT = 0.9
    R.speed = SPEED * 0.6
  }

  function step (dt) {
    var r = R
    var g = r.g
    if (r.state === 'race') { r.clock += dt * 1000; r.lapT += dt }
    r.bumpCool = Math.max(0, r.bumpCool - dt)
    r.slowT = Math.max(0, r.slowT - dt)
    // ---- steering: finger follows, keys rotate, otherwise the invisible hand eases toward the route
    var near = nearest(g, r.x, r.y, r.seg)
    var want = null
    if (r.input && r.in.down) want = Math.atan2(r.in.py - r.y, r.in.px - r.x)
    var rt = Math.atan2(near.ty, near.tx)
    if (r.input && r.in.kx) { r.hd += r.in.kx * 2.6 * dt } else if (want != null) {
      var dd = Math.atan2(Math.sin(want - r.hd), Math.cos(want - r.hd))
      r.hd += clamp(dd, -TURN * dt, TURN * dt)
    } else {
      var d2 = Math.atan2(Math.sin(rt - r.hd), Math.cos(rt - r.hd))
      r.hd += clamp(d2, -1.2 * dt, 1.2 * dt)
    }
    var half = g.tw / 2
    r.off = near.d > half * 1.05
    if (r.off) { // friendly nudge: lean toward the road, never a stop
      var toR = Math.atan2(near.py - r.y, near.px - r.x)
      var d3 = Math.atan2(Math.sin(toR - r.hd), Math.cos(toR - r.hd))
      r.hd += clamp(d3, -1.6 * dt, 1.6 * dt)
    }
    var target = SPEED * (r.off ? 0.55 : 1) * (r.slowT > 0 ? 0.45 : 1) * (r.boostT > 0 ? 1.35 : 1) * (r.state === 'settle' ? 0.5 : 1)
    r.speed += (target - r.speed) * Math.min(1, dt * 4)
    r.x += Math.cos(r.hd) * r.speed * dt
    r.y += Math.sin(r.hd) * r.speed * dt
    if (near.d > g.tw * 1.25) { // gentle pull so nobody drifts into the scenery
      r.x += (near.px - r.x) * Math.min(1, dt * 1.8)
      r.y += (near.py - r.y) * Math.min(1, dt * 1.8)
    }
    r.x = clamp(r.x, 10, r.W - 10)
    r.y = clamp(r.y, 10, r.H - 10)
    near = nearest(g, r.x, r.y, r.seg)
    r.seg = near.seg
    // turbo pads: drive over one and the whole screen leans forward
    var pi
    for (pi = 0; pi < r.pads.length; pi++) {
      var pd = r.pads[pi]
      pd.cd = Math.max(0, pd.cd - dt)
      if (pd.cd <= 0 && r.state === 'race' && Math.hypot(r.x - pd.x, r.y - pd.y) < Math.max(46, g.tw * 0.42)) {
        pd.cd = 2.2
        pd.hit++
        r.padHits++
        turbo(r, 1.3)
        kick(3.5)
        banner('TURBO!', 'turbo')
      }
    }
    // progress along the route (monotonic window, jump-guarded)
    var cur = near.s + Math.floor(r.sPrev / g.L) * g.L
    var diff = cur - r.sPrev
    if (diff < -g.L / 2) cur += g.L
    else if (diff > g.L / 2) cur -= g.L
    if (Math.abs(cur - r.sPrev) < 220) r.s = Math.max(r.s - 40, cur) // small backing up is fine
    r.sPrev = r.s
    // wrong way hint (no penalty)
    var dot = Math.cos(r.hd) * near.tx + Math.sin(r.hd) * near.ty
    r.wrong = dot < -0.3 ? r.wrong + dt : Math.max(0, r.wrong - dt * 2)
    // soft obstacles
    var i
    for (i = 0; i < g.obs.length; i++) {
      if (r.bumpCool <= 0 && inPoly(g.obs[i], r.x, r.y)) { r.bumpCool = 1.4; r.slowT = 0.9; r.bumps++; B().sfx('bump'); spawnFx('dust', r.x, r.y, 150); kick(9); if (UI && UI.say) UI.say('Oops, pelan-pelan ya!') }
    }
    // tilt into turns (damped), speed-class particles
    var turn = (r.hd - (r.hdPrev == null ? r.hd : r.hdPrev))
    turn = Math.atan2(Math.sin(turn), Math.cos(turn)) / Math.max(dt, 0.001)
    r.hdPrev = r.hd
    r.roll += (clamp(turn * 0.07, -0.22, 0.22) - r.roll) * Math.min(1, dt * 8)
    r.boostT = Math.max(0, r.boostT - dt)
    r.ptT -= dt
    if (r.ptT <= 0 && r.speed > 40) { r.ptT = r.off ? 0.03 : (r.boostT > 0 ? 0.03 : 0.05); emit(r) }
    // laps
    var lapNow = Math.floor(r.s / g.L)
    if (lapNow > r.lap && r.state === 'race') {
      r.lap = lapNow
      r.laptimes.push(r.lapT)
      r.lapT = 0
      spawnFx('spark', r.x, r.y, 170)
      r.boostT = 1.4
      r.slowT = 0
      B().sfx('boost')
      spawnFx('speed', r.x, r.y, 260)
      kick(4)
      if (r.mode !== 'bebas' && r.s >= r.laps * g.L - 1) { finish(); return }
      banner('PUTARAN ' + (r.lap + 1) + '!', 'lap')
    }
    if (r.mode !== 'bebas' && r.state === 'race' && r.s >= r.laps * g.L) { finish(); return }
    // ghost + record
    r.recT += dt
    if (r.recT >= 0.1 && r.state === 'race') { r.recT -= 0.1; r.rec.push(Math.round(r.x), Math.round(r.y), Math.round(r.hd * 100)) }
    r.ghostT += dt
    if (r.ghost && r.state === 'race') {
      var gi = Math.floor(r.clock / 100) * 3
      if (gi + 2 < r.ghost.p.length) {
        var gh = r.ghost.p
        var gv = viewFor(gh[gi + 2] / 100)
        r.ghostPose = { x: gh[gi], y: gh[gi + 1], view: gv.view, mirror: gv.mirror }
      } else r.ghostPose = null
      overtake(r)
    }
    // peek blend: target 1 (peek) during the last 70% of each 6 s cycle
    var phase = r.clock % CYCLE
    var tgt = phase >= STD_MS ? 1 : 0
    var vv = viewFor(r.hd)
    r.view = vv.view
    r.mirror = vv.mirror
    if (reduced()) r.blend = tgt
    else r.blend += clamp(tgt - r.blend, -dt / (XFADE / 1000), dt / (XFADE / 1000))
  }

  // rival overtakes (LAWAN HANTU): who is ahead is a subtraction of arc lengths; a change of sign (with a margin so it never flickers) is announced
  function overtake (r) {
    if (!r.gs || !r.gs.length) return
    var gi = Math.min(r.gs.length - 1, Math.floor(r.clock / 100))
    r.lead = r.s - r.gs[gi]
    if (r.clock < 1500) return // let JALAN! have the screen; the first position call comes right after
    var sign = r.lead > 30 ? 1 : r.lead < -30 ? -1 : 0
    r.leadT -= 1 / 60
    if (sign && sign !== r.leadSign) {
      var first = r.leadSign === 0
      r.leadSign = sign
      if (r.leadT <= 0 || first) {
        r.leadT = 2
        r.st.overtakes++
        banner(sign > 0 ? 'KAMU DI DEPAN!' : 'HANTU DI DEPAN!', sign > 0 ? 'lead' : 'chase')
        if (sign > 0) { spawnFx('spark', r.x, r.y, 190); kick(3) }
      }
    }
  }

  function finish () {
    if (!R || R.finished) return
    R.finished = true
    spawnFx('gold-star', R.x, R.y - 40, 360); spawnFx('confetti', R.x - 120, R.y, 340); spawnFx('confetti', R.x + 120, R.y, 340); B().sfx('win')
    R.state = 'settle'
    R.input = false
    R.in.down = false
    R.finishAt = R.t
    banner('FINIS!', 'finis')
    if (UI && UI.finish) UI.finish(R)
  }

  // pooled particles (no per-frame allocation): road = dust, aircraft = contrail, watercraft = wake foam
  function emit (r) {
    var cat = r.veh.category
    var i = r.ptN++ % 48
    var p = r.pt[i] || (r.pt[i] = {})
    var back = r.hd + Math.PI
    p.x = r.x + Math.cos(back) * 34 + (Math.random() - 0.5) * 12
    p.y = r.y + Math.sin(back) * 34 + 8 + (Math.random() - 0.5) * 12
    p.t = 0
    p.d = cat === 'aircraft' ? 0.9 : 0.6
    p.r = cat === 'aircraft' ? 7 : 10
    p.g = cat === 'aircraft' ? 22 : (cat === 'watercraft' ? 18 : 14)
    p.a = cat === 'road-service' ? (r.off ? 0.55 : 0.28) : 0.5
    p.c = cat === 'road-service' ? '#EFE3C8' : '#FFFFFF'
    if (r.boostT > 0) { // the signature trail turns bigger and warmer while boosting: contrail, dust cloud, wake
      p.r *= 1.35
      p.a = Math.min(0.55, p.a + 0.08)
      p.d *= 1.25
      p.c = cat === 'road-service' ? '#F6D9A0' : (cat === 'aircraft' ? '#FFF1D6' : '#E4F4FF')
      r.st.trailBoost++
    }
  }
  function drawParts (c) {
    var i
    for (i = 0; i < R.pt.length; i++) {
      var p = R.pt[i]
      if (!p || p.t >= p.d) continue
      p.t += 0.0167
      if (p.t >= p.d) continue // expire BEFORE the alpha maths: u > 1 gives a negative alpha, Canvas ignores it and keeps 1 = one opaque white disc on the puff's last frame
      var u = p.t / p.d
      c.globalAlpha = p.a * (1 - u)
      c.fillStyle = p.c
      c.beginPath()
      c.arc(p.x, p.y - u * p.g * 0.3, p.r + u * p.g, 0, 6.3)
      c.fill()
    }
    c.globalAlpha = 1
  }
  function drawMini (c) {
    var r = R
    var mw = Math.round(Math.min(r.cw, r.ch) * 0.26)
    var mh = Math.round(mw * r.H / r.W)
    var mk = mw / r.W
    var mx = r.cw - mw - 12
    var my = r.ch - mh - 12
    c.setTransform(r.dpr, 0, 0, r.dpr, 0, 0)
    c.fillStyle = 'rgba(255,246,226,.88)'
    c.strokeStyle = '#fff'
    c.lineWidth = 3
    c.beginPath(); c.roundRect ? c.roundRect(mx - 4, my - 4, mw + 8, mh + 8, 12) : c.rect(mx - 4, my - 4, mw + 8, mh + 8); c.fill(); c.stroke()
    c.strokeStyle = '#8FA0BE'
    c.lineWidth = Math.max(3, r.g.tw * mk)
    c.lineJoin = 'round'
    c.beginPath()
    var q
    for (q = 0; q < r.g.n; q++) { var pp = r.g.pts[q]; if (q) c.lineTo(mx + pp[0] * mk, my + pp[1] * mk); else c.moveTo(mx + pp[0] * mk, my + pp[1] * mk) }
    c.closePath(); c.stroke()
    c.strokeStyle = '#13318A'; c.lineWidth = 1.5; c.stroke()
    var hw = r.cw / (2 * r.zc), hh = r.ch / (2 * r.zc)
    c.strokeStyle = 'rgba(244,118,26,.9)'; c.lineWidth = 2
    c.strokeRect(mx + (r.camX - hw) * mk, my + (r.camY - hh) * mk, hw * 2 * mk, hh * 2 * mk)
    c.fillStyle = '#F4761A'; c.strokeStyle = '#fff'; c.lineWidth = 2
    c.beginPath(); c.arc(mx + r.x * mk, my + r.y * mk, 6, 0, 6.3); c.fill(); c.stroke()
    c.fillStyle = '#fff'; c.beginPath(); c.arc(mx + r.g.start.x * mk, my + r.g.start.y * mk, 3, 0, 6.3); c.fill()
  }
  function spawnFx (name, x, y, size) {
    if (!R || !V[name] || R.fx.length > 14) return
    // the turbo streaks sit UNDER the vehicle: drawn over it they hid the car or plane for most of the boost
    R.fx.push({ k: V[name].file, x: x, y: y, s: size, t: 0, d: 0.7, b: V[name].blend, under: name === 'speed' })
    if (cache[V[name].file] === undefined) load([V[name].file], function () {})
  }

  /* ---------- draw ---------- */
  function drawVeh (c, id, view, mirror, blend, x, y, scale, alpha) {
    var rec = vehicle(id)
    var box = rec.box[view]
    var an = rec.anchor[view]
    var wd = box[0] * scale
    var ht = box[1] * scale
    var sA = cache[vurl(id, 'standard', view)]
    var pA = cache[vurl(id, 'blippi_peek', view)]
    c.save()
    c.translate(x, y)
    if (mirror) c.scale(-1, 1)
    var ax = (mirror ? 1 - an[0] : an[0])
    c.globalAlpha = alpha * (1 - blend)
    if (sA && blend < 1) c.drawImage(sA, -wd * ax, -ht * an[1], wd, ht)
    c.globalAlpha = alpha * blend
    if (pA && blend > 0) c.drawImage(pA, -wd * ax, -ht * an[1], wd, ht)
    c.restore()
  }
  function drawPads (c) {
    var r = R
    var i
    for (i = 0; i < r.pads.length; i++) {
      var p = r.pads[i]
      var h = Math.min(150, r.g.tw * 0.62)
      var pulse = reduced() ? 0.92 : 0.84 + 0.16 * Math.sin(r.t * 6 + i * 2)
      c.save()
      c.translate(p.x, p.y)
      c.rotate(p.a)
      c.globalAlpha = (p.cd > 0 ? 0.45 : 1) * pulse
      c.fillStyle = '#F4761A'
      c.strokeStyle = '#B84A08'
      c.lineWidth = 4
      c.beginPath()
      if (c.roundRect) c.roundRect(-52, -h / 2, 104, h, 16); else c.rect(-52, -h / 2, 104, h)
      c.fill(); c.stroke()
      c.strokeStyle = '#FFD23F'
      c.lineWidth = 9
      c.lineCap = 'round'
      c.lineJoin = 'round'
      var q
      for (q = -1; q <= 1; q++) { c.beginPath(); c.moveTo(q * 28 - 10, -h * 0.26); c.lineTo(q * 28 + 8, 0); c.lineTo(q * 28 - 10, h * 0.26); c.stroke() }
      c.restore()
    }
  }
  // speed lines streaming past the screen edge while boosting (screen space, cheap strokes)
  function drawLines (c) {
    var r = R
    if (r.zl < 0.03) return
    c.setTransform(r.dpr, 0, 0, r.dpr, 0, 0)
    var cx = r.cw / 2
    var cy = r.ch / 2
    var rad = Math.hypot(cx, cy)
    var N = 16
    var i
    c.strokeStyle = '#FFFFFF'
    c.lineCap = 'round'
    c.lineWidth = Math.max(3, r.cw * 0.007)
    for (i = 0; i < N; i++) {
      var a = i * (6.2832 / N) + (i % 3) * 0.07
      var ph = reduced() ? (i % 5) / 5 : (r.t * 2.4 + i * 0.173) % 1
      var r0 = rad * (0.5 + ph * 0.42)
      var r1 = r0 + rad * (0.1 + 0.08 * (i % 3))
      c.globalAlpha = r.zl * 0.5 * (1 - ph * 0.5)
      c.beginPath()
      c.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0)
      c.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1)
      c.stroke()
    }
    c.globalAlpha = 1
  }
  function draw (dt) {
    var r = R
    var c = r.c
    var k = r.zc * r.dpr
    c.setTransform(r.dpr, 0, 0, r.dpr, 0, 0)
    c.fillStyle = '#173B66'
    c.fillRect(0, 0, r.cw, r.ch)
    var camL = r.camX - r.cw / (2 * r.zc)
    var camT = r.camY - r.ch / (2 * r.zc)
    if (r.shake > 0) { camL += Math.sin(r.t * 83) * r.shake / r.zc; camT += Math.cos(r.t * 71) * r.shake / r.zc }
    c.setTransform(k, 0, 0, k, -camL * k, -camT * k)
    var plate = cache[aurl(r.o.arena, r.ori)]
    if (plate) c.drawImage(plate, 0, 0, r.W, r.H)
    var rec0 = r.veh
    var sc = (r.ch * 0.13) / (r.zc * rec0.box[r.view][1]) // vehicle ~13% of the viewport height, whatever the zoom
    r.vh = rec0.box[r.view][1] * sc * r.zc / r.ch
    drawPads(c)
    // shadow
    c.fillStyle = 'rgba(20,30,60,.25)'
    c.beginPath(); c.ellipse(r.x, r.y + 8, rec0.box[r.view][0] * sc * 0.4, rec0.box[r.view][1] * sc * 0.14, 0, 0, 6.3); c.fill()
    drawParts(c)
    if (r.ghostPose) drawVeh(c, r.o.vehicle, r.ghostPose.view, r.ghostPose.mirror, 0, r.ghostPose.x, r.ghostPose.y, sc, 0.42)
    drawFx(c, dt, true)
    var bob = reduced() ? 0 : (r.state === 'race' ? Math.sin(r.t * 14) * 1.2 : 0)
    c.save()
    c.translate(r.x, r.y + bob)
    c.rotate(r.roll)
    drawVeh(c, r.o.vehicle, r.view, r.mirror, r.blend, 0, 0, sc, 1)
    c.restore()
    // occluders: re-draw the plate over the vehicle where the road passes behind scenery
    if (plate && r.g.occ && r.g.occ.length) {
      var q
      for (q = 0; q < r.g.occ.length; q++) {
        var poly = r.g.occ[q]
        c.save()
        c.beginPath()
        poly.forEach(function (p, i) { if (i) c.lineTo(p[0], p[1]); else c.moveTo(p[0], p[1]) })
        c.closePath()
        c.clip()
        c.drawImage(plate, 0, 0, r.W, r.H)
        c.restore()
      }
    }
    drawFx(c, dt, false)
    drawLines(c)
    drawMini(c)
  }
  // one pass per layer, so every effect ages exactly once a frame
  function drawFx (c, dt, under) {
    var r = R
    var i
    for (i = r.fx.length - 1; i >= 0; i--) {
      var f = r.fx[i]
      if (!!f.under !== under) continue
      f.t += (r.state === 'paused' ? 0 : dt)
      var p2 = f.t / f.d
      if (p2 >= 1) { r.fx.splice(i, 1); continue }
      var im = cache[f.k]
      if (!im) continue
      c.save()
      c.globalAlpha = p2 < 0.3 ? p2 / 0.3 : 1 - (p2 - 0.3) / 0.7
      if (f.b === 'screen') c.globalCompositeOperation = 'screen'
      var wd = f.s * (reduced() ? 1 : 0.5 + p2 * 0.7)
      c.drawImage(im, f.x - wd / 2, f.y - wd * im.height / im.width / 2, wd, wd * im.height / im.width)
      c.restore()
    }
  }

  /* ---------- input ---------- */
  function toPlate (e) {
    var rc = R.cv.getBoundingClientRect()
    return { x: (e.clientX - rc.left) / R.zc + R.camX - R.cw / (2 * R.zc), y: (e.clientY - rc.top) / R.zc + R.camY - R.ch / (2 * R.zc) }
  }
  function bind (cv) {
    cv.style.touchAction = 'none'
    down = {
      pd: function (e) { if (!R) return; var p = toPlate(e); R.in.down = true; R.in.px = p.x; R.in.py = p.y; try { cv.setPointerCapture(e.pointerId) } catch (x) { /* synthetic */ } },
      pm: function (e) { if (!R || !R.in.down) return; var p = toPlate(e); R.in.px = p.x; R.in.py = p.y },
      pu: function () { if (R) R.in.down = false },
      kd: function (e) { if (!R) return; if (e.key === 'ArrowLeft' || e.key === 'a') R.in.kx = -1; else if (e.key === 'ArrowRight' || e.key === 'd') R.in.kx = 1; else if (e.key === 'Escape') { if (UI && UI.pause) UI.pause() } else return; e.preventDefault() },
      ku: function (e) { if (!R) return; if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'ArrowRight' || e.key === 'd') R.in.kx = 0 }
    }
    cv.addEventListener('pointerdown', down.pd)
    cv.addEventListener('pointermove', down.pm)
    cv.addEventListener('pointerup', down.pu)
    cv.addEventListener('pointercancel', down.pu)
    w.addEventListener('keydown', down.kd)
    w.addEventListener('keyup', down.ku)
  }
  function unbind (cv) {
    if (!down) return
    cv.removeEventListener('pointerdown', down.pd)
    cv.removeEventListener('pointermove', down.pm)
    cv.removeEventListener('pointerup', down.pu)
    cv.removeEventListener('pointercancel', down.pu)
    w.removeEventListener('keydown', down.kd)
    w.removeEventListener('keyup', down.ku)
    down = null
  }

  /* ---------- save ---------- */
  function saveResult (r) {
    var total = r.clock / 1000
    var key = r.o.arena + ':' + r.ori
    var res = { total: total * 1000, laps: r.laptimes.slice(), newBest: false, prev: null, ghostSaved: false }
    if (r.mode === 'bebas') return res
    var st = B().state().race || {}
    var prev = (st.best || {})[key]
    res.prev = prev == null ? null : prev
    B().commit(function (s) {
      s.race = s.race || { best: {}, ghost: {}, runs: 0 }
      s.race.runs = (s.race.runs || 0) + 1
      var b = s.race.best[key]
      if (b == null || res.total < b) { s.race.best[key] = Math.round(res.total); res.newBest = true; if (r.rec.length < 4000) { s.race.ghost[key] = { t: Math.round(res.total), v: r.o.vehicle, p: r.rec.slice() }; res.ghostSaved = true } }
    })
    return res
  }

  w.BlippiRace = {
    D: RD, R: RR, NAMES: NAMES, ANAMES: ANAMES, setUI: function (u) { UI = u }, ui: function () { return UI } /* test seam, qa-race-seru L7 */, start: start, stop: stop, begin: begin, load: load, vehicleUrls: vehicleUrls, vurl: vurl, aurl: aurl, vehicle: vehicle, arena: arenaRec,
    oriNow: oriNow, reduced: reduced, finish: finish, saveResult: saveResult, resize: resize, cache: cache, viewFor: viewFor, nearest: nearest, pointAt: pointAt, prep: prep,
    running: function () { return !!R },
    pauseRun: function () { if (R && R.state === 'race') { R.state = 'paused'; R.pausedAt = R.t } },
    resumeRun: function () { if (R && R.state === 'paused') { R.state = 'race'; last = 0 } },
    qa: function () {
      if (!R) return null
      var near = nearest(R.g, R.x, R.y, R.seg)
      var ahead = pointAt(R.g, R.s + 170)
      return { state: R.state, mode: R.mode, ori: R.ori, view: R.view, mirror: R.mirror, blend: R.blend, clock: R.clock, phase: (R.clock % CYCLE) < STD_MS ? 'standard' : 'peek',
        lap: R.lap, laps: R.laps, s: R.s, L: R.g.L, d: near.d, off: R.off, x: R.x, y: R.y, hd: R.hd, speed: R.speed, bumps: R.bumps, wrong: R.wrong, finished: R.finished,
        k: R.zc, ox: -(R.camX - R.cw / (2 * R.zc)) * R.zc, oy: -(R.camY - R.ch / (2 * R.zc)) * R.zc, aim: [(ahead[0] - R.camX) * R.zc + R.cw / 2, (ahead[1] - R.camY) * R.zc + R.ch / 2], vx: (R.x - R.camX) * R.zc + R.cw / 2, vy: (R.y - R.camY) * R.zc + R.ch / 2, cw: R.cw, ch: R.ch, camL: R.camX - R.cw / (2 * R.zc), camT: R.camY - R.ch / (2 * R.zc), camR: R.camX + R.cw / (2 * R.zc), camB: R.camY + R.ch / (2 * R.zc), W: R.W, H: R.H, vh: R.vh, workP90: (function () { var a = R.work.slice().sort(function (p, q) { return p - q }); return a.length > 10 ? a[Math.floor(a.length * 0.9)] : 0 })(),
        ghost: !!R.ghost, laptimes: R.laptimes.slice(), fx: R.fx.length,
        pads: R.pads.length, padHits: R.padHits, boostT: R.boostT, zm: R.zm, zmMax: R.st.zmMax, zl: R.zl, shake: R.shake, shakeN: R.shakeN, shakeMax: R.shakeMax, ts: R.ts, slowSeen: R.slowSeen,
        banners: R.st.banners, banner: R.st.last, overtakes: R.st.overtakes, lead: R.lead, trailBoost: R.st.trailBoost, kick: R.st.kick, finBursts: R.st.finBursts, parts: R.ptN }
    }
  }
})(window)
