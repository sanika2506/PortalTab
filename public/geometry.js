/* PortalTab — geometry.js
 * Where a window's viewport sits on the desktop, whether two windows share an
 * edge, and the conversion between one window's y and the other's.
 *
 * Everything here is a pure function of plain bounds objects, so the same
 * code runs in the page and in the Node tests.
 */

/** How far apart (or overlapped) two outer window edges may be and still count as touching. */
export const EDGE_TOLERANCE = 36;

/**
 * Read this window's position. The viewport's top is estimated by assuming
 * the browser chrome (tabs, address bar) sits above the page:
 *   viewportTop = screenY + (outerHeight - innerHeight)
 * Side borders are assumed equal, so the viewport is centred horizontally.
 */
export function getWindowBounds(win = window) {
  const { screenX, screenY, outerWidth, outerHeight, innerWidth, innerHeight } = win;
  return {
    screenX, screenY, outerWidth, outerHeight, innerWidth, innerHeight,
    viewportLeft: screenX + Math.max(0, outerWidth - innerWidth) / 2,
    viewportTop: screenY + Math.max(0, outerHeight - innerHeight)
  };
}

/** Local viewport y → desktop y. */
export function toDesktopY(localY, bounds) {
  return bounds.viewportTop + localY;
}

/** Desktop y → local viewport y. This is the function the receiver uses on a handoff. */
export function toLocalY(desktopY, bounds) {
  return desktopY - bounds.viewportTop;
}

/**
 * Which side of `me` the peer touches, if any: 'left', 'right' or null.
 * Compares the facing outer edges with a tolerance for window borders,
 * shadows and tiling gaps.
 */
export function sharedSide(me, peer, tolerance = EDGE_TOLERANCE) {
  const myCentre = me.screenX + me.outerWidth / 2;
  const peerCentre = peer.screenX + peer.outerWidth / 2;
  const gapRight = peer.screenX - (me.screenX + me.outerWidth);   // peer on my right
  const gapLeft = me.screenX - (peer.screenX + peer.outerWidth);  // peer on my left
  if (peerCentre > myCentre && Math.abs(gapRight) <= tolerance) return 'right';
  if (peerCentre < myCentre && Math.abs(gapLeft) <= tolerance) return 'left';
  return null;
}

/**
 * The opening between two windows, in `me`'s local pixels:
 *   { side, top, bottom }  or  null when there is none.
 * The viewports are intersected vertically in desktop coordinates. The
 * opening must be tall enough for the ball to fit with a little room.
 */
export function getPortal(me, peer, radius, tolerance = EDGE_TOLERANCE) {
  const side = sharedSide(me, peer, tolerance);
  if (!side) return null;
  const top = Math.max(me.viewportTop, peer.viewportTop);
  const bottom = Math.min(me.viewportTop + me.innerHeight, peer.viewportTop + peer.innerHeight);
  if (bottom - top < radius * 2 + 8) return null;
  return { side, top: toLocalY(top, me), bottom: toLocalY(bottom, me) };
}

/** Human-readable vertical offset of the peer's viewport, for the HUD. */
export function describeOffset(me, peer) {
  const dy = Math.round(peer.viewportTop - me.viewportTop);
  if (dy === 0) return 'level';
  return Math.abs(dy) + ' px ' + (dy > 0 ? 'lower' : 'higher');
}
