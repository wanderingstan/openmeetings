// format-preferences.test.mjs: listing the settings stays small enough for an
// agent's context, whatever a setting holds (#1065).
//
// Run: node --test tests/format-preferences.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatPreferences, shortValue } from '../mcp-server/format-preferences.js';

const picture = `<svg>${'A'.repeat(800_000)}</svg>`;
const long = `Which signal the tracker takes. ${'More detail. '.repeat(200)}`;
const prefs = [
  { key: 'botName', type: 'string', value: 'Connor', default: 'Unnamed bot', isDefault: false, requiresRestart: true, description: 'The name in calls.' },
  { key: 'avatarBackgroundSvg', type: 'string', value: picture, default: '', isDefault: false, description: 'Any SVG.' },
  { key: 'speed', type: 'number', value: 1, default: 1, isDefault: true, min: 0.7, max: 1.2, description: long },
];

test('a picture in a setting is named and sized, not printed', () => {
  const out = formatPreferences(prefs);
  assert.ok(out.length < 1500, `${out.length} characters`);
  assert.match(out, /avatarBackgroundSvg \(string\): "<svg>A+… \(800,013 characters, cut short here\)/);
  assert.ok(formatPreferences(prefs, ['avatarBackgroundSvg']).length < 500, 'nor when asked for by name');
  assert.ok(shortValue(picture).length < 200, 'nor when set_preference repeats it back');
});

test('short settings read as before', () => {
  const out = formatPreferences(prefs);
  assert.match(out, /- botName \(string \[requires restart\]\): "Connor" \(default: "Unnamed bot"\)\n {2}The name in calls\./);
  assert.match(out, /- speed \(number \[min 0\.7, max 1\.2\]\): 1 \(default\)\n {2}Which signal/);
});

test('asking by name gives the full description, and says when there is no such setting', () => {
  const out = formatPreferences(prefs, ['speed', 'sped']);
  assert.ok(out.includes(long));
  assert.ok(!out.includes('botName'));
  assert.match(out, /No such setting: sped/);
});
