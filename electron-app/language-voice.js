// language-voice.js: which voice the bot speaks in, given the language it is
// listening in.
//
// An English voice reading German is hard to listen to, so when the caption
// language changes the voice changes with it. The user's own choice always
// comes first, and is never overwritten:
//
//   1. a voice the user picked while the bot was in this language
//   2. the user's usual voice, if it can speak this language (ElevenLabs
//      voices are multilingual; a German system voice speaks German)
//   3. a voice picked here, used only while the language lasts. It is never
//      written to the voice preferences, so the user's choice is still there
//      to come back to.
//
// Pure: main.js supplies the preferences and the voice lists, and applies the
// result. See tests/language-voice.test.mjs.

const { goodSystemVoices, tierOf, pollyEntries } = require('./voice-catalog.js');

// The preferences that together say "this voice". Stored and restored as one.
const VOICE_KEYS = ['ttsProvider', 'ttsVoiceId', 'macosVoice', 'voiceboxProfileId', 'voiceboxEngine', 'pollyVoice', 'pollyEngine'];

// The best Polly voice for each language Meet can caption, checked against
// Meet's list and Polly's roster on 2026-12-26. Carmen and Maxim are
// standard-engine only, which the hosted voices do not offer.
const POLLY_BY_TAG = {
  'en-US': ['Stephen', 'generative'],
  'fr-FR': ['Remi', 'generative'],
  'fr-CA': ['Liam', 'generative'],
  'de-DE': ['Daniel', 'generative'],
  'es-ES': ['Sergio', 'generative'],
  'es-MX': ['Andres', 'generative'],
  'it-IT': ['Lorenzo', 'generative'],
  'pt-BR': ['Leo', 'generative'],
  'pt-PT': ['Ines', 'neural'],
  'nl-NL': ['Laura', 'generative'],
  'pl-PL': ['Ola', 'generative'],
  'cs-CZ': ['Jitka', 'neural'],
  'sk-SK': ['Lubomir', 'generative'],
  'hu-HU': ['Gergely', 'generative'],
  'ro-RO': ['Carmen', 'standard'],
  'ru-RU': ['Maxim', 'standard'],
  'sv-SE': ['Elin', 'neural'],
  'nb-NO': ['Ida', 'neural'],
  'fi-FI': ['Suvi', 'generative'],
  'ca-ES': ['Arlet', 'generative'],
  'tr-TR': ['Burcu', 'generative'],
  'ar-AE': ['Zayd', 'neural'],
  'hi-IN': ['Arjun', 'generative'],
  'ja-JP': ['Takumi', 'neural'],
  'ko-KR': ['Hyunduk', 'generative'],
  'cmn-Hans-CN': ['Zhiyu', 'neural'],
  'yue-Hant-HK': ['Hiujin', 'neural'],
};

// What ElevenLabs' eleven_flash_v2_5 (tts.js's model) speaks, as base codes.
const ELEVENLABS_LANGUAGES = new Set(['en', 'ja', 'zh', 'de', 'hi', 'fr', 'ko', 'pt', 'it', 'es', 'id', 'nl', 'tr', 'tl',
  'pl', 'sv', 'bg', 'ro', 'ar', 'cs', 'el', 'fi', 'hr', 'ms', 'sk', 'da', 'ta', 'uk', 'ru', 'hu', 'no', 'vi']);

// macOS ships these eight in a dozen languages. They are far more robotic than
// the voices made for one language (Anna, Thomas, Mónica), so they come last.
const ROBOTIC = /^(Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley)\b/;

// Meet, Polly and macOS spell the same language differently (cmn / zh, nb / no,
// arb / ar). One spelling to compare by.
const BASE_ALIASES = { cmn: 'zh', nb: 'no', nn: 'no', arb: 'ar', iw: 'he', in: 'id', fil: 'tl' };
function languageBase(tag) {
  const parts = String(tag || '').trim().toLowerCase().split(/[-_]/);
  // Cantonese: Meet and Polly say yue, macOS says zh_HK.
  if (parts[0] === 'zh' && parts.includes('hk')) return 'yue';
  return BASE_ALIASES[parts[0]] || parts[0];
}
function regionOf(tag) {
  return String(tag || '').split(/[-_]/).slice(1).find((p) => /^[A-Za-z]{2}$/.test(p))?.toUpperCase() || '';
}
const sameRegion = (a, b) => !!regionOf(a) && regionOf(a) === regionOf(b);

function languageName(tag) {
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(languageBase(tag)) || tag; } catch { return tag; }
}

const snapshotVoice = (get) => Object.fromEntries(VOICE_KEYS.map((k) => [k, get(k)]).filter(([, v]) => v));

