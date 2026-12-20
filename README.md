# PortalTab

[Play on the live site](https://portaltab-9p07.onrender.com/) · [Open the sandbox directly](https://portaltab-9p07.onrender.com/#play)

Flick one ball between two browser windows. Bring their edges together to open a portal. Pull them apart and the ball bounces off the wall again.

![The ball crosses between two Edge windows three times, then respawns in the left window when the right one closes.](docs/portaltab.gif)

[Watch the 10-second recording (MP4)](docs/portaltab.mp4) · [View the landing page](docs/landing.png)

Recorded on the live site in two side-by-side Edge windows. At 0:07 the right window closes while it holds the ball. The left window switches to **Solo**, restores its wall and spawns a new ball automatically.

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

## Checkpoints and verification

The [live browser run](https://github.com/sanika2506/PortalTab/actions/runs/50648923105) tested the Render URL. Each pair of windows used one browser profile. A Firefox window and a Safari window cannot share a BroadcastChannel.

| Browser | What the test covered | Result |
| --- | --- | --- |
| Firefox 162.0.1 on Linux | Playwright with controlled desktop bounds, including a 60 px offset and a silent peer | Recovered in 1.491 s |
| Firefox 162.0.1 on Windows | Playwright with controlled desktop bounds, including a third window and a silent peer | Recovered in 1.642 s |
| Apple Safari 27.2 on macOS | SafariDriver with two positioned windows, different toolbar heights, a return shot, reset, window close and exit | Recovered in 0.123 s after a normal close |
| WebKit 27.2 on Linux | Same Playwright suite as Firefox, including a silent peer | Recovered in 1.499 s |

The Safari check uses the browser’s own geometry. The two viewport tops were 87 and 127 px. A crossing at desktop y ≈ 330.18 entered the second window at local y ≈ 203.18. The normal close and silent timeout measure different events.

### Checkpoint 1 · Physics and discovery

| User story | How to check |
| --- | --- |
| Discover a peer | Open the sandbox URL twice. Each HUD shows a distinct window ID and the connection state changes from Solo to Connected or Portal open. |
| Smooth motion and solid walls | Follow a bounce. The unit tests compare equal elapsed time at 60 and 120 steps per second and check speed after collisions. |
| Click and flick | Drag slowly, then quickly in a different direction. Expand the HUD to compare speeds. |
| Desktop alignment | Lower the second window. The HUD reports the offset and the shared opening shrinks. |

### Checkpoint 2 · Handoff and recovery

| User story | How to check |
| --- | --- |
| Horizontal crossing | Send a diagonal shot both ways. The tests compare both velocity components and reject a replay of the same transfer. |
| Active edge | Aim above the orange opening to bounce, then through it to cross. Separate the windows to remove the glow. |
| Heartbeat and respawn | Close the owner. The remaining window should have one ball and a solid wall within two seconds. The Playwright suite also suppresses messages without closing the peer. |
| Reset or spawn | Press **Reset ball** or **R** in the empty window. The old owner should release its ball. |
| Optional three-window relay | Open the direct sandbox link in a third window in the same profile. Place all three in a row and send the ball through the middle window. The [relay test](tests/browser.test.js) checks that only the last window owns it. Vertical handoff is outside this horizontal design. |
| Cleanup and console | Return home and relaunch. The Playwright suite checks channel shutdown, session restoration, page exceptions and console errors. |
| Demo and deployment | The screenshots above show both sides of a crossing. Render runs the unit tests and publishes only `public/` from `main`. |

## Repeat the tests

- `npm test` runs [the physics, geometry and ownership checks](tests/core.test.js) with Node alone.
- For [browser checks](tests/browser.test.js), install the optional test driver with `npm install --no-save --package-lock=false playwright-core@1.66.1`, then run `npm run test:browser`. The default browser is Microsoft Edge. Set `BROWSER=chrome` to use installed Chrome.
- For Firefox or WebKit, run `node node_modules/playwright-core/cli.js install firefox webkit`. Select the browser with the `BROWSER` environment variable and set `SITE` to the live URL, including the trailing slash. Leave `SITE` unset for localhost.
- To run [SafariDriver](tests/safari.js) on macOS, enable Safari remote automation, start `safaridriver -p 4444` and run `node tests/safari.js` in another terminal. The [browser workflow](.github/workflows/safari.yml) also supports manual runs on GitHub Actions.
- The browser suite uses real popup windows and BroadcastChannel messages with controlled desktop bounds for repeatable offsets. It checks flicks, replay rejection, returns, resets, timeouts, teardown and simultaneous startup. Set `CAPTURE=1` to refresh the screenshots.

For a manual check, slide one window down until the top of the other window’s facing edge stops glowing. Aim at that solid section, then aim at the orange section. Close the window holding the ball and check that the remaining visible window recovers within two seconds.
