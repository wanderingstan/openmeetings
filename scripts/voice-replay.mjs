#!/usr/bin/env node
// voice-replay.mjs: replay recordings through the app's real hearing path
// (AudioTranscription + SpeechGate + voiceNamer + SpeakerTracker) in virtual
// time, and score who-said-what against known turns (#839). For tuning the
// voice-label settings on real rooms. Transcription is stubbed, so a minute of
// audio takes a few seconds.
//
//   node scripts/voice-replay.mjs --dir <dir> --cases cases.json --configs configs.json [--verbose]
//
// <dir> holds the models (see diarize-bench.mjs) with sherpa-onnx-node
// installed. Its native TitaNet voiceprints match the app engine's (cosine
// 1.0000, diarize-bench --check) and are faster to sweep with.
//   cases.json:   [{ "name", "wav", "truth": [{start, end, speaker}] }]  (16 kHz mono wav)
//   configs.json: [{ "name", "tracker": {...}, "handoff": {threshold, minMs} }]
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { AudioTranscription, STT_AUDIO_CHANNEL } = require('../packages/calls/hearing/caption-source.js');
const { SpeakerTracker, voiceNamer, UNKNOWN_SPEAKER } = require('../packages/calls/hearing/speaker-tracker.js');

const argv = process.argv.slice(2);
const arg = (k) => { const i = argv.indexOf(`--${k}`); return i < 0 ? null : argv[i + 1]; };
const dir = path.resolve(arg('dir') || '.');
const verbose = argv.includes('--verbose');
const so = createRequire(path.join(dir, 'noop.js'))('sherpa-onnx-node');
const extractor = new so.SpeakerEmbeddingExtractor({ model: path.join(dir, arg('model') || 'nemo_en_titanet_small.onnx'), numThreads: 2 });
const embed = (audio) => {
  const s = extractor.createStream();
  s.acceptWaveform({ sampleRate: 16000, samples: Float32Array.from(audio) });
  s.inputFinished();
  return Float32Array.from(extractor.compute(s));
};

async function replay(samples, cfg) {
  const ipcMain = new EventEmitter();
  let busy = 0;
  let splits = 0;
  const spans = new Map(); // turn startAt -> end (ms)
  const engine = { embed: async (a) => { busy++; try { return { embedding: embed(a) }; } finally { busy--; } } };
  const tracker = new SpeakerTracker(cfg.tracker);
  const voices = voiceNamer(engine, tracker, { handoff: cfg.handoff });
  const src = new AudioTranscription({
    ipcMain, startTap() {}, stopTap() {}, attribute: () => 'stream', voices,
    engine: { ready: async () => {}, transcribe: async () => ({ text: 'x', ms: 0 }) },
    log: (m) => { if (m.includes('handoff on')) splits++; },
  });
  const seg = src._segment.bind(src);
  src._segment = (stream, st, s, final) => { spans.set(s.startAt, s.startAt + s.audio.length / 16); return seg(stream, st, s, final); };
  src.start();
  const N = 4096;
  const feed = async (c, at) => {
    ipcMain.emit(STT_AUDIO_CHANNEL, {}, { stream: 's', at, pcm: Int16Array.from(c, (v) => Math.max(-1, Math.min(1, v)) * 32767) });
    do { for (let k = 0; k < 4; k++) await new Promise(setImmediate); } while (busy);
  };
  let i = 0;
  for (; i < samples.length; i += N) await feed(samples.subarray(i, i + N), i / 16);
  await feed(new Float32Array(32000), i / 16);
  src.stop();
  const turns = src._turns.map((t) => ({ start: t.startAt / 1000, end: spans.get(t.startAt) / 1000, label: t.speaker }));
  return { turns, splits, voices: tracker.voices.length };
}

// Share of (non-overlapped) speech time under the right label, with each label
// matched to at most one person. "Someone" is counted apart: blank, not wrong.
function score(turns, truth) {
  const tally = new Map();
  let total = 0; let blank = 0; let missed = 0;
  const end = Math.max(...truth.map((t) => t.end));
  for (let t = 0; t < end; t += 0.05) {
    const who = truth.filter((x) => t >= x.start && t < x.end);
    if (who.length !== 1) continue;
    total++;
    const h = turns.find((x) => t >= x.start && t < x.end);
    if (!h) { missed++; continue; }
    if (h.label === UNKNOWN_SPEAKER) { blank++; continue; }
    const k = `${h.label}|${who[0].speaker}`;
    tally.set(k, (tally.get(k) || 0) + 1);
  }
  let right = 0;
  const used = new Set();
  for (const [k, n] of [...tally].sort((a, b) => b[1] - a[1])) {
    const [l, p] = k.split('|');
    if (used.has(`l${l}`) || used.has(`p${p}`)) continue;
    used.add(`l${l}`); used.add(`p${p}`); right += n;
  }
  const pc = (n) => Math.round((100 * n) / total);
  return { right: pc(right), blank: pc(blank), missed: pc(missed), wrong: 100 - pc(right) - pc(blank) - pc(missed) };
}

const cases = JSON.parse(fs.readFileSync(path.resolve(arg('cases')), 'utf8'));
const configs = JSON.parse(fs.readFileSync(path.resolve(arg('configs')), 'utf8'));
for (const c of cases) c.samples = Float32Array.from(so.readWave(path.resolve(path.dirname(path.resolve(arg('cases'))), c.wav), false).samples);
console.log('right/wrong/blank % of speech time · voices found (people) · splits');
for (const cfg of configs) {
  const cells = [];
  let sum = 0;
  for (const c of cases) {
    const r = await replay(c.samples, cfg);
    const s = score(r.turns, c.truth);
    sum += s.right;
    cells.push(`${c.name} ${s.right}/${s.wrong}/${s.blank} v${r.voices}(${new Set(c.truth.map((t) => t.speaker)).size}) s${r.splits}`);
    if (verbose) for (const t of r.turns) console.log(`   ${c.name} ${t.start.toFixed(1)}-${t.end.toFixed(1)} ${t.label}`);
  }
  console.log(`${cfg.name.padEnd(26)} avg ${Math.round(sum / cases.length)} | ${cells.join(' | ')}`);
}