// The engine a set of voice preferences really speaks through (mirrors
// tts.js _resolveProvider).
function providerOf(voice, { hasElevenLabsKey, hasHostedPolly, elevenLabsVoiceOverride } = {}) {
  const elevenVoice = elevenLabsVoiceOverride || voice.ttsVoiceId;
  const p = voice.ttsProvider === 'elevenlabs' && !elevenVoice ? 'auto' : voice.ttsProvider;
  if (p === 'system') return 'macos-say';
  if (p && p !== 'auto') return p;
  return hasElevenLabsKey && elevenVoice ? 'elevenlabs' : hasHostedPolly ? 'polly' : 'macos-say';
}

const findSystemVoice = (voices, name) => (voices || []).find((v) => v.name === name)
  || (voices || []).find((v) => v.name.startsWith(`${name} (`));

// The one language a voice speaks (a base code), or null when it speaks
// several, or we cannot tell and should leave it be.
function voiceLanguage(voice, ctx) {
  switch (providerOf(voice, ctx)) {
    case 'elevenlabs': return null;
    case 'voicebox': {
      const profile = (ctx.voiceboxProfiles || []).find((p) => p.id === voice.voiceboxProfileId);
      if (profile?.language) return languageBase(profile.language);
      // kokoro voices are made for one language; its other engines clone a
      // voice into many.
      return (voice.voiceboxEngine || 'kokoro') === 'kokoro' ? 'en' : null;
    }
    case 'polly': {
      const id = voice.pollyVoice || 'Stephen';
      const known = (ctx.pollyRaw || []).find((v) => v.Id === id);
      if (known) return languageBase(known.LanguageCode);
      const tag = Object.keys(POLLY_BY_TAG).find((t) => POLLY_BY_TAG[t][0] === id);
      return tag ? languageBase(tag) : 'en';
    }
    default: {
      const known = findSystemVoice(ctx.systemVoices, voice.macosVoice || 'Daniel');
      return known ? languageBase(known.locale) : 'en';
    }
  }
}

function speaks(voice, tag, ctx) {
  const base = languageBase(tag);
  if (providerOf(voice, ctx) === 'elevenlabs') return !!ctx.hasElevenLabsKey && ELEVENLABS_LANGUAGES.has(base);
  if (providerOf(voice, ctx) === 'polly') {
    const id = voice.pollyVoice || 'Stephen';
    if (Object.keys(POLLY_BY_TAG).some((t) => POLLY_BY_TAG[t][0] === id && languageBase(t) === base)) return true;
    const known = (ctx.pollyRaw || []).find((v) => v.Id === id);
    if ((known?.AdditionalLanguageCodes || []).some((c) => languageBase(c) === base)) return true;
  }
  const own = voiceLanguage(voice, ctx);
  return own === null || own === base;
}

// The best installed OS voice for a language, or null. A plain one is robotic,
// and still better than an English voice reading the wrong language.
function pickSystemVoice(voices, tag) {
  const base = languageBase(tag);
  let pool = (voices || []).filter((v) => languageBase(v.locale) === base);
  // English has the novelty voices (Bells, Zarvox); stay with the good ones.
  if (base === 'en' && goodSystemVoices(pool).length) pool = goodSystemVoices(pool);
  const rank = (v) => (ROBOTIC.test(v.name) ? 100 : 0) + (sameRegion(v.locale, tag) ? 0 : 10) + tierOf(v);
  return [...pool].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))[0] || null;
}

// The best Polly voice for a language among those this machine can reach, as
// { id, engine, locale }, or null. `raw` is DescribeVoices output.
function pickPollyVoice(raw, tag, { hosted = false } = {}) {
  const engines = hosted ? ['generative', 'neural'] : ['generative', 'neural', 'standard'];
  const pool = pollyEntries(raw, { languages: [tag], engines })
    .filter((v) => languageBase(v.locale) === languageBase(tag));
  // Looked up by name, not language: Polly files a bilingual voice under one
  // language only (Arjun, who speaks Hindi, is an en-IN voice).
  const listed = (t) => {
    const [id, engine] = POLLY_BY_TAG[t] || [];
    const v = (raw || []).find((r) => r.Id === id && (r.SupportedEngines || []).includes(engine));
    return v && engines.includes(engine) ? { id, engine, locale: t } : null;
  };
  const byEngine = [...pool].sort((a, b) => engines.indexOf(a.engine) - engines.indexOf(b.engine));
  const sameBase = Object.keys(POLLY_BY_TAG).filter((t) => languageBase(t) === languageBase(tag));
  return listed(tag)
    || byEngine.find((v) => sameRegion(v.locale, tag))
    || sameBase.map(listed).find(Boolean)
    || byEngine[0]
    || null;
}

// Remember a voice under the language it belongs to: its own if it has just
// one, else the language the bot was in.
function remember(choices, voice, tag, ctx) {
  const base = voiceLanguage(voice, ctx) || languageBase(tag || 'en');
  return choices[base] ? choices : { ...choices, [base]: voice };
}

// The user picked a voice while the bot was in `tag`. That is their voice for
// that language from now on, whatever language the voice was made for. With no
// language set it is their voice, full stop, and older per-language picks go.
function recordChoice(choices, voice, tag) {
  return tag ? { ...choices, [languageBase(tag)]: voice } : {};
}

