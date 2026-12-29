// share-permissions.test.mjs: a website on the shared screen can't listen in.
//
// Run: node --test tests/share-permissions.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { markSharePage, mayUseMedia } = require('../electron-app/share-permissions.js');
const win = () => ({ webContents: new EventEmitter() });
const MEDIA = ['media', 'microphone', 'camera', 'display-capture'];

test('the call view keeps its microphone and camera, and nothing beyond media', () => {
  const call = win();
  for (const p of MEDIA) assert.equal(mayUseMedia(call.webContents, p), true, p);
  assert.equal(mayUseMedia(null, 'media'), true);
  for (const p of ['geolocation', 'midi', 'hid', 'openExternal']) assert.equal(mayUseMedia(call.webContents, p), false, p);
});

test('a page in the share window gets none of them, nor does a popup it opens', () => {
  const share = win(), popup = win(), second = win();
  markSharePage(share);
  share.webContents.emit('did-create-window', popup);
  popup.webContents.emit('did-create-window', second);
  for (const w of [share, popup, second]) for (const p of MEDIA) assert.equal(mayUseMedia(w.webContents, p), false, p);
});

test('main.js marks the share window and asks here for both handlers', () => {
  const main = readFileSync(new URL('../electron-app/main.js', import.meta.url), 'utf8');
  assert.match(main, /markSharePage\(win\);/);
  assert.equal(main.match(/mayUseMedia\(webContents, permission\)/g).length, 2);
});
