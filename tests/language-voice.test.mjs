// language-voice.test.mjs: the bot's voice follows the call's language, and the
// user's own choice of voice survives the trip.
//
// Run: node --test tests/language-voice.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  POLLY_BY_TAG, languageBase, pickSystemVoice, pickPollyVoice, planVoice, recordChoice, espeakVoice,
} = require('../electron-app/language-voice.js');
const { pollyEntries } = require('../electron-app/voice-catalog.js');
const { soundsFor } = require('../electron-app/ack/sounds.js');
const ack = require('../electron-app/ack/index.js');
const { PREFERENCES } = require('../electron-app/preferences-schema.js');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const main = readFileSync(join(root, 'electron-app/main.js'), 'utf8');
const mcp = readFileSync(join(root, 'mcp-server/server.js'), 'utf8');

const sys = (name, locale, tier = 2) => ({ name, locale, tier });
const SYSTEM = [
  sys('Ava (Premium)', 'en_US', 0), sys('Daniel (English (UK))', 'en_GB'), sys('Zarvox', 'en_US'),
  sys('Eddy (German (Germany))', 'de_DE'), sys('Anna (German (Germany))', 'de_DE'),
  sys('Eddy (Spanish (Mexico))', 'es_MX'), sys('Mónica', 'es_ES'), sys('Paulina', 'es_MX'),
  sys('Sinji', 'zh_HK'), sys('Tingting', 'zh_CN'), sys('Nora', 'nb_NO'), sys('Sara (Danish (Denmark))', 'da_DK'),
  sys('Milena', 'ru_RU'),
];
const pv = (Id, LanguageCode, ...SupportedEngines) => ({ Id, Name: Id, LanguageCode, SupportedEngines });
const POLLY = [
  pv('Stephen', 'en-US', 'generative', 'neural'), pv('Vicki', 'de-DE', 'generative', 'neural'),
  pv('Daniel', 'de-DE', 'generative', 'neural'), pv('Lupe', 'es-US', 'generative'),
  pv('Sergio', 'es-ES', 'generative'), pv('Andres', 'es-MX', 'generative'),
  pv('Zhiyu', 'cmn-CN', 'neural'), pv('Hiujin', 'yue-CN', 'neural'), pv('Maxim', 'ru-RU', 'standard'),
];
const ctx = (over = {}) => ({
  hasElevenLabsKey: false, hasHostedPolly: false, systemVoices: SYSTEM, voiceboxProfiles: [], canEspeak: false,
  loadPolly: async () => ({ raw: [], hosted: false }), ...over,
});
const withPolly = (over = {}) => ctx({ loadPolly: async () => ({ raw: POLLY, hosted: false }), ...over });
const AVA = { ttsProvider: 'macos-say', macosVoice: 'Ava (Premium)' };
const STEPHEN = { ttsProvider: 'polly', pollyVoice: 'Stephen', pollyEngine: 'generative' };
const ELEVEN = { ttsProvider: 'elevenlabs', ttsVoiceId: 'abc' };

test('the ways Meet, Polly and macOS spell a language come out the same', () => {
  for (const group of [['cmn-Hans-CN', 'zh_CN', 'cmn-CN'], ['yue-Hant-HK', 'zh_HK', 'yue-CN'],
    ['nb-NO', 'nb_NO', 'no-NO'], ['ar-x-LEVANT', 'ar_001', 'arb'], ['de-DE', 'de_AT', 'de']]) {
    assert.equal(new Set(group.map(languageBase)).size, 1, group.join(' '));
  }
  assert.notEqual(languageBase('zh_HK'), languageBase('zh_CN'));
});

test('a system voice: right region first, and Anna before the robotic Eddy', () => {
  assert.equal(pickSystemVoice(SYSTEM, 'de-DE').name, 'Anna (German (Germany))');
  assert.equal(pickSystemVoice(SYSTEM, 'es-MX').name, 'Paulina');
  assert.equal(pickSystemVoice(SYSTEM, 'es-ES').name, 'Mónica');
  assert.equal(pickSystemVoice(SYSTEM, 'cmn-Hans-CN').name, 'Tingting');
  assert.equal(pickSystemVoice(SYSTEM, 'en-US').name, 'Ava (Premium)');
  assert.equal(pickSystemVoice(SYSTEM, 'th-TH'), null);
});

