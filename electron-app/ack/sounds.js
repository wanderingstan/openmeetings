// ack/sounds.js: what the bot murmurs when the call is not in English.
//
// The canned ack phrases are English ("Got it.", "Let me think about that."),
// and translating them well for every language is not something to guess at. So
// other languages get a listening sound instead.
//
// Every sound has a vowel, or is written in the language's own script. Voices
// spell out what they cannot pronounce: measured on macOS, a French, Russian or
// Greek voice reads "Hmm." and "Mhm." as three letter names ("ash em em").

const { languageBase } = require('../language-voice.js');

const SOUNDS = {
  de: ['Mhm.', 'Aha.'],
  es: ['Ajá.', 'Ah.'],
  pt: ['Aham.', 'Ah.'],
  ru: ['Угу.', 'Ага.'],
  uk: ['Угу.', 'Ага.'],
  bg: ['Аха.'],
  el: ['Α.', 'Αχά.'],
  ar: ['آه.'],
  he: ['אהה.'],
  hi: ['हम्म।'],
  ja: ['うん。', 'ええ。'],
  ko: ['음.', '네.'],
  zh: ['嗯。'],
  yue: ['嗯。'],
  th: ['อืม'],
};
// Read as a plain vowel sound by any voice for a Latin-script language.
const LATIN = ['Ah.', 'Aha.'];

// null for English (and for no language set): the canned phrases are right.
function soundsFor(tag) {
  if (!tag) return null;
  const base = languageBase(tag);
  return base === 'en' ? null : SOUNDS[base] || LATIN;
}

module.exports = { soundsFor };
