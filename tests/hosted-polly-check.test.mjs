// hosted-polly-check.test.mjs — a network blip must not take a bot's Amazon
// voice away. 2027-01-01: the 6-hourly check hit ERR_NETWORK_CHANGED, was read
// as "no hosted voices", and the next call spoke in the Mac voice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { readHostedPolly } = require('../electron-app/hosted-polly.js');
require('../electron-app/tts.js');
const { TTSProvider } = globalThis;
const main = fs.readFileSync(new URL('../electron-app/main.js', import.meta.url), 'utf8');

const usage = { voices: [{ id: 'Stephen' }], spentMicros: 0, limitMicros: 5e6 };
const noAnswer = [{ status: 0, json: null, error: 'net::ERR_NETWORK_CHANGED' }, { status: 502, json: null }, { status: 429, json: null }, undefined];

test('no answer keeps the voices the bot has, and asks again', () => {
  for (const r of noAnswer) assert.deepEqual(readHostedPolly(r, usage), { hosted: usage, retry: true });
});

test('no answer at launch turns nothing on, but asks again', () => {
  for (const r of noAnswer) assert.deepEqual(readHostedPolly(r, null), { hosted: null, retry: true });
});

test('the site saying no is final: signed out, used up, or not offered', () => {
  for (const r of [{ status: 401 }, { status: 403 }, { status: 404 }, { status: 200, json: { ...usage, spentMicros: 5e6 } }, { status: 200, json: null }]) {
    assert.deepEqual(readHostedPolly(r, usage), { hosted: null, retry: false });
  }
});

test('the site saying yes turns them on', () => {
  assert.deepEqual(readHostedPolly({ status: 200, json: usage }, null), { hosted: usage, retry: false });
});

test('after a blip, a bot with an expired AWS sign-in still speaks through the site', async () => {
  const tts = new TTSProvider({ provider: 'polly' });
  tts.pollyRelay = async () => ({ status: 200, buffer: new ArrayBuffer(4) });
  tts._pollyClient = () => ({ config: { credentials: async () => { throw new Error('Your session has expired'); } } });
  tts.hostedPolly = readHostedPolly(noAnswer[0], usage).hosted;
  assert.equal(await tts.pollyMode(), 'hosted');
  assert.equal((await tts.synthesize('Hi Stan, it is Jimmy, on the far end of the line today.')).byteLength, 4);
});

test('main retries on no answer, and never clears the voices for one', () => {
  const body = main.slice(main.indexOf('async function checkHostedPolly()'), main.indexOf('// Give the room back when the call ends'));
  assert.match(body, /if \(retry\) \{[\s\S]*?setTimeout\(checkHostedPolly, RETRY_MS\)[\s\S]*?return;/);
  assert.doesNotMatch(body, /tts\.hostedPolly = null/);
});
