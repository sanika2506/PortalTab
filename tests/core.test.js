/* Run with:  node tests/core.test.js
 * Physics, geometry and ownership rules, without a browser. */
import assert from 'node:assert';
import { createBall, advanceBall, clampSpeed, MAX_SPEED } from '../public/physics.js';
import { getWindowBounds, toDesktopY, toLocalY, getPortal, sharedSide, describeOffset } from '../public/geometry.js';
import { reconcileOwner, validateHandoff, compareIds, PEER_TIMEOUT_MS } from '../public/sync.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('  ok  ' + name); };
const room = (extra = {}) => ({ width: 800, height: 600, left: null, right: null, ...extra });
const close = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

test('60 steps of 1/60 s and 120 steps of 1/120 s end in the same place', () => {
  const a = createBall(300, 200, 640, -410, 22), b = createBall(300, 200, 640, -410, 22);
  for (let i = 0; i < 60; i++) advanceBall(a, 1 / 60, room());
  for (let i = 0; i < 120; i++) advanceBall(b, 1 / 120, room());
  assert.ok(close(a.x, b.x) && close(a.y, b.y) && close(a.vx, b.vx) && close(a.vy, b.vy), JSON.stringify([a, b]));
  const c = createBall(300, 200, 640, -410, 22); advanceBall(c, 0.05, room()); // one long capped frame, 20 times
  const d = createBall(300, 200, 640, -410, 22); for (let i = 0; i < 5; i++) advanceBall(d, 0.01, room());
  assert.ok(close(c.x, d.x) && close(c.y, d.y));
});

test('a wall flips only the component facing it; speed is conserved', () => {
  const ball = createBall(770, 300, 500, 120, 22);
  const res = advanceBall(ball, 0.1, room());
  assert.strictEqual(res.bounces.length, 1); assert.strictEqual(res.bounces[0].side, 'right');
  assert.strictEqual(ball.vx, -500); assert.strictEqual(ball.vy, 120);
  assert.ok(close(ball.x, 778 - (0.1 - 8 / 500) * 500));
});

test('a corner hit reverses both components and never leaves the room', () => {
  const ball = createBall(700, 500, 780, 780, 22);            // aimed exactly at the bottom-right corner
  advanceBall(ball, 0.2, room());
  assert.strictEqual(ball.vx, -780); assert.strictEqual(ball.vy, -780);
  assert.ok(ball.x <= 778 && ball.y <= 578 && ball.x >= 22 && ball.y >= 22);
});

test('a very fast launch stays inside after many bounces in one frame', () => {
  const ball = createBall(400, 300, MAX_SPEED * 6, MAX_SPEED * 5.3, 22);
  for (let i = 0; i < 200; i++) { advanceBall(ball, 1 / 60, room()); assert.ok(ball.x >= 22 - 1e-6 && ball.x <= 778 + 1e-6 && ball.y >= 22 - 1e-6 && ball.y <= 578 + 1e-6); }
  assert.ok(close(Math.hypot(ball.vx, ball.vy), Math.hypot(MAX_SPEED * 6, MAX_SPEED * 5.3), 1e-3));
  const c = clampSpeed(9000, 0); assert.strictEqual(c.vx, MAX_SPEED);
});

test('an opening lets the ball through once and reports the unused frame time', () => {
  const ball = createBall(700, 200, 600, 0, 22);
  const res = advanceBall(ball, 0.25, room({ right: { top: 100, bottom: 400 } }));
  assert.ok(res.crossing && res.crossing.side === 'right');
  assert.strictEqual(res.crossing.y, 200);
  assert.ok(close(res.crossing.remaining, 0.25 - 100 / 600));
  assert.strictEqual(ball.x, 800);
});

test('outside the opening the same wall is solid', () => {
  const ball = createBall(700, 500, 600, 0, 22);
  const res = advanceBall(ball, 0.25, room({ right: { top: 100, bottom: 400 } }));
  assert.strictEqual(res.crossing, null); assert.strictEqual(ball.vx, -600);
  const edge = createBall(700, 390, 600, 0, 22);                 // centre fits, but the ball would clip the jamb
  assert.strictEqual(advanceBall(edge, 0.25, room({ right: { top: 100, bottom: 400 } })).crossing, null);
});

test('a diagonal shot near the end of the opening bounces off the jamb and still crosses', () => {
  const ball = createBall(770, 340, 300, 900, 22);              // enters the throat, hits the lower jamb, crosses
  const res = advanceBall(ball, 0.2, room({ right: { top: 100, bottom: 400 } }));
  assert.ok(res.crossing); assert.strictEqual(ball.vx, 300); assert.strictEqual(ball.vy, -900);
  assert.ok(res.crossing.y <= 378 && res.crossing.y >= 122);
});

const win = (screenX, screenY, w = 800, h = 600, chrome = 80) => getWindowBounds({ screenX, screenY, outerWidth: w, outerHeight: h + chrome, innerWidth: w, innerHeight: h });

test('viewport top accounts for browser chrome', () => {
  const b = win(100, 50);
  assert.strictEqual(b.viewportTop, 130); assert.strictEqual(b.viewportLeft, 100);
});

