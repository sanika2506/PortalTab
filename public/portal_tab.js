/* PortalTab — portal_tab.js
 * Startup, input, the animation loop, drawing, ownership changes and cleanup.
 *
 * One rule runs through this file: only the window that owns the ball moves
 * it or draws it. `state.ball` is that ownership. When it is null this window
 * has no ball, whatever the other window is doing.
 */
import { createBall, advanceBall, containBall, clampSpeed, MIN_FLICK } from './physics.js';
import { getWindowBounds, getPortal, toDesktopY, toLocalY, describeOffset } from './geometry.js';
import { createSync, reconcileOwner, validateHandoff, DISCOVERY_MS, PEER_TIMEOUT_MS } from './sync.js';

const BALL_RADIUS = 22;
const GRID = 24;                 // desktop-anchored dot grid, in pixels
const MAX_FRAME = 0.05;          // seconds: a long pause is not replayed as one giant step
const COLORS = { paper: '#f8f7f2', ink: '#1c1c19', accent: '#f74a1b' };
const INK = '28,28,25', ACCENT = '247,74,27';

let session = null;

function init() {
  if (session) return;
  session = createSession();
}

function teardown() {
  if (!session) return;
  session.destroy();
  session = null;
  delete window.portalTab;
}

function createSession() {
  const $ = (id) => document.getElementById(id);
  const canvas = $('court'), ctx = canvas.getContext('2d');
  const listeners = new AbortController();
  const on = (target, type, fn, opts) => target.addEventListener(type, fn, { ...opts, signal: listeners.signal });
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // crypto.randomUUID() needs a secure page (https or localhost). The fallback builds the same
  // kind of ID from random bytes for a plain-http address on a local network.
  const id = crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('');
  const short = (value) => value.slice(0, 8);

  const state = {
    id,
    bounds: getWindowBounds(),
    room: { width: innerWidth, height: innerHeight, left: null, right: null },
    ball: null,                 // the ball, only while this window owns it
    version: 0,                 // newest ball version this window knows of
    seq: 0,                     // newest crossing this window knows of
    ownerId: null,              // who this window believes holds the ball
    discoveryUntil: performance.now() + DISCOVERY_MS,
    lastBallSeenAt: -Infinity,  // last time any window was known to hold the current ball
    lastHandoff: null,          // most recent handoff sent or accepted, for the README and debugging
    handoffsSent: 0, handoffsAccepted: 0, handoffsRefused: 0
  };
  let rafId = 0, lastTime = 0, dpr = 1, drag = null, hudAt = 0, destroyed = false;
  const trail = [], ripples = [], sparks = [];
  let bornAt = performance.now(), spawnAt = -Infinity, linkedAt = -Infinity, squash = null;   // moments the drawing animates from

  // ── canvas ──────────────────────────────────────────────────────────────
  /* The drawing buffer is scaled for the display. Input and motion stay in CSS pixels. */
  function resizeCanvas() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(innerWidth * dpr);
    canvas.height = Math.round(innerHeight * dpr);
    state.room.width = innerWidth; state.room.height = innerHeight;
    refreshBounds(true);
    if (state.ball) containBall(state.ball, state.room);
  }

  /* Window position can change without a resize (the user drags the window),
   * so bounds are re-read every frame and re-broadcast when they move. */
  function refreshBounds(force) {
    const b = getWindowBounds(), a = state.bounds;
    const moved = force || b.screenX !== a.screenX || b.screenY !== a.screenY || b.outerWidth !== a.outerWidth || b.outerHeight !== a.outerHeight || b.innerWidth !== a.innerWidth || b.innerHeight !== a.innerHeight;
    if (!moved) return;
    state.bounds = b;
    computePortals();
    sync.sendPresence();
    if (!force) updateHud();
  }

  /* For each side, the neighbouring window with the tallest shared opening. */
  function computePortals() {
    const room = state.room, wasOpen = !!(room.left || room.right);
    room.left = room.right = null;
    for (const peer of sync.peers.values()) {
      if (!peer.bounds) continue;
      const portal = getPortal(state.bounds, peer.bounds, BALL_RADIUS);
      if (!portal) continue;
      const current = room[portal.side];
      if (!current || portal.bottom - portal.top > current.bottom - current.top) room[portal.side] = { top: portal.top, bottom: portal.bottom, peerId: peer.id };
    }
    if (!wasOpen && (room.left || room.right)) linkedAt = performance.now();   // the opening animates in from here
  }

  // ── the ball ────────────────────────────────────────────────────────────
  /* A new ball always gets a newer version, so every other window drops any older one. */
  function spawnBall(reason) {
    const { width: W, height: H } = state.room;
    const angle = (0.22 + Math.random() * 0.4) * (Math.random() < 0.5 ? 1 : -1);
    const direction = state.room.left ? -1 : state.room.right ? 1 : Math.random() < 0.5 ? -1 : 1;
    const speed = 420;
    state.version += 1;
    state.seq = 0;
    state.ownerId = id;
    state.ball = createBall(W / 2, H / 2, direction * Math.cos(angle) * speed, Math.sin(angle) * speed, BALL_RADIUS);
    state.lastBallSeenAt = performance.now();
    trail.length = 0;
    spawnAt = performance.now();
    ripples.push({ x: W / 2, y: H / 2, at: spawnAt, size: 110, accent: true });
    sync.sendPresence('claim');
    updateHud(true);
    return reason;
  }

  function resetBall() {
    cancelDrag();
    spawnBall('reset');
  }

  function dropBall() {
    cancelDrag();
    state.ball = null;
    trail.length = 0;
  }

  // ── handoff ─────────────────────────────────────────────────────────────
  /* The crossing frame, sender side. Ownership ends BEFORE the message is
   * posted: from this line on, frame() has no ball to advance, so the next
   * frame cannot send a second handoff. */
  function sendHandoff(crossing) {
    const ball = state.ball, portal = state.room[crossing.side];
    const peer = portal && sync.peers.get(portal.peerId);
    if (!peer) {                                   // the opening closed during this frame: treat it as a wall
      ball.throat = null;
      ball.x = crossing.side === 'right' ? state.room.width - ball.radius : ball.radius;
      ball.vx = -ball.vx;
      return;
    }
    state.ball = null;
    state.seq += 1;
    state.ownerId = peer.id;
    state.lastBallSeenAt = performance.now();
    const message = {
      type: 'handoff', id, from: id, to: peer.id,
      version: state.version, seq: state.seq,
      exitSide: crossing.side,
      desktopY: toDesktopY(crossing.y, state.bounds),
      vx: ball.vx, vy: ball.vy, radius: ball.radius,
      remaining: crossing.remaining,
      sentAt: Date.now()
    };
    sync.post(message);
    sync.sendPresence();
    state.lastHandoff = { direction: 'sent', localY: crossing.y, viewportTop: state.bounds.viewportTop, ...message };
    burst(crossing.side === 'right' ? state.room.width : 0, crossing.y, crossing.side === 'right' ? -1 : 1, 8);
    state.handoffsSent++;
    trail.length = 0;
    updateHud(true);
  }

  /* The crossing frame, receiver side. */
  function acceptHandoff(message) {
    const verdict = validateHandoff(message, { id, version: state.version, seq: state.seq,
      ownerId: state.ownerId, hasBall: !!state.ball });
    if (!verdict.ok) { if (message.to === id) state.handoffsRefused++; return verdict; }
    cancelDrag();
    refreshBounds(false);
    const { width: W } = state.room;
    const enterSide = message.exitSide === 'right' ? 'left' : 'right';
    const localY = toLocalY(message.desktopY, state.bounds);
    const ball = createBall(enterSide === 'left' ? 0 : W, localY, message.vx, message.vy, message.radius);
    ball.throat = state.room[enterSide] ? enterSide : null;
    state.version = message.version;
    state.seq = message.seq;
    state.ownerId = id;
    state.ball = ball;
    state.lastBallSeenAt = performance.now();
    trail.length = 0;
    // finish the frame the sender started, then restart the clock so the interval is not counted twice
    advanceBall(ball, Math.min(Math.max(message.remaining, 0), MAX_FRAME), state.room);
    lastTime = performance.now();
    ripples.push({ x: enterSide === 'left' ? 0 : W, y: ball.y, at: lastTime, size: 80, accent: true });
    burst(enterSide === 'left' ? 0 : W, ball.y, enterSide === 'left' ? 1 : -1, 12);
    state.lastHandoff = { direction: 'accepted', localY, viewportTop: state.bounds.viewportTop, ...message };
    state.handoffsAccepted++;
    sync.sendPresence();
    updateHud(true);
    return verdict;
  }

  // ── messages from other windows ─────────────────────────────────────────
  function handleMessage(message) {
    if (message.type === 'handoff') { acceptHandoff(message); return; }
    if (typeof message.hasBall !== 'boolean') return;
    const next = reconcileOwner(
      { id, version: state.version, seq: state.seq, hasBall: !!state.ball, ownerId: state.ownerId },
      { id: message.id, version: message.version, seq: message.seq, hasBall: message.hasBall, ownerId: message.ownerId }
    );
    if (next.drop) dropBall();
    state.version = next.version; state.seq = next.seq; state.ownerId = next.ownerId;
    if (message.hasBall && message.version === state.version && message.seq >= state.seq) state.lastBallSeenAt = performance.now();
    computePortals();
    updateHud(true);
  }

  /* A peer timed out or said goodbye. Its side becomes a wall again; if it
   * was holding the ball, one replacement is spawned here. */
  function handlePeerLost(peer) {
    computePortals();
    if (state.ball) containBall(state.ball, state.room);
    if (!state.ball && (peer.hasBall || state.ownerId === peer.id)) state.lastBallSeenAt = -Infinity;
    ensureBall(performance.now());
    updateHud(true);
  }

  /* Runs four times a second. If no window has held the current ball for a
   * full timeout, this window makes a new one. A survivor that already has
   * the ball never gets here. */
  function ensureBall(now) {
    if (state.ball) { state.lastBallSeenAt = now; return; }
    if (now < state.discoveryUntil) return;
    if (now - state.lastBallSeenAt > PEER_TIMEOUT_MS) spawnBall('respawn');
  }

  const sync = createSync({
    id,
    getPresence: () => ({ bounds: state.bounds, hasBall: !!state.ball, version: state.version, seq: state.seq, ownerId: state.ownerId }),
    onMessage: handleMessage,
    onPeerLost: handlePeerLost,
    onPeersChange: () => { computePortals(); updateHud(true); },
    onTick: ensureBall
  });

  // ── flick ───────────────────────────────────────────────────────────────
  const pointerAt = (e) => ({ x: e.clientX, y: e.clientY, t: performance.now() });
  const overBall = (p) => state.ball && Math.hypot(p.x - state.ball.x, p.y - state.ball.y) <= Math.max(state.ball.radius * 1.8, 40);

  function startDrag(e) {
    if (drag || (e.button !== undefined && e.button !== 0)) return;
    const p = pointerAt(e);
    if (!overBall(p)) return;
    drag = { pointerId: e.pointerId, samples: [p], dx: state.ball.x - p.x, dy: state.ball.y - p.y };
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* pointer already gone */ }
    state.ball.vx = state.ball.vy = 0;
    state.ball.throat = null;
    canvas.classList.add('is-grabbing');
    e.preventDefault();
  }

  function moveDrag(e) {
    const p = pointerAt(e);
    if (!drag) { canvas.classList.toggle('can-grab', !!overBall(p)); return; }
    if (e.pointerId !== drag.pointerId || !state.ball) return;
    drag.samples.push(p);
    while (drag.samples.length > 2 && p.t - drag.samples[0].t > 120) drag.samples.shift();
    state.ball.x = p.x + drag.dx; state.ball.y = p.y + drag.dy;
    containBall(state.ball, state.room);
  }

  /* Launch velocity comes from the pointer's last ~100 ms of movement. */
  function releaseDrag(e, cancelled) {
    if (!drag || (e && e.pointerId !== drag.pointerId)) return;
    const samples = drag.samples, last = samples[samples.length - 1], now = performance.now();
    try { canvas.releasePointerCapture(drag.pointerId); } catch (err) { /* nothing held */ }
    drag = null;
    canvas.classList.remove('is-grabbing');
    if (!state.ball) return;
    let vx = 0, vy = 0;
    if (!cancelled && now - last.t < 80) {
      const first = samples.find((s) => last.t - s.t <= 100) || samples[0];
      const dt = (last.t - first.t) / 1000;
      if (dt > 0.004) { vx = (last.x - first.x) / dt; vy = (last.y - first.y) / dt; }
    }
    if (Math.hypot(vx, vy) < MIN_FLICK) vx = vy = 0;
    const v = clampSpeed(vx, vy);
    state.ball.vx = v.vx; state.ball.vy = v.vy;
    lastTime = now;
    updateHud(true);
  }

  function cancelDrag() { if (drag) releaseDrag(null, true); }

  // ── the frame ───────────────────────────────────────────────────────────
  function frame(timestamp) {
    rafId = requestAnimationFrame(frame);
    const dt = Math.min(MAX_FRAME, Math.max(0, (timestamp - lastTime) / 1000));
    lastTime = timestamp;
    refreshBounds(false);
    if (state.ball && !drag) {
      const result = advanceBall(state.ball, dt, state.room);
      for (const b of result.bounces) { ripples.push({ x: b.x, y: b.y, at: timestamp, size: 40 }); squash = { at: timestamp, horizontal: b.side === 'left' || b.side === 'right' }; }
      if (result.crossing) sendHandoff(result.crossing);
    }
    draw(timestamp);
    if (timestamp - hudAt > 200) updateHud(false);
  }

  // ── drawing ─────────────────────────────────────────────────────────────
  const ease = (t) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
  const map = $('map'), mapCtx = map.getContext('2d');

  function burst(x, y, dir, count) {
    if (reduceMotion) return;
    const now = performance.now();
    for (let n = 0; n < count; n++) {
      const angle = (Math.random() - 0.5) * 1.7, speed = 90 + Math.random() * 260;
      sparks.push({ x, y, vx: Math.cos(angle) * speed * dir, vy: Math.sin(angle) * speed, at: now, life: 380 + Math.random() * 320, size: 2 + Math.random() * 3 });
    }
  }

  function draw(now) {
    const { width: W, height: H } = state.room;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = COLORS.paper;
    ctx.fillRect(0, 0, W, H);
    drawFloor(W, H, now);
    renderPortal('left', now); renderPortal('right', now);
    drawWalls(W, H);
    drawRipples(now);
    drawSparks(now);
    drawBall(now);
    drawBeacon(now, W);
    drawMap(now);
  }

  /* The dot grid is fixed to the desktop, not to the window. Put two windows
   * side by side and the dots line up across the gap; drag a window and the
   * grid stays where it is. */
  function drawFloor(W, H, now) {
    const b = state.bounds, k = reduceMotion ? 1 : ease((now - bornAt) / 900);
    const size = Math.min(W * 0.46, H * 0.7);
    ctx.font = '700 ' + size + 'px "Instrument Sans", Arial, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(' + INK + ',' + (0.045 * k).toFixed(3) + ')';
    ctx.fillText(id.slice(0, 2).toUpperCase(), W / 2, H / 2 + size * 0.04 + (1 - k) * 18);   // window number, painted on the floor
    ctx.fillStyle = 'rgba(' + INK + ',' + (0.2 * k).toFixed(3) + ')';
    const i0 = Math.ceil(b.viewportLeft / GRID), j0 = Math.ceil(b.viewportTop / GRID);
    for (let i = i0; i * GRID - b.viewportLeft < W; i++) {
      const x = Math.round(i * GRID - b.viewportLeft);
      for (let j = j0; j * GRID - b.viewportTop < H; j++) {
        const y = Math.round(j * GRID - b.viewportTop);
        if (i % 4 === 0 && j % 4 === 0) { ctx.fillRect(x - 4, y - 0.5, 9, 1); ctx.fillRect(x - 0.5, y - 4, 1, 9); }   // a small cross every fourth dot
        else ctx.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
      }
    }
  }

  function drawWalls(W, H) {
    ctx.strokeStyle = COLORS.ink; ctx.lineWidth = 2; ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(0, 1); ctx.lineTo(W, 1);
    ctx.moveTo(0, H - 1); ctx.lineTo(W, H - 1);
    for (const side of ['left', 'right']) {
      const x = side === 'left' ? 1 : W - 1, open = state.room[side];
      if (!open) { ctx.moveTo(x, 0); ctx.lineTo(x, H); continue; }
      ctx.moveTo(x, 0); ctx.lineTo(x, open.top);
      ctx.moveTo(x, open.bottom); ctx.lineTo(x, H);
      // door jambs: a short return at each end of the opening
      const inward = side === 'left' ? 14 : -14, edge = side === 'left' ? 0 : W;
      ctx.moveTo(edge, open.top - 1); ctx.lineTo(edge + inward, open.top - 1);
      ctx.moveTo(edge, open.bottom + 1); ctx.lineTo(edge + inward, open.bottom + 1);
    }
    ctx.stroke();
  }

  /* The glow covers exactly the span physics treats as open. When the link
   * forms it grows out from the middle; short lines drift toward the edge to
   * show which way is through. */
  function renderPortal(side, now) {
    const open = state.room[side];
    if (!open) return;
    const W = state.room.width, edge = side === 'left' ? 0 : W, depth = 120, dir = side === 'left' ? 1 : -1;
    const grow = reduceMotion ? 1 : ease((now - linkedAt) / 520);
    const mid = (open.top + open.bottom) / 2, half = ((open.bottom - open.top) / 2) * grow, top = mid - half, height = half * 2;
    let strength = 0.2 + (reduceMotion ? 0 : Math.sin(now / 700) * 0.035);
    if (state.ball) strength += Math.max(0, 1 - Math.abs(state.ball.x - edge) / 300) * 0.2;   // brightens as the ball approaches
    const g = ctx.createLinearGradient(edge, 0, edge + dir * depth, 0);
    g.addColorStop(0, 'rgba(' + ACCENT + ',' + strength.toFixed(3) + ')');
    g.addColorStop(0.4, 'rgba(' + ACCENT + ',' + (strength * 0.3).toFixed(3) + ')');
    g.addColorStop(1, 'rgba(' + ACCENT + ',0)');
    ctx.fillStyle = g;
    ctx.fillRect(Math.min(edge, edge + dir * depth), top, depth, height);
    if (!reduceMotion) {
      ctx.lineWidth = 1.5; ctx.lineCap = 'round';
      for (let y = Math.ceil(top / 26) * 26 + 13, n = 0; y < top + height - 6; y += 26, n++) {
        const phase = (now / 1500 + ((Math.round(y) * 0.618) % 1)) % 1;            // 0 far from the edge, 1 at it
        const x = edge + dir * depth * 0.8 * (1 - phase);
        ctx.strokeStyle = 'rgba(' + ACCENT + ',' + (Math.sin(phase * Math.PI) * 0.6).toFixed(3) + ')';
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - dir * 16, y); ctx.stroke();
      }
      ctx.lineCap = 'butt';
    }
    ctx.fillStyle = COLORS.accent;
    ctx.fillRect(side === 'left' ? 0 : W - 3, top, 3, height);
  }

  function drawBall(now) {
    const ball = state.ball;
    if (!ball) return;
    const speed = Math.hypot(ball.vx, ball.vy), r = ball.radius;
    if (!reduceMotion) {
      if (speed > 0 || drag) trail.push({ x: ball.x, y: ball.y, at: now });
      while (trail.length && now - trail[0].at > 220) trail.shift();
      for (const p of trail) {
        const life = 1 - (now - p.at) / 220;
        ctx.fillStyle = 'rgba(' + ACCENT + ',' + (life * 0.1).toFixed(3) + ')';
        ctx.beginPath(); ctx.arc(p.x, p.y, r * (0.4 + life * 0.6), 0, Math.PI * 2); ctx.fill();
      }
    }
    // stretch along the direction of travel, squash against a wall, pop in when spawned
    let sx = 1, sy = 1, turn = 0;
    if (!reduceMotion) {
      if (speed > 0 && !drag) { const s = Math.min(speed / 2800, 0.2); turn = Math.atan2(ball.vy, ball.vx); sx = 1 + s; sy = 1 - s * 0.7; }
      if (squash && now - squash.at < 170) { const t = 1 - (now - squash.at) / 170; turn = squash.horizontal ? 0 : Math.PI / 2; sx = 1 - 0.3 * t; sy = 1 + 0.22 * t; }
      const born = (now - spawnAt) / 420;
      if (born < 1) { const e = ease(born) * (1 + 0.25 * Math.sin(born * Math.PI)); sx *= e; sy *= e; }
    }
    ctx.save();
    ctx.translate(ball.x, ball.y); ctx.rotate(turn); ctx.scale(sx, sy);
    ctx.shadowColor = 'rgba(' + ACCENT + ',0.38)'; ctx.shadowBlur = 24; ctx.shadowOffsetY = 10;
    const lightX = -r * (.32 * Math.cos(turn) + .42 * Math.sin(turn));
    const lightY = r * (.32 * Math.sin(turn) - .42 * Math.cos(turn));
    const fill = ctx.createRadialGradient(lightX, lightY, 1, 0, 0, r);
    fill.addColorStop(0, '#ffab55');
    fill.addColorStop(.65, COLORS.accent);
    fill.addColorStop(1, '#d9340b');
    ctx.fillStyle = fill;
    ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    ctx.fillStyle = 'rgba(255,255,255,.55)';
    ctx.beginPath(); ctx.ellipse(ball.x - r * 0.34, ball.y - r * 0.38, r * 0.2, r * 0.12, -0.7, 0, Math.PI * 2); ctx.fill();
    if (drag) {
      ctx.strokeStyle = COLORS.ink; ctx.lineWidth = 1.5; ctx.setLineDash([3, 5]);
      ctx.lineDashOffset = -now / 40;
      ctx.beginPath(); ctx.arc(ball.x, ball.y, r + 10, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  function drawRipples(now) {
    for (let i = ripples.length - 1; i >= 0; i--) {
      const ring = ripples[i], life = (now - ring.at) / 520;
      if (life >= 1 || reduceMotion) { ripples.splice(i, 1); continue; }
      ctx.strokeStyle = 'rgba(' + (ring.accent ? ACCENT : INK) + ',' + ((1 - life) * (ring.accent ? 0.7 : 0.45)).toFixed(3) + ')';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(ring.x, ring.y, 6 + ease(life) * ring.size, 0, Math.PI * 2); ctx.stroke();
    }
  }

  /* A few flecks where the ball goes through the opening, on both sides of it. */
  function drawSparks(now) {
    for (let i = sparks.length - 1; i >= 0; i--) {
      const p = sparks[i], t = (now - p.at) / p.life;
      if (t >= 1) { sparks.splice(i, 1); continue; }
      const d = ease(t) * p.life / 1000;
      ctx.fillStyle = 'rgba(' + ACCENT + ',' + (1 - t).toFixed(3) + ')';
      ctx.beginPath(); ctx.arc(p.x + p.vx * d, p.y + p.vy * d, p.size * (1 - t * 0.6), 0, Math.PI * 2); ctx.fill();
    }
  }

  /* While the ball is next door, three chevrons on the shared edge point at it. */
  function drawBeacon(now, W) {
    if (state.ball) return;
    for (const side of ['left', 'right']) {
      const open = state.room[side];
      if (!open || open.peerId !== state.ownerId) continue;
      const dir = side === 'left' ? -1 : 1, x0 = side === 'left' ? 74 : W - 74, y = (open.top + open.bottom) / 2;
      ctx.lineWidth = 2.5; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      for (let i = 0; i < 3; i++) {
        const phase = reduceMotion ? 1 : (Math.sin(now / 260 - i * 0.9) + 1) / 2;
        ctx.strokeStyle = 'rgba(' + ACCENT + ',' + (0.2 + phase * 0.8).toFixed(3) + ')';
        const x = x0 + dir * i * 16;
        ctx.beginPath(); ctx.moveTo(x, y - 10); ctx.lineTo(x + dir * 9, y); ctx.lineTo(x, y + 10); ctx.stroke();
      }
      ctx.lineCap = 'butt';
    }
  }

  /* The small plan in the read-out: this window, any others, the shared edge
   * and where the ball is, all at their real positions on the desktop. */
  function drawMap(now) {
    const mw = map.clientWidth, mh = map.clientHeight;
    if (!mw || !mh) return;
    if (map.width !== Math.round(mw * dpr) || map.height !== Math.round(mh * dpr)) { map.width = Math.round(mw * dpr); map.height = Math.round(mh * dpr); }
    mapCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    mapCtx.clearRect(0, 0, mw, mh);
    const boxOf = (b) => ({ x: b.viewportLeft, y: b.viewportTop, w: b.innerWidth, h: b.innerHeight });
    const mine = boxOf(state.bounds), others = [...sync.peers.values()].filter((p) => p.bounds).map((p) => ({ id: p.id, ...boxOf(p.bounds) }));
    const all = [mine, ...others];
    const x0 = Math.min(...all.map((r) => r.x)), y0 = Math.min(...all.map((r) => r.y));
    const x1 = Math.max(...all.map((r) => r.x + r.w)), y1 = Math.max(...all.map((r) => r.y + r.h));
    const scale = Math.min((mw - 6) / (x1 - x0), (mh - 6) / (y1 - y0));
    const ox = (mw - (x1 - x0) * scale) / 2 - x0 * scale, oy = (mh - (y1 - y0) * scale) / 2 - y0 * scale;
    const place = (r) => ({ x: r.x * scale + ox, y: r.y * scale + oy, w: r.w * scale, h: r.h * scale });
    const frame = (r, own) => {
      mapCtx.beginPath();
      if (mapCtx.roundRect) mapCtx.roundRect(r.x + 0.75, r.y + 0.75, r.w - 1.5, r.h - 1.5, 3); else mapCtx.rect(r.x + 0.75, r.y + 0.75, r.w - 1.5, r.h - 1.5);
      mapCtx.fillStyle = own ? '#fff' : 'rgba(' + INK + ',.05)'; mapCtx.fill();
      mapCtx.lineWidth = 1.5; mapCtx.strokeStyle = own ? COLORS.ink : 'rgba(' + INK + ',.4)'; mapCtx.stroke();
    };
    for (const other of others) frame(place(other), false);
    const me = place(mine);
    frame(me, true);
    mapCtx.fillStyle = COLORS.accent;
    for (const side of ['left', 'right']) {
      const open = state.room[side];
      if (open) mapCtx.fillRect(side === 'left' ? me.x - 1 : me.x + me.w - 2, me.y + open.top * scale, 3, (open.bottom - open.top) * scale);
    }
    let dot = null;
    if (state.ball) dot = { x: me.x + state.ball.x * scale, y: me.y + state.ball.y * scale, pulse: false };
    else { const holder = others.find((o) => o.id === state.ownerId); if (holder) { const h = place(holder); dot = { x: h.x + h.w / 2, y: h.y + h.h / 2, pulse: true }; } }
    if (dot) {
      const radius = dot.pulse && !reduceMotion ? 2.5 + Math.sin(now / 240) * 0.8 : 3;
      mapCtx.beginPath(); mapCtx.arc(dot.x, dot.y, radius, 0, Math.PI * 2); mapCtx.fill();
    }
  }

  // ── read-out ────────────────────────────────────────────────────────────
  const hud = { status: $('status'), statusText: $('status-text'), id: $('hud-id'), peer: $('hud-peer'), portal: $('hud-portal'), ball: $('hud-ball'), coach: $('coach'), openPeer: $('open-peer') };
  const setText = (el, text) => {
    if (el.textContent !== text) el.textContent = text;
  };
  let coachOverride = null;

  function updateHud() {
    hudAt = performance.now();
    const peers = [...sync.peers.values()], { left, right } = state.room;
    const searching = !peers.length && hudAt < state.discoveryUntil + 400;
    const stateName = left || right ? 'portal' : peers.length ? 'connected' : searching ? 'searching' : 'alone';
    hud.status.dataset.state = stateName;
    setText(hud.statusText, { portal: 'Portal open', connected: 'Connected', searching: 'Searching', alone: 'Solo' }[stateName]);
    setText(hud.id, short(id));

    const near = peers.find((p) => (left && left.peerId === p.id) || (right && right.peerId === p.id)) || peers[0];
    if (!near) setText(hud.peer, 'none yet');
    else if (!near.bounds) setText(hud.peer, short(near.id));
    else {
      const side = left && left.peerId === near.id ? 'on the left' : right && right.peerId === near.id ? 'on the right' : 'not touching';
      setText(hud.peer, short(near.id) + ' · ' + side + (peers.length > 1 ? ' (+' + (peers.length - 1) + ')' : ''));
    }

    const sides = [left && 'left', right && 'right'].filter(Boolean);
    $('sandbox').classList.toggle('portal-left', !!left && !right);
    if (!sides.length) setText(hud.portal, peers.length ? 'closed · windows apart' : 'closed');
    else setText(hud.portal, sides.join(' + ') + ' · peer ' + describeOffset(state.bounds, sync.peers.get((left || right).peerId).bounds));

    if (state.ball) setText(hud.ball, 'here · ' + Math.round(Math.hypot(state.ball.vx, state.ball.vy)) + ' px/s');
    else if (state.ownerId && sync.peers.has(state.ownerId)) setText(hud.ball, 'in window ' + short(state.ownerId));
    else setText(hud.ball, hudAt < state.discoveryUntil ? 'looking…' : 'none');

    hud.openPeer.hidden = peers.length > 0;
    let coach;
    if (coachOverride && hudAt < coachOverride.until) coach = coachOverride.text;
    else if (!peers.length) coach = searching ? '' : 'Drag and release the ball to flick it.';
    else if (!sides.length) coach = 'Place the windows side by side so their edges touch.';
    else if (!state.ball) coach = 'The ball is next door. Reset brings it here.';
    else coach = state.handoffsSent + state.handoffsAccepted === 0 ? 'Portal open. Flick the ball through the glowing edge.' : '';
    setText(hud.coach, coach);
  }

  function say(text, ms = 3600) { coachOverride = { text, until: performance.now() + ms }; updateHud(); }

  // Browsers may constrain popup positions. Never resize the user's main window.
  function openSecondWindow() {
    const b = state.bounds;
    const start = screen.availLeft ?? 0, end = start + screen.availWidth;
    const rightSpace = end - b.screenX - b.outerWidth, leftSpace = b.screenX - start;
    const space = Math.max(leftSpace, rightSpace);
    const width = Math.max(320, Math.floor(Math.min(b.innerWidth, space >= 320 ? space : screen.availWidth / 2)));
    const left = space < 320 ? end - width : rightSpace >= leftSpace ? b.screenX + b.outerWidth : b.screenX - width;
    const opened = window.open(location.href, '_blank',
      `popup=yes,width=${width},height=${b.innerHeight},left=${left},top=${b.screenY}`);
    if (!opened) say('Popup blocked. Open this URL in another browser window.', 6000);
  }

  // ── wiring ──────────────────────────────────────────────────────────────
  on(window, 'resize', resizeCanvas);
  on(canvas, 'pointerdown', startDrag);
  on(canvas, 'pointermove', moveDrag);
  on(canvas, 'pointerup', (e) => releaseDrag(e, false));
  on(canvas, 'pointercancel', (e) => releaseDrag(e, true));
  on(canvas, 'lostpointercapture', (e) => releaseDrag(e, true));
  on($('reset'), 'click', resetBall);
  const showDetails = open => {
    $('details').hidden = !open;
    hud.status.setAttribute('aria-expanded', String(open));
  };
  showDetails(false);
  on(hud.status, 'click', () => showDetails($('details').hidden));
  on(window, 'keydown', e => { if (e.key === 'Escape') showDetails(false); });
  on(hud.openPeer, 'click', openSecondWindow);
  on(window, 'keydown', (e) => { if ((e.key === 'r' || e.key === 'R') && !e.metaKey && !e.ctrlKey && !e.altKey) resetBall(); });
  on(document, 'visibilitychange', () => { lastTime = performance.now(); });

  sync.start();
  resizeCanvas();
  updateHud();
  lastTime = performance.now();
  rafId = requestAnimationFrame(frame);

  /* Everything this session started is stopped here. Calling it twice is harmless. */
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    cancelAnimationFrame(rafId);
    cancelDrag();
    sync.stop();                 // says goodbye, clears both timers, closes the channel
    listeners.abort();           // removes every listener added through on()
  }

  const api = { id, state, sync, destroy, acceptHandoff, resetBall, spawnBall };
  window.portalTab = api;
  return api;
}

function route() {
  const playing = location.hash === '#play';
  document.getElementById('home').hidden = playing;
  document.getElementById('sandbox').hidden = !playing;
  document.documentElement.classList.toggle('playing', playing);
  document.title = playing ? 'Sandbox · PortalTab' : 'PortalTab — Two-window physics sandbox';
  if (playing) {
    if (!('BroadcastChannel' in window)) {
      document.getElementById('coach').textContent = 'Use a browser with BroadcastChannel support to play.';
      document.querySelector('.actions').hidden = true;
      return;
    }
    init();
    document.getElementById('status').focus({ preventScroll: true });
  } else {
    teardown();
    if (location.hash === '#top') window.scrollTo(0, 0);
  }
}

window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', teardown);
window.addEventListener('pagehide', teardown);
window.addEventListener('pageshow', event => { if (event.persisted) route(); });
route();
