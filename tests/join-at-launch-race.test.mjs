// join-at-launch-race.test.mjs — a join right after launch must end at 'in-call'.
//
// 2027-01-01, test-meet-guest-2 on the Mac mini. The join came while the app's
// own idle page was still loading, and the bot sat in the call with its status
// stuck at 'navigating':
//
//   32.230  join_call                       → navigating
//   32.260  /bot-view reports its landing   → read as a failed join, room cleared
//   32.305  the meeting URL is requested (and loads fine)
//   41.406  the bot is in the call          → in-call
//   41.435  start-sync re-establishes the room → navigating, for good
//
// Either fix alone avoids the stuck status; both steps were wrong.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
require('../electron-app/local-server.js');
const LocalServer = globalThis.LocalServer;
const { judgeLanding } = require('../electron-app/meet-landing.js');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const main = readFileSync(join(root, 'electron-app/main.js'), 'utf8');
const ROOM = 'abc-defg-hij';

function server(t, opts = {}) {
  const s = new LocalServer({ port: 0, ...opts });
  // No network: presence is not what is under test.
  s._registerPresence = () => {};
  s._refreshPresencePeers = () => {};
  s._deregisterPresence = () => {};
  t.after(() => s.clearRoom());
  return s;
}

// --- Step 2: the idle page's landing ---------------------------------------

test('the idle page reporting before the meeting was requested is not a failed join', () => {
  const idleView = {};
  assert.equal(judgeLanding({ callStatus: 'navigating', sender: idleView, joinView: null }).failed, false);
});

test('a late report from the replaced view is not a failed join either', () => {
  const idleView = {};
  const meetingView = {};
  for (const callStatus of ['navigating', 'joining']) {
    assert.equal(judgeLanding({ callStatus, sender: idleView, joinView: meetingView }).failed, false);
  }
});

test('the view that was sent to the meeting landing elsewhere still fails the join', () => {
  // Including on the idle page: something abandoned the join, and ignoring it
  // would leave the status at 'navigating' with nothing said (#346, #409).
  const meetingView = {};
  for (const callStatus of ['navigating', 'joining']) {
    assert.equal(judgeLanding({ callStatus, sender: meetingView, joinView: meetingView }).failed, true);
  }
});

test('at rest no landing is a failure', () => {
  const view = {};
  for (const callStatus of ['idle', 'in-call', 'after-call-work', 'call-complete']) {
    assert.equal(judgeLanding({ callStatus, sender: view, joinView: view }).failed, false);
  }
});

test('main.js marks the join view only when it requests the meeting, and judges by sender', () => {
  const at = main.indexOf('async function _openMeetInFreshView(');
  const body = main.slice(at, main.indexOf('\n}\n', at));
  const cleared = body.indexOf('meetJoinContents = null;');
  const marked = body.indexOf('meetJoinContents = meetView.webContents;');
  const loaded = body.indexOf('meetView.webContents.loadURL(urlToLoad)');
  assert.ok(cleared > -1 && cleared < body.indexOf('await '), 'forgets the last join before its first await');
  assert.ok(marked > cleared && marked < loaded, 'marks the fresh view just before loading the meeting');

  // A finished call's view goes back to the idle page; a quick rejoin must not
  // be blamed for that load either. Only when no join is in flight.
  const idle = main.slice(main.indexOf('function loadIdlePage('), main.indexOf('loadURL(getIdleUrl())'));
  assert.match(idle, /if \(!inFlight\) meetJoinContents = null;/);

  const h = main.indexOf("ipcMain.on('meet-landing'");
  const handler = main.slice(h, main.indexOf('executeJavaScript', h));
  assert.match(handler, /judgeLanding\(\{[^}]*sender: event\.sender,[^}]*joinView: meetJoinContents/);
  assert.match(handler, /if \(!verdict\.failed\) \{\n.*verdict\.why.*\n\s*return;/);
});

// --- Step 4: re-establishing the room --------------------------------------

test('re-establishing the room of a call in progress keeps in-call', (t) => {
  const seen = [];
  const s = server(t, { onCallStatusChange: (st) => seen.push(st) });
  s.setRoom(ROOM);
  s.clearRoom();                 // the join was wrongly declared failed
  s.setCallStatus('joining');    // the page carried on regardless
  s.setCallStatus('in-call');
  seen.length = 0;

  s.setRoom(ROOM, { callInProgress: true });

  assert.equal(s.callStatus, 'in-call');
  assert.equal(s.roomId, ROOM);
  assert.deepEqual(seen, [], 'no status flicker for the avatar and recorder to react to');
});

test('the recovered call gets its own id and keeps its watchdogs', (t) => {
  const s = server(t);
  s.setCallStatus('joining');    // no room: the id minted here says 'call-…'
  s.setCallStatus('in-call');
  assert.match(s.callId, /^call-/);

  s.setRoom(ROOM, { callInProgress: true });

  assert.ok(s.callId?.startsWith(`${ROOM}-`), `id names the room, got ${s.callId}`);
  assert.ok(s.callStartedAt);
  assert.ok(s._inCallSince > 0, 'no-agent clock runs');
  assert.ok(s._noAgentWatchdog, 'no-agent watchdog runs');
  assert.ok(s._aloneWatchdog, 'alone watchdog runs');
  assert.ok(s._presenceTimer, 'presence heartbeat runs');
});

test('an ordinary setRoom still announces a join, even from in-call', (t) => {
  const s = server(t);
  s.setRoom(ROOM);
  s.setCallStatus('in-call');
  s.setRoom('xyz-wxyz-xyz');     // moving to another meeting
  assert.equal(s.callStatus, 'navigating');
});

test('callInProgress does not invent an in-call the page never reported', (t) => {
  const s = server(t);
  s.setRoom(ROOM, { callInProgress: true });
  assert.equal(s.callStatus, 'navigating');
});

test('start-sync is the caller that says the call is in progress', () => {
  const at = main.indexOf("ipcMain.on('start-sync'");
  const body = main.slice(at, main.indexOf('sync.updateConfig', at));
  assert.match(body, /setRoom\(meetCode, \{ callInProgress: true \}\)/);
});