// Decide the voice for `tag`.
//   voice    the voice preferences as stored (snapshotVoice)
//   choices  { base: voice } remembered so far
//   ctx      { hasElevenLabsKey, elevenLabsVoiceOverride, hasHostedPolly, systemVoices,
//              voiceboxProfiles, canEspeak, loadPolly: async () => ({ raw, hosted }) }
// Returns { use, voice, label, choices, fallbackSystemVoice }:
//   use  'own'     the stored voice, unchanged
//        'choice'  an earlier pick for this language; store it again
//        'auto'    picked here; use it, do not store it
//        'none'    nothing speaks this language; the stored voice carries on
//   fallbackSystemVoice  the OS voice for when the provider fails, so even
//        that is in the right language; '' when the voice needs none
async function planVoice({ tag, previousTag, voice, choices = {}, ctx }) {
  if (!tag) return { use: 'own', voice, label: '', choices, fallbackSystemVoice: '' };
  const base = languageBase(tag);
  const system = pickSystemVoice(ctx.systemVoices, tag);
  const provider = providerOf(voice, ctx);
  const local = provider === 'macos-say' || provider === 'voicebox';

  // Polly is only asked when it is needed: on a machine with no AWS sign-in the
  // question costs a second or so and logs a failure.
  let polly = { raw: ctx.pollyRaw || [], hosted: false };
  let asked = false;
  const askPolly = async () => {
    if (!asked) { asked = true; try { polly = await ctx.loadPolly(); } catch { /* no Polly here */ } }
    return { ...ctx, pollyRaw: polly.raw };
  };
  const known = provider === 'polly' ? await askPolly() : ctx;

  const kept = remember(choices, voice, previousTag, known);
  const done = (use, v, label) => {
    const os = { ttsProvider: 'macos-say', macosVoice: v.macosVoice };
    const needed = system && providerOf(v, ctx) !== 'macos-say' && !speaks(os, tag, ctx);
    return { use, voice: v, label, choices: kept, fallbackSystemVoice: needed ? system.name : '' };
  };

  if (choices[base]) return done('choice', choices[base], labelFor(choices[base], known));
  if (speaks(voice, tag, known)) return done('own', voice, labelFor(voice, known));

  // Someone on a voice that runs on this computer stays on this computer when
  // it has one for the language; everyone else gets Polly first, which sounds
  // better.
  const viaSystem = () => system && { ttsProvider: 'macos-say', macosVoice: system.name };
  const viaPolly = async () => {
    await askPolly();
    const p = pickPollyVoice(polly.raw, tag, polly);
    return p && { ttsProvider: 'polly', pollyVoice: p.id, pollyEngine: p.engine };
  };
  const auto = local ? (viaSystem() || await viaPolly()) : (await viaPolly() || viaSystem());
  if (auto) return done('auto', auto, labelFor(auto, ctx));
  // Linux: espeak-ng is told the language directly (tts.js), no voice name.
  if (ctx.canEspeak && espeakVoice(tag)) {
    return done('auto', { ttsProvider: 'macos-say' }, 'the built-in voice');
  }
  return done('none', voice, '');
}

function labelFor(voice, ctx) {
  switch (providerOf(voice, ctx)) {
    case 'elevenlabs': return 'your ElevenLabs voice';
    case 'voicebox': return 'your Voicebox voice';
    case 'polly': return `${voice.pollyVoice || 'Stephen'} (Amazon Polly, ${voice.pollyEngine || 'generative'})`;
    default: return `${(voice.macosVoice || 'Daniel').replace(/ \((?!Premium|Enhanced).*$/, '')} (built-in)`;
  }
}

// espeak-ng's own name for a language, or '' if it has none worth naming.
const ESPEAK = { zh: 'cmn', no: 'nb', tl: '', 'pt-BR': 'pt-br', 'es-MX': 'es-419', 'fr-FR': 'fr-fr', 'fr-CA': 'fr-fr', fr: 'fr-fr', 'en-GB': 'en-gb', en: 'en-us' };
const ESPEAK_SAME = new Set(['de', 'es', 'it', 'pt', 'nl', 'pl', 'cs', 'sk', 'hu', 'ro', 'ru', 'sv', 'da', 'fi', 'ca', 'tr', 'ar', 'hi',
  'ja', 'ko', 'yue', 'uk', 'el', 'he', 'vi', 'id', 'bg', 'hr', 'ta', 'te', 'bn', 'ms', 'sl', 'lt', 'lv', 'et', 'th']);
function espeakVoice(tag) {
  if (!tag) return '';
  const base = languageBase(tag);
  return ESPEAK[tag] ?? ESPEAK[base] ?? (ESPEAK_SAME.has(base) ? base : '');
}

module.exports = {
  VOICE_KEYS, POLLY_BY_TAG, languageBase, languageName, snapshotVoice, speaks, voiceLanguage,
  pickSystemVoice, pickPollyVoice, recordChoice, planVoice, espeakVoice,
};
