// tts-prewarm.test.mjs — making the ack phrases ahead of time must not hold up
// a join. It used to run `say` 25 times with execFileSync, freezing the app for
// 13-19s, and after #1051 did it twice per join.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('../electron-app/tts.js');
const { TTSProvider } = globalThis;
const src = fs.readFileSync(new URL('../electron-app/tts.js', import.meta.url), 'utf8');

const tick = () => new Promise((r) => setImmediate(r));
// A provider whose synthesis finishes only when told to. `made` is the order.
function fake(config = {}) {
  const tts = new TTSProvider({ provider: 'macos-say', macosVoice: 'Ava', ...config });
  const made = [];
  const open = [];
  tts._doSynthesize = (text) => {
    made.push(text);
    const voice = tts.macosVoice;
    return new Promise((resolve, reject) => open.push({
      done: () => resolve(new TextEncoder().encode(`${voice}:${text}`).buffer), fail: reject,
    }));
  };
  const finish = async () => { open.shift().done(); await tick(); };
  const drain = async () => { while (open.length) await finish(); };
  return { tts, made, open, finish, drain };
}
const str = (buf) => new TextDecoder().decode(buf);

test('setting the call language does not remake a macOS voice\'s phrases', { skip: process.platform === 'linux' }, async () => {
  const { tts, made, drain } = fake();
  tts.prewarm(['Okay.', 'Right.']);
  await drain();
  tts.updateConfig({ language: 'en-US' });
  assert.equal(tts.prewarm(['Okay.', 'Right.']), 0);
  assert.deepEqual(made, ['Okay.', 'Right.']);
});

test('warming again part way through makes each phrase once, and adds the new ones', async () => {
  const { tts, made, drain } = fake();
  tts.prewarm(['One.', 'Two.']);
  tts.prewarm(['One.', 'Two.', 'Eins.']); // the call's language was set
  await drain();
  assert.deepEqual(made, ['One.', 'Two.', 'Eins.']);
});

test('a language change warms that language\'s phrases even in the same voice', () => {
  const main = fs.readFileSync(new URL('../electron-app/main.js', import.meta.url), 'utf8');
  const i = main.indexOf('applyVoice(plan.voice,');
  assert.match(main.slice(i, i + 500), /if \(ackCachePrewarmedForCall\) \{ ackCachePrewarmedForCall = false; prewarmAckCache\(\); \}/);
});

test('a different voice does remake them', async () => {
  const { tts, drain } = fake();
  tts.prewarm(['Okay.']);
  await drain();
  tts.updateConfig({ macosVoice: 'Anna' });
  assert.equal(tts.prewarm(['Okay.']), 1);
});

test('real speech starts at once, ahead of the phrases still waiting', async () => {
  const { tts, made, drain } = fake();
  tts.prewarm(['One.', 'Two.', 'Three.']);
  const said = tts.synthesize('Hello there.');
  assert.deepEqual(made, ['One.', 'Hello there.'], 'it does not even wait for the one in progress');
  await drain();
  assert.equal(str(await said), 'Ava:Hello there.');
  assert.deepEqual(made, ['One.', 'Hello there.', 'Two.', 'Three.']);
});

test('a network voice still makes one request at a time, real speech next', async () => {
  const { tts, made, finish, drain } = fake({ provider: 'polly' });
  tts.prewarm(['One.', 'Two.']);
  tts.synthesize('Hello there.');
  assert.deepEqual(made, ['One.']);
  await finish();
  assert.deepEqual(made, ['One.', 'Hello there.']);
  await drain();
  assert.deepEqual(made, ['One.', 'Hello there.', 'Two.']);
});

test('a voice change part way never files audio under the wrong voice', async () => {
  const { tts, made, drain } = fake();
  tts.prewarm(['One.', 'Two.']);
  tts.synthesize('Hi.');
  const late = tts.synthesize('Okay.'); // queued as Ava, made as Anna
  tts.updateConfig({ macosVoice: 'Anna' });
  await drain();
  assert.equal(str(await late), 'Anna:Okay.');
  assert.ok(!made.includes('Two.'), 'Ava phrases wait while another voice is in use');
  for (const [key, buf] of tts._cache) assert.equal(key.split('\0')[1], str(buf).split(':')[0]);
  tts.macosVoice = 'Ava'; // the one-off line is over
  tts.synthesize('Back.');
  await drain();
  assert.ok(made.includes('Two.'), 'and carry on afterwards');
});

test('one failed phrase is reported and the rest go on', async () => {
  const { tts, made, open, drain } = fake();
  const errors = [];
  tts.prewarm(['One.', 'Two.'], { onError: (t, e) => errors.push([t, e.message]) });
  open.shift().fail(new Error('no voice'));
  await tick();
  await drain();
  assert.deepEqual(errors, [['One.', 'no voice']]);
  assert.deepEqual(made, ['One.', 'Two.']);
});

test('phrases are kept on disk for the next launch; spoken lines are not', async () => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'vc-tts-'));
  try {
    const a = fake({ diskCacheDir: dir });
    a.tts.prewarm(['Okay.']);
    await a.drain();
    a.tts.synthesize('The password is fish.');
    await a.drain();
    assert.equal(fs.readdirSync(dir).length, 1, 'nothing said in a call is written');

    const b = fake({ diskCacheDir: dir });
    assert.equal(b.tts.prewarm(['Okay.']), 0);
    assert.equal(str(await b.tts.synthesize('Okay.')), 'Ava:Okay.');
    assert.equal(b.made.length, 0);

    const other = fake({ diskCacheDir: dir, macosVoice: 'Anna' });
    assert.equal(other.tts.prewarm(['Okay.']), 1, 'another voice has its own');
    await other.drain();

    const old = new Date(Date.now() - 40 * 86400e3);
    for (const f of fs.readdirSync(dir)) fs.utimesSync(join(dir, f), old, old);
    assert.equal(fake({ diskCacheDir: dir }).tts.prewarm(['Okay.']), 1, 'old ones are remade');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('no OS voice blocks the app while it renders', () => {
  const body = src.slice(src.indexOf('async _linuxEspeak('));
  assert.doesNotMatch(body, /(execFileSync|execSync|spawnSync)\(/);
});

test('the real macOS voice renders without blocking the event loop', { skip: process.platform !== 'darwin' }, async () => {
  const tts = new TTSProvider({ provider: 'macos-say' });
  let worst = 0; let last = performance.now();
  const t = setInterval(() => { const n = performance.now(); worst = Math.max(worst, n - last); last = n; }, 5);
  const buf = await tts.synthesize('Okay.');
  clearInterval(t);
  assert.equal(new TextDecoder().decode(buf.slice(0, 4)), 'RIFF');
  assert.ok(worst < 200, `blocked for ${Math.round(worst)}ms`);
});
