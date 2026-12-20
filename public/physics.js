/* PortalTab — physics.js
 * Ball motion and wall collisions. No gravity and no friction: the ball
 * travels in straight lines and reflects off solid walls, so its speed only
 * changes when someone flicks it.
 *
 * Collisions are resolved in time order inside each frame. The result does
 * not depend on the frame rate: 60 steps of 1/60 s and 120 steps of 1/120 s
 * end in the same place.
 */

export const MAX_SPEED = 3600;   // px per second, cap for a flick
export const MIN_FLICK = 30;     // below this a release just drops the ball in place

export function createBall(x, y, vx, vy, radius) {
  // throat: 'left' | 'right' while the ball's centre is inside a portal opening
  return { x, y, vx, vy, radius, throat: null };
}

export function clampSpeed(vx, vy, max = MAX_SPEED) {
  const speed = Math.hypot(vx, vy);
  if (speed <= max) return { vx, vy };
  const k = max / speed;
  return { vx: vx * k, vy: vy * k };
}

/** Keep the ball inside the room after a resize or a portal closing. */
export function containBall(ball, bounds) {
  const r = ball.radius, { width: W, height: H } = bounds;
  if (ball.throat && !bounds[ball.throat]) ball.throat = null;
  if (!ball.throat) ball.x = Math.min(Math.max(ball.x, r), Math.max(r, W - r));
  const span = ball.throat ? bounds[ball.throat] : null;
  const yMin = span ? span.top + r : r, yMax = span ? span.bottom - r : H - r;
  ball.y = Math.min(Math.max(ball.y, yMin), Math.max(yMin, yMax));
}

/**
 * Advance the ball by `dt` seconds.
 *
 * bounds: { width, height, left, right } where left/right are either null
 * (a solid wall) or an opening { top, bottom } in local pixels.
 *
 * A solid wall is touched when the ball's edge reaches it. An opening lets
 * the ball carry on until its centre reaches the viewport edge: that moment
 * is the crossing. Returns
 *   { crossing: null | { side, y, remaining }, bounces: [{ side, x, y }] }
 * where `remaining` is the unused part of dt, in seconds.
 */
export function advanceBall(ball, dt, bounds) {
  const { width: W, height: H } = bounds;
  const r = ball.radius, EPS = 1e-9, bounces = [];
  containBall(ball, bounds);
  let left = dt;

  for (let guard = 0; guard < 256 && left > EPS; guard++) {
    const span = ball.throat ? bounds[ball.throat] : null;
    const yMin = span ? span.top + r : r;
    const yMax = span ? span.bottom - r : H - r;

    // next horizontal event
    let tx = Infinity, xEvent = null;
    if (ball.vx > 0) {
      if (ball.throat === 'right') { tx = (W - ball.x) / ball.vx; xEvent = 'cross-right'; }
      else if (ball.throat === 'left') { tx = (r - ball.x) / ball.vx; xEvent = 'leave-left'; }
      else { tx = (W - r - ball.x) / ball.vx; xEvent = 'touch-right'; }
    } else if (ball.vx < 0) {
      if (ball.throat === 'left') { tx = (0 - ball.x) / ball.vx; xEvent = 'cross-left'; }
      else if (ball.throat === 'right') { tx = (W - r - ball.x) / ball.vx; xEvent = 'leave-right'; }
      else { tx = (r - ball.x) / ball.vx; xEvent = 'touch-left'; }
    }
    // next vertical event
    let ty = Infinity;
    if (ball.vy > 0) ty = (yMax - ball.y) / ball.vy;
    else if (ball.vy < 0) ty = (yMin - ball.y) / ball.vy;
    tx = Math.max(0, tx); ty = Math.max(0, ty);

    const t = Math.min(tx, ty);
    if (t > left) { ball.x += ball.vx * left; ball.y += ball.vy * left; left = 0; break; }

    ball.x += ball.vx * t; ball.y += ball.vy * t; left -= t;

    if (ty <= tx) {                                   // floor, ceiling or the end of an opening
      ball.y = ball.vy > 0 ? yMax : yMin;
      bounces.push({ side: ball.vy > 0 ? 'bottom' : 'top', x: ball.x, y: ball.y + (ball.vy > 0 ? r : -r) });
      ball.vy = -ball.vy;
      if (ty < tx) continue;
    }
    if (tx <= ty) {
      if (xEvent === 'touch-right' || xEvent === 'touch-left') {
        const side = xEvent === 'touch-right' ? 'right' : 'left';
        const open = bounds[side];
        ball.x = side === 'right' ? W - r : r;
        if (open && ball.y >= open.top + r - 1e-6 && ball.y <= open.bottom - r + 1e-6) {
          ball.throat = side;                         // the ball fits: carry on into the opening
        } else {
          bounces.push({ side, x: side === 'right' ? W : 0, y: ball.y });
          ball.vx = -ball.vx;                         // only the component facing the wall flips
        }
      } else if (xEvent === 'leave-right' || xEvent === 'leave-left') {
        ball.x = xEvent === 'leave-right' ? W - r : r;
        ball.throat = null;                           // back inside the room
      } else {
        const side = xEvent === 'cross-right' ? 'right' : 'left';
        ball.x = side === 'right' ? W : 0;
        return { crossing: { side, y: ball.y, remaining: left }, bounces };
      }
    }
  }
  return { crossing: null, bounces };
}
