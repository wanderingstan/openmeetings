// share-address-guard.test.mjs: a hosted bot's shared screen stays on the public web.
//
// Run: node --test tests/share-address-guard.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { shareRequestAllowed } = require('../electron-app/share-address-guard.js');

const names = { 'example.com': ['93.184.215.14'], 'inside.example': ['127.0.0.1'], 'mixed.example': ['93.184.215.14', '10.0.0.9'], 'v6.example': ['2606:2800:21f:cb07::1'] };
const resolve = async (h) => { if (!names[h]) throw new Error('ENOTFOUND'); return names[h].map((address) => ({ address })); };
const allowed = (url) => shareRequestAllowed(url, { ownPort: 7870, resolve });

test('public pages, and what a page carries inside itself, load', async () => {
  for (const u of ['https://example.com/a', 'http://example.com/', 'wss://example.com/s', 'https://v6.example/', 'https://1.1.1.1/', 'data:text/html,hi', 'blob:https://example.com/1']) {
    assert.equal(await allowed(u), true, u);
  }
});

test('this machine and the private network do not, however they are written', async () => {
  for (const u of ['http://127.0.0.1:7864/api/instances', 'http://127.1/', 'http://2130706433/', 'http://0.0.0.0/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/',
    'http://169.254.169.254/latest/', 'http://10.1.2.3/', 'http://172.20.0.1/', 'http://192.168.1.1/', 'http://100.71.73.54/', 'http://[fd00::1]/',
    'ws://127.0.0.1:9222/', 'https://inside.example/', 'https://mixed.example/', 'https://nowhere.example/', 'file:///etc/passwd', 'nonsense']) {
    assert.equal(await allowed(u), false, u);
  }
});

test("the app's own board and images load, and nothing else on its port", async () => {
  assert.equal(await allowed('http://127.0.0.1:7870/board/abc123/'), true);
  assert.equal(await allowed('http://127.0.0.1:7870/asset/abc123'), true);
  for (const u of ['http://127.0.0.1:7870/api/sync/no-room', 'http://127.0.0.1:7870/docs', 'http://127.0.0.1:7871/asset/abc123', 'http://127.0.0.1:7870/board/../api/status']) {
    assert.equal(await allowed(u), false, u);
  }
});

test('the share window asks before every request, only when it runs signed out', () => {
  const main = readFileSync(new URL('../electron-app/main.js', import.meta.url), 'utf8');
  const handler = main.slice(main.indexOf('sess.webRequest.onBeforeRequest('), main.indexOf('sess.webRequest.onCompleted('));
  assert.match(handler, /if \(!SHARE_SIGNED_OUT\) return callback\(\{\}\);[\s\S]*shareRequestAllowed\(details\.url[\s\S]*cancel: !ok/);
});
