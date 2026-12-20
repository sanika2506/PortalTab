import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

const url = 'https://portaltab-9p07.onrender.com/';
let session = '';
async function request(path, data, method = data ? 'POST' : 'GET') {
  const response = await fetch('http://localhost:4444/session' + session + path, {
    method, headers: {'Content-Type':'application/json'}, body:JSON.stringify(data)
  });
  const {value} = await response.json();
  if (!response.ok) throw Error(path + ' ' + JSON.stringify(value));
  return value;
}
const js = script => request('/execute/sync',{script,args:[]});
async function waitFor(test, timeout = 7000) {
  const start = Date.now();
  while (Date.now()-start < timeout) {
    if (await js('return ' + test)) return;
    await sleep(60);
  }
  throw Error(test + ' timed out ' + JSON.stringify(await js('return window.portalTab?.state')));
}
const use = handle => request('/window',{handle});
async function click(selector) {
  const el = await request('/element',{using:'css selector',value:selector});
  await request('/element/'+Object.values(el)[0]+'/click',{});
}
const result = await request('',{capabilities:{alwaysMatch:{browserName:'safari'}}});
console.log(result.capabilities.browserName, result.capabilities.browserVersion);
session = '/' + result.sessionId;
try {
  await request('/url',{url});
  await click('.launch');
  await waitFor('window.portalTab?.state.ball');
  const a = await request('/window');
  const rect = await request('/window/rect',{x:0,y:35,width:550,height:600});
  await click('#open-peer');
  await sleep(2000);
  const b = (await request('/window/handles')).find(h => h !== a);
  assert.ok(b,'second window opened');
  await use(b);
  await request('/window/rect',{x:rect.x+rect.width,y:95,width:550,height:600});
  await waitFor('window.portalTab?.sync.peers.size === 1');
  console.log('B',await js('return portalTab.state.bounds'));
  await use(a);
  console.log('A',await js('return portalTab.state.bounds'));
  await waitFor('portalTab.state.room.right');
  await js('portalTab.resetBall();Object.assign(portalTab.state.ball,{x:innerWidth-70,y:240,vx:220,vy:10})');
  await waitFor('portalTab.state.lastHandoff?.direction === "sent" && !portalTab.state.ball');
  const sent = await js('return portalTab.state.lastHandoff');
  await use(b);
  await waitFor('portalTab.state.ball && portalTab.state.lastHandoff?.direction === "accepted"');
  const got = await js('return portalTab.state.lastHandoff');
  assert.equal(got.seq,sent.seq);
  assert.equal(got.localY + got.viewportTop,sent.desktopY);
  assert.equal(got.vx,220);
  assert.equal(got.vy,10);
  console.log('Verified transfer',sent.desktopY,got.localY);
  await js('Object.assign(portalTab.state.ball,{x:70,y:200,vx:-220,vy:0,throat:null})');
  await use(a);
  await waitFor('portalTab.state.ball && portalTab.state.lastHandoff?.direction === "accepted"');
  await use(b);
  await click('#reset');
  await js('portalTab.state.ball.vx = 0');
  await use(a);
  await waitFor('!portalTab.state.ball');
  await use(b);
  const start = Date.now();
  await request('/window',undefined,'DELETE');
  await use(a);
  await waitFor('portalTab.state.ball && !portalTab.state.room.right',2000);
  console.log('Return, reset and recovery',Date.now()-start);
  assert.ok(Date.now()-start < 2000);
  await click('.home-link');
  await waitFor('!window.portalTab');
} finally {
  await request('',undefined,'DELETE');
}
