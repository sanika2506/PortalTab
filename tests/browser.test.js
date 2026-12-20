import assert from 'node:assert/strict';
import { chromium, firefox, webkit } from 'playwright-core';
import { server } from '../server.js';

const name = process.env.BROWSER || 'msedge';
const engine = { firefox, webkit, chromium }[name];
const browser = await (engine || chromium).launch(engine ? {} : {channel:name});
console.log(name, browser.version());
const errors = [];
const capture = process.env.CAPTURE === '1';
try {
  const context = await browser.newContext({ viewport: {width: 800, height: 600} });
  context.setDefaultTimeout(6000);
  context.on('page', page => {
    page.on('pageerror', err => errors.push(err.message));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  });
  let url = process.env.SITE;
  if (!url) {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    url = 'http://127.0.0.1:' + server.address().port + '/';
  }

  // Use real browser channels and frames. Only desktop geometry is simulated.
  await context.addInitScript(() => {
    window.pos = window.opener ? {x:800, y:80} : {x:0, y:20};
    const getters = {
      screenX: () => pos.x, screenY: () => pos.y,
      outerWidth: () => innerWidth, outerHeight: () => innerHeight + 80
    };
    for (const [key, get] of Object.entries(getters)) Object.defineProperty(window, key, {get});
    const post = BroadcastChannel.prototype.postMessage;
    BroadcastChannel.prototype.postMessage = function(message) {
      if (message.type === 'handoff') window.sent = message;
      if (!window.silent) post.call(this, message);
    };
  });

  const a = await context.newPage();
  await a.goto(url);
  assert.equal(await a.evaluate(() => !!window.portalTab), false);
  for (const width of [320, 390, 768, 1024, 1440]) {
    await a.setViewportSize({width, height:900});
    await a.evaluate(() => document.fonts.ready);
    assert.ok(await a.evaluate(() => document.body.scrollWidth <= innerWidth));
  }
  if (capture) await a.screenshot({path:'docs/landing.png', fullPage:true});
  await a.setViewportSize({width:800, height:600});
  await a.click('a[href="#guide"]');
  await a.waitForURL('**/#guide');
  await a.click('.launch');
  await a.waitForFunction(() => window.portalTab?.state.ball);
  assert.ok(await a.evaluate(() => court.width === innerWidth && court.height === innerHeight && document.body.scrollHeight === innerHeight));
  const set = (page,x,y,vx,vy) => page.evaluate(values => {
    Object.assign(portalTab.state.ball, values, {throat:null});
  }, {x,y,vx,vy});
  const state = page => page.evaluate(() => portalTab.state);
  await set(a,300,300,0,0);
  await a.mouse.move(300,300);
  await a.mouse.down();
  await a.mouse.move(430,260,{steps:10});
  await a.mouse.up();
  const flick = (await state(a)).ball;
  assert.ok(flick.vx > 0 && flick.vy < 0);
  await set(a,400,300,0,0);
  console.log('Landing page, launch, full viewport and flick OK');

  const popup = a.waitForEvent('popup');
  await a.click('#open-peer');
  const b = await popup;
  console.log('Popup opened');
  await b.waitForFunction(() => !!window.portalTab);
  console.log('Peer ready', (await state(b)).bounds);
  await a.waitForFunction(() => portalTab.state.room.right?.top === 60);
  await b.waitForFunction(() => window.portalTab?.state.room.left?.bottom === 540);
  assert.equal((await state(b)).ball, null);
  await a.click('#status');
  assert.match(await a.textContent('#hud-portal'), /60 px lower/);
  await b.click('#status');
  await b.evaluate(() => document.activeElement.blur());
  await a.waitForTimeout(550);
  await set(a,740,200,600,0);
  await b.waitForFunction(() => portalTab.state.handoffsAccepted === 1);
  const sent = await a.evaluate(() => window.sent);
  const got = (await state(b)).lastHandoff;
  assert.equal(sent.desktopY,300);
  assert.equal(got.localY,140);
  assert.equal(got.vx,600);
  assert.equal((await state(a)).ball,null);
  console.log('Captured transfer', JSON.stringify(sent));
  await a.evaluate(() => portalTab.sync.post(window.sent));
  await b.waitForFunction(() => portalTab.state.handoffsRefused === 1);
  assert.equal((await state(b)).handoffsAccepted,1);
  if (capture) await b.screenshot({path:'docs/arrived.png'});
  await set(b,80,260,-500,120);
  await a.waitForFunction(() => portalTab.state.handoffsAccepted === 1);
  const back = (await state(a)).lastHandoff;
  assert.equal(back.vx,-500);
  assert.equal(back.vy,120);
  assert.equal(back.localY,(await state(b)).lastHandoff.localY + 60);
  if (capture) {
    await Promise.all([a.screenshot({path:'docs/left.png'}), b.screenshot({path:'docs/right.png'})]);
  }
  await set(a,740,40,700,0);
  await a.waitForFunction(() => portalTab.state.ball?.vx === -700);
  await set(a,400,300,2300,0);
  await a.waitForFunction(() => portalTab.state.handoffsAccepted >= 4, null, {timeout:10000});
  await set(a,400,300,0,0);
  const rally = await state(a), other = await state(b);
  assert.equal(rally.version,1);
  assert.equal(rally.handoffsAccepted,other.handoffsSent);
  assert.equal(rally.handoffsSent,other.handoffsAccepted);
  assert.equal(other.ball,null);
  console.log('Offset, reverse, replay, partial wall and rally OK');

  await b.evaluate(() => pos.x += 150);
  await a.waitForFunction(() => !portalTab.state.room.right && document.querySelector('#status').dataset.state === 'connected');
  await b.evaluate(() => pos.x -= 150);
  await a.setViewportSize({width:800,height:460});
  await a.waitForFunction(() => portalTab.state.room.right?.bottom === 460);
  await b.waitForFunction(() => portalTab.state.room.left?.bottom === 400);
  await a.setViewportSize({width:800,height:600});
  await b.click('#reset');
  await a.waitForFunction(() => !portalTab.state.ball);
  await b.keyboard.press('r');
  await a.waitForFunction(() => portalTab.state.version === 3);
  await set(b,200,200,0,0);
  await b.evaluate(() => window.silent = true);
  const started = Date.now();
  await a.waitForFunction(() => !portalTab.state.room.right && portalTab.state.ball);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2000);
  assert.equal((await state(a)).version,4);
  await set(a,400,300,0,0);
  await b.evaluate(() => { window.silent = false; portalTab.sync.sendPresence(); });
  await a.waitForFunction(() => portalTab.state.room.right);
  await b.waitForFunction(() => !portalTab.state.ball && portalTab.state.version === 4);
  await b.close();
  await a.waitForFunction(() => !portalTab.sync.peers.size);
  assert.equal((await state(a)).version,4);
  console.log('Move, resize, resets and silent recovery OK in ' + elapsed + ' ms');

  const join = a.waitForEvent('popup');
  await a.click('#open-peer');
  const c = await join;
  await c.waitForFunction(() => window.portalTab?.state.room.left);
  await c.click('#reset');
  await a.waitForFunction(() => !portalTab.state.ball);
  await c.close();
  await a.waitForFunction(() => portalTab.state.ball && portalTab.state.version === 6);
  if (capture) {
    await a.waitForTimeout(470);
    await a.screenshot({path:'docs/restored.png'});
  }
  const lastPopup = a.waitForEvent('popup');
  await a.click('#open-peer');
  const lost = await lastPopup;
  await a.waitForFunction(() => portalTab.state.room.right);
  await lost.evaluate(() => {
    // Disappear during the transfer, before the receiver can accept it.
    window.silent = true;
    portalTab.sync.stop();
  });
  await set(a,770,300,900,0);
  const count = (await state(a)).version;
  await a.waitForFunction(() => !portalTab.state.ball);
  await lost.close();
  await a.waitForFunction(() => portalTab.state.ball && !portalTab.sync.peers.size, null, {timeout:2000});
  assert.equal((await state(a)).version,count+1);
  await a.evaluate(() => window.old = portalTab.id);
  await a.click('.home-link');
  await a.waitForFunction(() => !window.portalTab);
  await a.goBack();
  await a.waitForFunction(() => window.portalTab && portalTab.id !== window.old);
  await a.evaluate(() => {
    window.previous = portalTab;
    window.dispatchEvent(new Event('beforeunload'));
    window.dispatchEvent(new Event('pagehide'));
  });
  assert.ok(await a.evaluate(() => previous.sync.closed && !window.portalTab));
  await a.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  await a.waitForFunction(() => window.portalTab && portalTab.id !== previous.id);
  await a.close();
  const d = await context.newPage(), e = await context.newPage();
  await Promise.all([d.goto(url+'#play'),e.goto(url+'#play')]);
  await d.waitForTimeout(1800);
  const pair = await Promise.all([state(d),state(e)]);
  assert.equal(pair.filter(s => s.ball).length,1);
  assert.equal(pair[0].ownerId,pair[1].ownerId);
  // Put two independently opened pages next to a third, with no opener link.
  await d.evaluate(() => { portalTab.resetBall(); Object.assign(portalTab.state.ball,{vx:0,vy:0}); });
  await e.evaluate(() => pos.x = 800);
  const f = await context.newPage();
  await f.goto(url+'#play');
  await f.evaluate(() => pos.x = 1600);
  await e.waitForFunction(() => portalTab.state.room.left && portalTab.state.room.right);
  await f.waitForFunction(() => portalTab.state.room.left && !portalTab.state.ball);
  await set(d,700,300,600,0);
  await f.waitForFunction(() => portalTab.state.handoffsAccepted === 1);
  assert.equal((await state(f)).ball.vx,600);
  assert.equal((await state(d)).ball,null);
  assert.equal((await state(e)).ball,null);
  console.log('Three-window relay OK');
  assert.deepEqual(errors,[]);
  console.log('Owner close, home, history, teardown, simultaneous startup OK. No console errors.');
} finally {
  await browser.close();
  server.close();
}