test('the 60-pixel example: local y 200 in A enters B at y 140, and back again', () => {
  const A = win(0, 20), B = win(800, 80);                       // A's viewport starts at 100, B's at 160
  assert.strictEqual(A.viewportTop, 100); assert.strictEqual(B.viewportTop, 160);
  const desktopY = toDesktopY(200, A);
  assert.strictEqual(desktopY, 300);
  assert.strictEqual(toLocalY(desktopY, B), 140);
  assert.strictEqual(toLocalY(toDesktopY(140, B), A), 200);
  assert.strictEqual(describeOffset(A, B), '60 px lower'); assert.strictEqual(describeOffset(B, A), '60 px higher');
});

test('side detection, tolerance, and the shared span', () => {
  const A = win(0, 20), B = win(800, 80);
  assert.strictEqual(sharedSide(A, B), 'right'); assert.strictEqual(sharedSide(B, A), 'left');
  assert.deepStrictEqual(getPortal(A, B, 22), { side: 'right', top: 60, bottom: 600 });
  assert.deepStrictEqual(getPortal(B, A, 22), { side: 'left', top: 0, bottom: 540 });
  assert.strictEqual(sharedSide(A, win(814, 80)), 'right', 'a 14 px border gap still counts');
  assert.strictEqual(sharedSide(A, win(900, 80)), null, 'windows apart');
  assert.strictEqual(getPortal(A, win(800, 20 + 590), 22), null, 'overlap too short for the ball');
  assert.strictEqual(sharedSide(A, win(0, 20)), null, 'stacked windows share no side');
});

test('simultaneous claims: both windows pick the same owner by ID', () => {
  const a = { id: 'aaa', version: 1, seq: 0, hasBall: true, ownerId: 'aaa' }, b = { id: 'bbb', version: 1, seq: 0, hasBall: true, ownerId: 'bbb' };
  assert.strictEqual(reconcileOwner(a, b).drop, false);
  const forB = reconcileOwner(b, a); assert.strictEqual(forB.drop, true); assert.strictEqual(forB.ownerId, 'aaa');
  assert.ok(compareIds('aaa', 'bbb') < 0);
});

test('a newer version always wins; an older one changes nothing', () => {
  const holder = { id: 'aaa', version: 3, seq: 7, hasBall: true, ownerId: 'aaa' };
  const reset = reconcileOwner(holder, { id: 'bbb', version: 4, seq: 0, hasBall: true, ownerId: 'bbb' });
  assert.deepStrictEqual(reset, { version: 4, seq: 0, ownerId: 'bbb', drop: true });
  const stale = reconcileOwner(holder, { id: 'bbb', version: 2, seq: 9, hasBall: true, ownerId: 'bbb' });
  assert.deepStrictEqual(stale, { version: 3, seq: 7, ownerId: 'aaa', drop: false });
  const joiner = reconcileOwner({ id: 'ccc', version: 0, seq: 0, hasBall: false, ownerId: null }, holder);
  assert.deepStrictEqual(joiner, { version: 3, seq: 7, ownerId: 'aaa', drop: false });
});

test('a handoff is accepted once; replays, stale versions and strangers are refused', () => {
  const now = 1_000_000;
  const msg = { type: 'handoff', id: 'aaa', from: 'aaa', to: 'bbb', version: 3, seq: 8, exitSide: 'right', desktopY: 300, vx: 600, vy: -40, radius: 22, remaining: 0.004, sentAt: now - 5 };
  const B = { id: 'bbb', version: 3, seq: 7, hasBall: false };
  assert.strictEqual(validateHandoff(msg, B, now).ok, true);
  assert.strictEqual(validateHandoff(msg, {...B, ownerId:'other'}, now).ok, false);
  assert.strictEqual(validateHandoff({...msg, desktopY:NaN}, B, now).ok, false);
  assert.strictEqual(validateHandoff({...msg, from:'other'}, B, now).ok, false);
  const after = { ...B, seq: 8, hasBall: true };
  assert.strictEqual(validateHandoff(msg, after, now).ok, false, 'the same message again');
  assert.strictEqual(validateHandoff(msg, { ...B, hasBall: false, seq: 8 }, now).reason, 'repeated sequence');
  assert.strictEqual(validateHandoff(msg, { ...B, version: 4, seq: 0 }, now).reason, 'stale version');
  assert.strictEqual(validateHandoff(msg, { ...B, id: 'ccc' }, now).ok, false);
  assert.strictEqual(validateHandoff(msg, B, now + PEER_TIMEOUT_MS + 10).ok, false, 'delivered after the sender would have respawned');
  assert.strictEqual(validateHandoff({ ...msg, version: 5, seq: 0 }, { ...B, hasBall: true }, now).ok, true, 'a newer ball replaces an old one');
});

test('a delayed presence cannot steal a ball from a later crossing', () => {
  const old = { id: 'a', version: 2, seq: 1, hasBall: true, ownerId: 'a' };
  const current = { ...old, id: 'z', seq: 2, ownerId: 'z' };
  assert.equal(reconcileOwner(current, old).drop, false);
  assert.equal(reconcileOwner(old, current).drop, true);
});

console.log('\n' + passed + ' checks passed');
