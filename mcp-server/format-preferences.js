// format-preferences.js: the text list_preferences and set_preference return.
//
// Everything here lands in the agent's context, so the plain list stays short: a
// setting can hold a whole picture (a background is about 800 KB of SVG), and
// some descriptions run to a page. Asking for settings by name gives the full
// description, and never the picture.
const MAX_VALUE = 400;
const MAX_DESCRIPTION = 200;

export function shortValue(value) {
  const text = JSON.stringify(value) ?? 'undefined';
  if (text.length <= MAX_VALUE) return text;
  return `${text.slice(0, 80)}… (${text.length.toLocaleString('en-US')} characters, cut short here)`;
}

function shortDescription(text) {
  if (text.length <= MAX_DESCRIPTION) return text;
  return `${text.slice(0, MAX_DESCRIPTION).replace(/\s+\S*$/, '')}…`;
}

export function formatPreferences(preferences, keys = []) {
  const wanted = keys.length ? preferences.filter((p) => keys.includes(p.key)) : preferences;
  const lines = wanted.map((p) => {
    const constraints = [];
    if (p.min != null) constraints.push(`min ${p.min}`);
    if (p.max != null) constraints.push(`max ${p.max}`);
    if (p.minItems != null) constraints.push(`minItems ${p.minItems}`);
    if (p.requiresRestart) constraints.push('requires restart');
    const type = p.type + (constraints.length ? ` [${constraints.join(', ')}]` : '');
    const def = p.isDefault ? '(default)' : `(default: ${shortValue(p.default)})`;
    const description = keys.length ? p.description : shortDescription(p.description || '');
    return `- ${p.key} (${type}): ${shortValue(p.value)} ${def}\n  ${description}`;
  });
  const unknown = keys.filter((k) => !preferences.some((p) => p.key === k));
  if (unknown.length) lines.push(`No such setting: ${unknown.join(', ')}`);
  const hint = keys.length ? '' : ' (long descriptions are cut: pass keys to read them in full)';
  return `Preferences${hint}:\n\n${lines.join('\n\n')}`;
}