test('a Polly voice: the listed one, its region, and only engines that can be reached', () => {
  assert.deepEqual([pickPollyVoice(POLLY, 'de-DE').id, pickPollyVoice(POLLY, 'de-DE').engine], ['Daniel', 'generative']);
  assert.equal(pickPollyVoice(POLLY, 'es-US').id, 'Lupe', 'not in the list, but Polly has that region');
  assert.equal(pickPollyVoice(POLLY, 'es-AR').id, 'Sergio', 'no such region: the listed voice for the language');
  assert.equal(pickPollyVoice(POLLY, 'yue-Hant-HK').id, 'Hiujin');
  assert.equal(pickPollyVoice(POLLY, 'ru-RU').id, 'Maxim');
  assert.equal(pickPollyVoice(POLLY, 'ru-RU', { hosted: true }), null, 'hosted voices have no standard engine');
  assert.equal(pickPollyVoice(POLLY, 'da-DK'), null);
  for (const [tag, [id, engine]] of Object.entries(POLLY_BY_TAG)) {
    assert.ok(id && ['generative', 'neural', 'standard'].includes(engine), tag);
  }
});

test('a bilingual Polly voice is found though Polly files it under English', async () => {
  const raw = [...POLLY, pv('Arjun', 'en-IN', 'generative')];
  assert.equal(pickPollyVoice(raw, 'hi-IN', { hosted: true }).id, 'Arjun');
  const arjun = { ttsProvider: 'polly', pollyVoice: 'Arjun', pollyEngine: 'generative' };
  const c = ctx({ loadPolly: async () => ({ raw, hosted: true }) });
  for (const tag of ['hi-IN', 'en-IN']) assert.equal((await planVoice({ tag, voice: arjun, ctx: c })).use, 'own', tag);
});

test('an English voice gives way in German, and comes back with English', async () => {
  const de = await planVoice({ tag: 'de-DE', previousTag: 'en-US', voice: STEPHEN, ctx: withPolly() });
  assert.equal(de.use, 'auto');
  assert.deepEqual(de.voice, { ttsProvider: 'polly', pollyVoice: 'Daniel', pollyEngine: 'generative' });
  assert.equal(de.fallbackSystemVoice, 'Anna (German (Germany))', 'if Polly fails, still German');
  // The stored preferences are untouched, so English finds Stephen again.
  const en = await planVoice({ tag: 'en-US', previousTag: 'de-DE', voice: STEPHEN, choices: de.choices, ctx: withPolly() });
  assert.deepEqual(en.voice, STEPHEN);
});

test('a voice picked while in German is the German voice, and the English one still returns', async () => {
  const c = withPolly();
  const de = await planVoice({ tag: 'de-DE', previousTag: 'en-US', voice: AVA, ctx: c });
  const vicki = { ttsProvider: 'polly', pollyVoice: 'Vicki', pollyEngine: 'neural' };
  let choices = recordChoice(de.choices, vicki, 'de-DE');
  // Now the stored preferences say Vicki.
  const en = await planVoice({ tag: 'en-US', previousTag: 'de-DE', voice: vicki, choices, ctx: c });
  assert.equal(en.use, 'choice');
  assert.deepEqual(en.voice, AVA);
  choices = en.choices;
  const again = await planVoice({ tag: 'de-DE', previousTag: 'en-US', voice: AVA, choices, ctx: c });
  assert.deepEqual(again.voice, vicki);
});

test('an English voice the user picks while in German is kept: it is their choice', async () => {
  const choices = recordChoice({}, AVA, 'de-DE');
  const plan = await planVoice({ tag: 'de-DE', voice: AVA, choices, ctx: withPolly() });
  assert.deepEqual(plan.voice, AVA);
});

test('a voice picked with no language set is the voice, and older picks go', () => {
  assert.deepEqual(recordChoice({ en: AVA, de: STEPHEN }, ELEVEN, ''), {});
});

