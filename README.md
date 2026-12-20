# PortalTab

[Play on the live site](https://portaltab-9p07.onrender.com/) · [Open the sandbox directly](https://portaltab-9p07.onrender.com/#play)

Flick one ball between two browser windows. Bring their edges together to open a portal. Pull them apart and the ball bounces off the wall again.

![PortalTab landing page with an illustration of the crossing](docs/landing.png)

## Play

1. Choose **Launch sandbox**, then **Open second window**. If your browser blocks the popup, open the same `#play` URL in a second window in the same browser profile.
2. Place the windows side by side on your desktop. If the first is maximized, snap it to one half of the screen and put the other on the opposite half. Only the shared height glows orange.
3. Grab the ball and release it while moving. Hold still before releasing to stop it. **Reset ball** or **R** brings the ball to the current window.
4. Select the status next to the back arrow to see the window IDs, relative positions, ball speed and minimap.

| Left window after a return shot | Right window at the same crossing |
| --- | --- |
| ![The ball has entered the left window](docs/left.png) | ![The right window reports the ball in its neighbor](docs/right.png) |

## Run locally

Use Node.js 22 or newer. From the repository root run `npm start`, then open [the local page](http://127.0.0.1:8080/). There is no install or build step for the app. Keep the host and port identical across windows.

The site in [public/](public/) uses HTML, CSS, JavaScript modules, Canvas and BroadcastChannel. The local server and tests run separately. The page uses locally hosted [Instrument Sans](public/fonts/instrumentsans-OFL.txt) and [JetBrains Mono](public/fonts/jetbrainsmono-OFL.txt).

## How the portal works

### What crosses the channel, and how does the height line up?

Here is a message captured from `sendHandoff()` in [portal_tab.js](public/portal_tab.js) during the two-window browser test. The channel is `portaltab-sync`.

```json
{
  "type": "handoff",
  "id": "e55241ff-2990-467d-8f3c-0badcb7166e3",
  "from": "e55241ff-2990-467d-8f3c-0badcb7166e3",
  "to": "8b8225d8-6c41-4661-85c1-955bdf1edf2c",
  "version": 1,
  "seq": 1,
  "exitSide": "right",
  "desktopY": 300,
  "vx": 600,
  "vy": 0,
  "radius": 22,
  "remaining": 3.8163916471489756e-17,
  "sentAt": 1797782874877
}
```

`id` and `from` identify the sender. `to` selects the receiver. Positions and radius use CSS pixels, velocity uses CSS pixels per second, and `sentAt` is a timestamp in milliseconds. The unused frame time in `remaining` is in seconds. In this capture the crossing happened at the end of the frame, leaving effectively zero time.

In [geometry.js](public/geometry.js), `getWindowBounds()` estimates the viewport top as `screenY + Math.max(0, outerHeight - innerHeight)`. This assumes the browser chrome sits above the content. Borders, zoom and mixed monitor scaling can affect the estimate. Use the same zoom in both windows.

| Calculation | CSS pixels |
| --- | ---: |
| A’s viewport begins at 100. The ball crosses at local y = 200. | 100 + 200 = 300 |
| B’s viewport begins at 160, which is 60 lower. | 300 − 160 = 140 |

`sendHandoff()` calls `toDesktopY()` for the first calculation. In `acceptHandoff()`, `toLocalY(message.desktopY, state.bounds)` performs the second. B starts the center at x = 0 for a rightward crossing, or at its viewport width for a leftward one. It copies both velocity components without reversing them.

[See the ball arriving in B](docs/arrived.png)

### What happens on the crossing frame, and why is there only one ball?

1. `frame()` computes elapsed time from `requestAnimationFrame` and caps a long pause at 50 ms. [advanceBall()](public/physics.js) resolves impacts in time order. If the ball fits through the opening, it returns the side, center height and unused time when the center reaches the edge.
2. [sendHandoff()](public/portal_tab.js) keeps a local reference, clears `state.ball`, increments `seq` and records the new owner **before** posting the message. The sender draws the next frame without a ball. It has nothing left to transfer.
3. [validateHandoff()](public/sync.js) checks the destination, sender, age, version, sequence and payload. Replaying the same sequence fails. `acceptHandoff()` finishes the unused time and restarts the receiver’s frame clock.
4. A reset or respawn starts a new version. `reconcileOwner()` favors the latest version and crossing. For simultaneous claims with the same version and sequence, both windows choose the lower ID.

### What if one window disappears?

Each window sends bounds and ownership every 250 ms and when its geometry changes. A clean exit sends a goodbye. After 1.5 seconds of silence, `checkPeerTimeout()` drops the peer on the next check. `handlePeerLost()` closes the opening. If the departing window owned the ball, `ensureBall()` automatically creates one replacement. An existing local ball keeps moving.

[See the surviving window after recovery](docs/restored.png)

## Tests

- `npm test` runs [the physics, geometry and ownership checks](tests/core.test.js) with Node alone.
- For [browser checks](tests/browser.test.js), install the optional test driver with `npm install --no-save --package-lock=false playwright-core@1.66.1`, then run `npm run test:browser`. The default browser is Microsoft Edge. Set `BROWSER=chrome` to use installed Chrome.
- The browser suite uses real popup windows and BroadcastChannel messages with controlled desktop bounds for repeatable offsets. It checks flicks, replay rejection, returns, resets, timeouts, teardown and simultaneous startup. Set `CAPTURE=1` to refresh the screenshots.

For a manual check, slide one window down until the top of the other window’s facing edge stops glowing. Aim at that solid section, then aim at the orange section. Close the window holding the ball and check that the remaining visible window recovers within two seconds.
