/* PortalTab — sync.js
 * Everything that crosses between windows: the BroadcastChannel, the
 * heartbeat, the peer timeout, and the rules that keep exactly one ball in
 * play.
 *
 * A ball has a `version` and a `seq`:
 *   version  goes up when a ball is created (first spawn, Reset, respawn)
 *   seq      goes up each time the ball crosses a portal
 * The newest version always wins. Equal versions held by two windows are
 * settled by window ID, so both sides reach the same answer on their own.
 */

export const CHANNEL = 'portaltab-sync';
export const HEARTBEAT_MS = 250;     // presence is sent this often, and on resize
export const PEER_TIMEOUT_MS = 1500; // a peer silent for this long is gone
export const DISCOVERY_MS = 600;     // a new window listens this long before spawning a ball

/** Consistent order for window IDs: negative when `a` outranks `b`. */
export function compareIds(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Compare what this window believes with what a peer just reported.
 *   local:  { id, version, seq, hasBall, ownerId }
 *   remote: { id, version, seq, hasBall, ownerId }
 * Returns the state to adopt plus `drop: true` when this window must give up
 * its ball. Pure, so both windows compute the same outcome.
 */
export function reconcileOwner(local, remote) {
  const next = { version: local.version, seq: local.seq, ownerId: local.ownerId, drop: false };
  if (remote.version > local.version) {
    // A newer ball exists (Reset or respawn elsewhere). Anything held here is stale.
    next.version = remote.version;
    next.seq = remote.seq;
    next.ownerId = remote.hasBall ? remote.id : (remote.ownerId || null);
    next.drop = local.hasBall;
    return next;
  }
  if (remote.version < local.version || remote.seq < local.seq) return next;
  if (remote.seq > local.seq && remote.hasBall) {
    return { version: remote.version, seq: remote.seq, ownerId: remote.id, drop: local.hasBall };
  }
  if (remote.hasBall) {
    if (local.hasBall) {
      // Two claims on the same version: the lower ID keeps the ball.
      if (compareIds(remote.id, local.id) < 0) { next.drop = true; next.ownerId = remote.id; next.seq = Math.max(local.seq, remote.seq); }
    } else {
      next.ownerId = remote.id;
      next.seq = Math.max(local.seq, remote.seq);
    }
  }
  return next;
}

/**
 * Should this window take the ball offered in `msg`?
 *   local: { id, version, seq, hasBall }
 * Returns { ok: true } or { ok: false, reason }.
 */
export function validateHandoff(msg, local, nowMs = Date.now()) {
  if (!msg || msg.to !== local.id) return { ok: false, reason: 'addressed to another window' };
  if (msg.type !== 'handoff' || !msg.from || msg.from !== msg.id || msg.from === local.id ||
      !['left', 'right'].includes(msg.exitSide) ||
      !Number.isSafeInteger(msg.seq) || msg.seq < 0 || !Number.isSafeInteger(msg.version) ||
      ![msg.vx, msg.vy, msg.desktopY, msg.radius, msg.remaining, msg.sentAt].every(Number.isFinite) ||
      msg.radius <= 0 || msg.remaining < 0) return { ok: false, reason: 'invalid handoff' };
  if (nowMs - msg.sentAt > PEER_TIMEOUT_MS) return { ok: false, reason: 'too old: the sender has respawned by now' };
  if (msg.version < local.version) return { ok: false, reason: 'stale version' };
  if (msg.version === local.version) {
    if (msg.seq <= local.seq) return { ok: false, reason: 'repeated sequence' };
    if (local.hasBall) return { ok: false, reason: 'already holding this ball' };
    if (local.ownerId && msg.from !== local.ownerId) return { ok: false, reason: 'unexpected sender' };
  }
  return { ok: true };
}

/**
 * Open the channel and run the heartbeat.
 *   id            this window's ID
 *   getPresence   () → the presence payload to broadcast
 *   onMessage     (msg, peer) for every message from another window
 *   onPeerLost    (peer, reason) once per peer that times out or says goodbye
 *   onPeersChange () whenever the peer list changes
 *   onTick        (now) after every timeout check, four times a second
 */
export function createSync({ id, getPresence, onMessage, onPeerLost, onPeersChange, onTick }) {
  const peers = new Map();   // id → { id, bounds, hasBall, version, seq, lastSeen }
  let channel = null, heartbeat = 0, watchdog = 0, closed = false;

  function post(msg) {
    if (!channel || closed) return;
    try { channel.postMessage(msg); } catch (err) { /* channel closing */ }
  }

  const sendPresence = (type = 'presence') => post({ type, id, sentAt: Date.now(), ...getPresence() });

  function handleMessage(event) {
    const msg = event.data;
    if (!msg || typeof msg.id !== 'string' || msg.id === id ||
        !Number.isFinite(msg.sentAt) || Date.now() - msg.sentAt > PEER_TIMEOUT_MS) return;
    if (msg.type === 'handoff') {
      if (msg.to === id && peers.has(msg.id)) onMessage(msg, peers.get(msg.id));
      return;
    }
    if (!['hello', 'presence', 'claim', 'bye'].includes(msg.type) || !msg.bounds ||
        !Number.isSafeInteger(msg.version) || !Number.isSafeInteger(msg.seq)) return;
    if (msg.type === 'bye') {
      const gone = peers.get(msg.id);
      if (gone) { peers.delete(msg.id); onPeerLost(gone, 'closed'); onPeersChange(); }
      return;
    }
    let peer = peers.get(msg.id);
    const isNew = !peer;
    if (!peer) { peer = { id: msg.id, bounds: null, hasBall: false, version: 0, seq: 0, lastSeen: 0 }; peers.set(msg.id, peer); }
    peer.lastSeen = performance.now();           // local receipt time, never the sender's clock
    if (msg.bounds) peer.bounds = msg.bounds;
    if (typeof msg.hasBall === 'boolean') { peer.hasBall = msg.hasBall; peer.version = msg.version; peer.seq = msg.seq; }
    onMessage(msg, peer);
    if (msg.type === 'hello') sendPresence();    // answer a greeting straight away
    if (isNew) onPeersChange();
  }

  /** Drop every peer whose last heartbeat is too old. Each peer expires once. */
  function checkPeerTimeout() {
    const now = performance.now();
    let changed = false;
    for (const peer of [...peers.values()]) {
      if (now - peer.lastSeen > PEER_TIMEOUT_MS) {
        peers.delete(peer.id);
        onPeerLost(peer, 'timeout');
        changed = true;
      }
    }
    if (changed) onPeersChange();
    if (onTick) onTick(now);
  }

  function start() {
    if (channel || closed) return;
    channel = new BroadcastChannel(CHANNEL);
    channel.addEventListener('message', handleMessage);
    sendPresence('hello');
    heartbeat = setInterval(sendPresence, HEARTBEAT_MS);
    watchdog = setInterval(checkPeerTimeout, HEARTBEAT_MS);
  }

  /** Safe to call more than once. */
  function stop() {
    if (closed) return;
    post({ type: 'bye', id, sentAt: Date.now(), ...getPresence() });
    closed = true;
    clearInterval(heartbeat); clearInterval(watchdog);
    heartbeat = watchdog = 0;
    if (channel) { channel.removeEventListener('message', handleMessage); channel.close(); channel = null; }
    peers.clear();
  }

  return { peers, post, sendPresence, checkPeerTimeout, start, stop, get closed() { return closed; } };
}