test('a German voice picked before any language was set is still there for German', async () => {
  const anna = { ttsProvider: 'macos-say', macosVoice: 'Anna (German (Germany))' };
  const en = await planVoice({ tag: 'en-US', voice: anna, ctx: ctx() });
  assert.equal(en.use, 'auto');
  assert.equal(en.voice.macosVoice, 'Ava (Premium)');
  assert.deepEqual(en.choices, { de: anna });
});

test('an ElevenLabs voice is kept: it speaks the language already', async () => {
  const c = withPolly({ hasElevenLabsKey: true });
  const plan = await planVoice({ tag: 'de-DE', previousTag: 'en-US', voice: ELEVEN, ctx: c });
  assert.equal(plan.use, 'own');
  assert.equal(plan.fallbackSystemVoice, 'Anna (German (Germany))', 'its fallback voice is German too');
  const yue = await planVoice({ tag: 'yue-Hant-HK', previousTag: 'en-US', voice: ELEVEN, ctx: c });
  assert.equal(yue.voice.pollyVoice, 'Hiujin', 'except where ElevenLabs lacks the language');
});

test('an ElevenLabs key with no voice picked is planned as the hosted Polly default (#1061)', async () => {
  const c = withPolly({ hasElevenLabsKey: true, hasHostedPolly: true });
  const en = await planVoice({ tag: 'en-US', voice: {}, ctx: c });
  assert.equal(en.use, 'own');
  assert.match(en.label, /^Stephen \(Amazon Polly/);
  const de = await planVoice({ tag: 'de-DE', voice: { ttsProvider: 'elevenlabs' }, ctx: c });
  assert.equal(de.voice.pollyVoice, 'Daniel');
  const env = await planVoice({ tag: 'de-DE', voice: {}, ctx: { ...c, elevenLabsVoiceOverride: 'abc' } });
  assert.equal(env.label, 'your ElevenLabs voice');
});

test('someone on a built-in voice stays on this computer, and Polly is not even asked', async () => {
  let asked = 0;
  const c = ctx({ loadPolly: async () => { asked += 1; return { raw: POLLY, hosted: false }; } });
  const plan = await planVoice({ tag: 'de-DE', previousTag: 'en-US', voice: AVA, ctx: c });
  assert.deepEqual(plan.voice, { ttsProvider: 'macos-say', macosVoice: 'Anna (German (Germany))' });
  assert.equal(asked, 0);
});

test('no Polly voice for the language: the system one; nothing at all: say so', async () => {
  const hosted = withPolly({ loadPolly: async () => ({ raw: POLLY, hosted: true }) });
  assert.equal((await planVoice({ tag: 'ru-RU', voice: STEPHEN, ctx: hosted })).voice.macosVoice, 'Milena');
  assert.equal((await planVoice({ tag: 'da-DK', voice: STEPHEN, ctx: hosted })).voice.macosVoice, 'Sara (Danish (Denmark))');
  const none = await planVoice({ tag: 'th-TH', voice: STEPHEN, ctx: hosted });
  assert.equal(none.use, 'none');
  assert.deepEqual(none.voice, STEPHEN);
  // A roster that cannot be read is the same as no roster.
  const broken = withPolly({ loadPolly: async () => { throw new Error('offline'); } });
  assert.equal((await planVoice({ tag: 'de-DE', voice: STEPHEN, ctx: broken })).voice.macosVoice, 'Anna (German (Germany))');
});

test('Linux with only espeak: told the language, no voice name', async () => {
  const c = ctx({ systemVoices: [], canEspeak: true });
  const plan = await planVoice({ tag: 'de-DE', voice: {}, ctx: c });
  assert.deepEqual([plan.use, plan.voice], ['auto', { ttsProvider: 'macos-say' }]);
  assert.equal(espeakVoice('de-DE'), 'de');
  assert.equal(espeakVoice('pt-BR'), 'pt-br');
  assert.equal(espeakVoice('cmn-Hans-CN'), 'cmn');
  assert.equal(espeakVoice(''), '');
  assert.equal(espeakVoice('xx-XX'), '', 'unknown: espeak errors on a voice it lacks');
});

test('no language set: the stored voice, whatever it is', async () => {
  const plan = await planVoice({ tag: '', voice: STEPHEN, ctx: ctx() });
  assert.deepEqual([plan.use, plan.voice], ['own', STEPHEN]);
});

test('the picker and list_voices get English voices plus the language in use', () => {
  assert.deepEqual([...new Set(pollyEntries(POLLY).map((v) => v.id))], ['Stephen']);
  assert.deepEqual([...new Set(pollyEntries(POLLY, { languages: ['de-DE'] }).map((v) => v.id))], ['Stephen', 'Daniel', 'Vicki']);
});

// --- acks ---------------------------------------------------------------------

const storeOf = (data) => ({ get: (k) => data[k] });
const LONG = `${Array(60).fill('wort').join(' ')}.`;
const decide = (data) => ack.decide({ text: LONG, wordCount: 60, store: storeOf(data) });

test('acks outside English are sounds, never "Let me think about that"', async () => {
  for (const tag of ['de-DE', 'fr-FR', 'ja-JP', 'cmn-Hans-CN']) {
    const r = await decide({ captionLanguage: tag });
    assert.ok(soundsFor(tag).includes(r.phrase), `${tag}: ${r.phrase}`);
    assert.equal(r.pool, 'short', 'a murmur, so quiet under a speaker');
  }
  for (const tag of ['', 'en-US', 'en-GB']) {
    assert.ok(PREFERENCES.ackLongPhrases.default.includes((await decide({ captionLanguage: tag })).phrase), tag);
  }
});

test('ack phrases the user wrote are used in any language', async () => {
  assert.equal((await decide({ captionLanguage: 'de-DE', ackLongPhrases: ['Moment.'] })).phrase, 'Moment.');
  const p = ack.getPrefs(storeOf({ captionLanguage: 'de-DE', ackShortPhrases: ['Genau.'] }));
  assert.deepEqual(p.ackShortPhrases, ['Genau.']);
});

test('the English-prompted ack model sits out other languages', async () => {
  const r = await decide({ captionLanguage: 'de-DE', ackProvider: 'openai-compat', ackEndpoint: 'http://127.0.0.1:1' });
  assert.equal(r.source, 'builtin');
});

test('no sound is one a voice would spell out', () => {
  // "Hmm." is read as letter names by most non-English voices; "Mhm." by all
  // but the German one.
  for (const tag of Object.keys(POLLY_BY_TAG)) {
    for (const s of soundsFor(tag) || []) {
      if (/^[A-Za-z]/.test(s) && s !== 'Mhm.') assert.match(s, /[aeiou]/i, `${tag} ${s}`);
    }
  }
});

// --- wiring -------------------------------------------------------------------

test('the automatic voice is never written to the voice preferences', () => {
  const fn = main.slice(main.indexOf('async function matchVoiceToLanguage'), main.indexOf('// speak(voice: "Polly …")'));
  const write = fn.indexOf('store.set(k, plan.voice[k])');
  assert.ok(write > 0 && fn.indexOf("if (plan.use === 'choice')") < write, 'only a remembered choice is stored');
  assert.equal(fn.split('store.set(k,').length, 2, 'and there is one such write');
});

test('every way of picking a voice is remembered, and every language change matches the voice', () => {
  assert.match(main, /if \(VOICE_KEYS\.includes\(key\)\) noteVoiceChosen\(\)/, 'set_voice / set_preference');
  const ipc = main.slice(main.indexOf("ipcMain.on('update-tts-config'"));
  assert.match(ipc.slice(0, ipc.indexOf('\n  });')), /noteVoiceChosen\(\)/, 'the panel picker');
  const set = main.slice(main.indexOf('onSetCaptionLanguage: async'));
  assert.match(set.slice(0, set.indexOf('\n  },\n')), /result\.voice = await matchVoiceToLanguage\(/);
  assert.match(main, /if \(store\.get\('captionLanguage'\)\) matchVoiceToLanguage\(\)/, 'startup');
});

test('agents are told to switch without asking, and what garbled captions mean', () => {
  const tool = mcp.slice(mcp.indexOf('"set_caption_language"'));
  assert.match(tool.slice(0, 2500), /WITHOUT ASKING[\s\S]*garbled English/);
  const skill = readFileSync(join(root, 'mcp-server/join-call-skill.md'), 'utf8');
  assert.match(skill, /without asking[\s\S]*garbled English/i);
  assert.match(skill, /allowed-tools:.*set_caption_language/);
});
