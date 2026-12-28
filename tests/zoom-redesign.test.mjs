// Zoom's web client redesign of 2026-12-21 (#1052): bots joined but were deaf
// and had no chat. The markup here is trimmed from the live page (2026-12-28);
// the "older" cases are the layout before it, which Zoom may still serve.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ZOOM } = require('../packages/calls/providers/zoom-selectors.js');
const { ZoomProvider } = require('../packages/calls/providers/zoom-provider.js');
const { ZoomCaptionTracker } = require('../packages/calls/hearing/zoom-captions.js');

// --- A small DOM: enough elements and CSS for the selectors above. -----------
class El {
  constructor(tag, attrs = {}, ...kids) {
    this.tag = tag; this.attrs = attrs; this.parent = null; this.clicks = 0; this.onclick = null;
    this.kids = kids.flat().filter((k) => k != null);
    for (const k of this.kids) if (k instanceof El) k.parent = this;
  }
  get className() { return this.attrs.class || ''; }
  get classList() { return { contains: (c) => this.className.split(/\s+/).includes(c) }; }
  get id() { return this.attrs.id || ''; }
  get tagName() { return this.tag.toUpperCase(); }
  get src() { return this.attrs.src; }
  get disabled() { return 'disabled' in this.attrs; }
  get children() { return this.kids.filter((k) => k instanceof El); }
  get textContent() { return this.kids.map((k) => (k instanceof El ? k.textContent : k)).join(''); }
  get ownerDocument() { return { defaultView: { getComputedStyle: () => ({ visibility: 'visible' }) } }; }
  getAttribute(a) { return a in this.attrs ? this.attrs[a] : null; }
  getBoundingClientRect() {
    for (let e = this; e; e = e.parent) if (e.attrs.hidden) return { width: 0, height: 0 };
    return { width: 10, height: 10 };
  }
  contains(o) { for (let e = o; e; e = e.parent) if (e === this) return true; return false; }
  add(k) { k.parent = this; this.kids.push(k); return k; }
  remove() { this.parent.kids = this.parent.kids.filter((k) => k !== this); this.parent = null; }
  click() { this.clicks++; if (this.onclick) this.onclick(); }
  matches(sel) { return splitList(sel).some((s) => matchChain(this, s.split(/\s+(?![^[]*\])/))); }
  querySelectorAll(sel) {
    const out = [];
    const walk = (e) => { for (const k of e.children) { if (k.matches(sel)) out.push(k); walk(k); } };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
const splitList = (sel) => sel.split(/,(?![^[]*\])/).map((s) => s.trim());
function matchChain(el, parts) {
  if (!matchOne(el, parts[parts.length - 1])) return false;
  if (parts.length === 1) return true;
  for (let e = el.parent; e; e = e.parent) if (matchChain(e, parts.slice(0, -1))) return true;
  return false;
}
function matchOne(el, s) {
  const re = /^([a-z][\w-]*)|\.([\w-]+)|#([\w-]+)|\[([\w-]+)(?:([*^]?=)"([^"]*)"(\s+i)?)?\]/gi;
  let used = 0;
  for (const m of s.matchAll(re)) {
    used += m[0].length;
    if (m[1] && el.tag !== m[1]) return false;
    if (m[2] && !el.classList.contains(m[2])) return false;
    if (m[3] && el.id !== m[3]) return false;
    if (m[4]) {
      let v = el.getAttribute(m[4]);
      if (v == null) return false;
      let want = m[6];
      if (m[7]) { v = v.toLowerCase(); want = want.toLowerCase(); }
      if (m[5] === '=' && v !== want) return false;
      if (m[5] === '^=' && !v.startsWith(want)) return false;
      if (m[5] === '*=' && !v.includes(want)) return false;
    }
  }
  assert.equal(used, s.length, 'the test DOM cannot parse the selector ' + s);
  return true;
}
const h = (tag, attrs, ...kids) => new El(tag, attrs, ...kids);
function zoom(...kids) {
  const p = new ZoomProvider();
  const root = h('body', {}, ...kids);
  p.doc = () => root;
  return { p, root };
}
async function quiet(fn) {
  const { log, warn } = console;
  const lines = [];
  console.log = console.warn = (...a) => lines.push(a.join(' '));
  try { return { value: await fn(), lines }; } finally { console.log = log; console.warn = warn; }
}

// --- Fixtures ----------------------------------------------------------------
const languageDialog = (onSave, onCancel) => {
  const save = h('button', {}, 'Save'); save.onclick = onSave;
  const cancel = h('button', {}, 'Cancel'); cancel.onclick = onCancel;
  // Newer client: a role=dialog wrapper around the .zm-modal.
  const el = h('div', { role: 'dialog' }, h('div', { class: 'zm-modal big-dialog lt-select-language' }, 'Set the caption language', cancel, save));
  return { el, save, cancel };
};
const captionRow = (name, text, hidden) => h('div', { id: 'live-transcription-subtitle', class: 'live-transcription-subtitle--speaker-row', ...(hidden ? { hidden: true } : {}) },
  h('div', { class: 'zmu-data-selector-item__icon' }, name[0]),
  h('div', { class: 'live-transcription-subtitle__speaker-content' },
    h('span', { class: 'live-transcription-subtitle__speaker-name' }, name),
    h('span', { class: 'live-transcription-subtitle__item' }, ' ' + text)));
const overlay = (...rows) => h('div', { class: 'live-transcription-subtitle__box' }, h('div', { class: 'live-transcription-subtitle__content' }, ...rows));

// --- Captions ----------------------------------------------------------------
test('the heartbeat never cancels the caption language dialog; it saves it', async () => {
  const dlg = languageDialog();
  const { p } = zoom(dlg.el);
  await quiet(() => p.dismissModals());
  assert.equal(dlg.cancel.clicks, 0);
  assert.equal(dlg.save.clicks, 1);
});

test('other dialogs are still dismissed', async () => {
  const cancel = h('button', {}, 'Cancel');
  const { p } = zoom(h('div', { class: 'zm-modal' }, cancel));
  await quiet(() => p.dismissModals());
  assert.equal(cancel.clicks, 1);
});

function moreMenuPage({ older }) {
  const more = h('button', { class: 'more-button__dropdown-toggle' }, 'More');
  const page = zoom(h('div', { id: 'wc-footer' }, more));
  const show = h('button', { class: 'more-button__item-box', 'aria-label': 'Show Captions' });
  const menu = h('div', { class: 'more-button__pop-menu', hidden: true }, show);
  if (older) page.root.add(menu); // mounted while closed, .show when open
  more.onclick = () => {
    if (older) { menu.attrs.hidden = !menu.attrs.hidden; menu.attrs.class = 'more-button__pop-menu' + (menu.attrs.hidden ? '' : ' show'); return; }
    if (menu.parent) menu.remove(); else { delete menu.attrs.hidden; page.root.add(menu); }
  };
  show.onclick = () => {
    if (!older) menu.remove(); // the newer menu closes itself
    const dlg = languageDialog(() => { dlg.el.remove(); page.root.add(overlay()); }, () => dlg.el.remove());
    page.root.add(dlg.el);
  };
  return { ...page, more, menu };
}
for (const older of [false, true]) {
  test(`enableCaptions: More → Show Captions → Save, ${older ? 'older' : 'newer'} client`, async () => {
    const { p, more, menu } = moreMenuPage({ older });
    const { value } = await quiet(() => p.enableCaptions());
    assert.equal(value, true);
    assert.equal(p.captionsOn(), true);
    assert.equal(p._moreMenu(), null, 'the menu is left closed');
    assert.equal(more.clicks, older ? 2 : 1);
    assert.ok(menu);
  });
}

test('enableCaptions uses the captions button once Zoom has pinned it to the footer', async () => {
  const pinned = h('button', { class: 'new-lt-button', 'aria-label': 'Show Captions' });
  pinned.onclick = () => { pinned.attrs['aria-label'] = 'Hide Captions'; };
  const more = h('button', { class: 'more-button__dropdown-toggle' });
  const { p } = zoom(h('div', { id: 'wc-footer' }, pinned, more));
  assert.equal((await quiet(() => p.enableCaptions())).value, true);
  assert.equal(more.clicks, 0);
  // On already: a second call must not switch them off.
  assert.equal((await quiet(() => p.enableCaptions())).value, true);
  assert.equal(pinned.clicks, 1);
});

test('a More menu that does not open says what the page has instead', async () => {
  const { p } = zoom(h('div', { id: 'wc-footer' }, h('button', { class: 'more-button__dropdown-toggle', 'aria-label': 'More meeting control ' })));
  const { value, lines } = await quiet(() => p.enableCaptions());
  assert.equal(value, false);
  assert.match(lines.join('\n'), /More menu did not open; found: .*More meeting control/);
});

test('readOverlay, newer client: a named row per speaker, oldest first, faded rows skipped', () => {
  // Zoom puts the latest speaker first.
  const { p } = zoom(overlay(captionRow('Ben', 'Hello Ada'), captionRow('Ada', 'Hello everyone'), captionRow('Cy', 'long gone', true)));
  assert.deepEqual(p.readOverlay(), [
    { key: 'name:Ada', speaker: 'Ada', text: 'Hello everyone' },
    { key: 'name:Ben', speaker: 'Ben', text: 'Hello Ada' },
  ]);
});

test('readOverlay keys a row on the Zoom user id when React has it', () => {
  const row = captionRow('Ben', 'Hello');
  row.querySelector(ZOOM.captions.subtitleItem).__reactFiber$x = { return: { return: { return: { memoizedProps: { messageItem: { user: { displayName: 'Ben', userId: 7 } } } } } } };
  assert.deepEqual(zoom(overlay(row)).p.readOverlay(), [{ key: 'user:7', speaker: 'Ben', text: 'Hello' }]);
});

test('readOverlay, older client: one container of avatar images and text', () => {
  const { p } = zoom(
    h('div', { class: 'participants-li', 'aria-label': 'Ben,video on' }, h('img', { class: 'participants-item__avatar', src: 'ben.png' })),
    overlay(h('div', { id: 'live-transcription-subtitle' }, h('img', { src: 'ben.png' }), h('span', { class: 'live-transcription-subtitle__item' }, 'Hello'))),
  );
  assert.deepEqual(p.readOverlay(), [{ key: 'ben.png', speaker: 'Ben', text: 'Hello' }]);
});

test('a row that fades and comes back is a new turn', () => {
  const tracker = new ZoomCaptionTracker();
  for (const row of [captionRow('Ben', 'Yes'), captionRow('Ben', 'Yes', true), captionRow('Ben', 'Yes')]) tracker.update(zoom(overlay(row)).p.readOverlay());
  assert.equal(tracker.snapshot().length, 2);
});

// --- Chat --------------------------------------------------------------------
test('both chat editors are found', () => {
  assert.ok(zoom(h('div', { class: 'tiptap ProseMirror', contenteditable: 'true' })).root.querySelector(ZOOM.chat.editor));
  assert.ok(zoom(h('div', { class: 'chat-rtf-box__editor-wrapper' }, h('div', { class: 'zmkit-TextEditor-contentEditable', contenteditable: 'true' }))).root.querySelector(ZOOM.chat.editor));
});

const tabs = (everyonePressed, onclick) => {
  const tab = h('button', { class: 'zoomkit-conversation-controls__item', 'aria-pressed': String(everyonePressed), 'data-label': 'Everyone' });
  tab.onclick = () => onclick && onclick(tab);
  return { tab, el: h('div', { class: 'zoomkit-conversation-controls' }, tab) };
};
test('a message never goes to an open DM: back to Everyone, or not sent', async () => {
  const ok = tabs(false, (t) => { t.attrs['aria-pressed'] = 'true'; });
  assert.equal((await quiet(() => zoom(ok.el).p._addressEveryone())).value, true);
  assert.equal(ok.tab.clicks, 1);
  const stuck = tabs(false);
  assert.equal((await quiet(() => zoom(stuck.el).p._addressEveryone())).value, false);
  const already = tabs(true);
  assert.equal((await quiet(() => zoom(already.el).p._addressEveryone())).value, true);
  assert.equal(already.tab.clicks, 0);
});
test('the older recipient button still blocks a DM', async () => {
  const to = (t) => zoom(h('button', { class: 'chat-receiver-list__receiver' }, t)).p;
  assert.equal((await quiet(() => to('Meeting Group Chat')._addressEveryone())).value, true);
  assert.equal((await quiet(() => to('Ben')._addressEveryone())).value, false);
});

test('a chat message of several lines keeps a space between them', () => {
  const { p } = zoom(h('div', { class: 'chat-item-container', 'data-id': '3-x' },
    h('span', { class: 'chat-item__sender', 'data-name': 'Ben' }, 'Ben'),
    h('div', { class: 'new-chat-message__text-box' }, h('div', { class: 'chat-rich-text__line' }, 'one'), h('div', { class: 'chat-rich-text__line' }, 'two'))));
  assert.equal(p.scrapeChatMessages()[0].text, 'one two');
});

test('several lines are pasted into the newer editor; one line, or the older editor, is typed', async () => {
  const saved = [globalThis.DataTransfer, globalThis.ClipboardEvent];
  globalThis.DataTransfer = class { setData(type, v) { this[type] = v; } };
  globalThis.ClipboardEvent = class { constructor(type, o) { Object.assign(this, { type }, o); } };
  try {
    const editor = (attrs) => {
      const e = h('div', { contenteditable: 'true', ...attrs });
      e.dispatchEvent = (ev) => { e.kids.push(ev.clipboardData['text/plain']); };
      return e;
    };
    const { p } = zoom();
    const lexical = editor({ 'data-lexical-editor': 'true' });
    assert.equal(await p._pasteLines(lexical, 'one\ntwo'), true);
    assert.equal(lexical.textContent, 'one\ntwo');
    assert.equal(await p._pasteLines(editor({ 'data-lexical-editor': 'true' }), 'one'), false);
    assert.equal(await p._pasteLines(editor({ class: 'tiptap ProseMirror' }), 'one\ntwo'), false);
  } finally { [globalThis.DataTransfer, globalThis.ClipboardEvent] = saved; }
});

// --- Roster and leave ----------------------------------------------------------
test('openParticipants: an open pane counts under either list id, and is not toggled shut', async () => {
  for (const id of ['participants-ul', 'participants-unified-list']) {
    const b = h('button', { 'aria-label': 'open the participants list pane,[2] particpants' });
    assert.equal(await zoom(b, h('div', { id })).p.openParticipants(), true);
    assert.equal(b.clicks, 0);
  }
});
test('participantCount: from the label when closed, from the text when open', () => {
  const count = (label, text) => zoom(h('div', { id: 'wc-footer' }, h('button', { 'aria-label': label }, text))).p.participantCount();
  assert.equal(count('open the participants list pane,[2] particpants', ''), 2);
  assert.equal(count('close the participants list pane', '3Participants'), 3);
});
for (const cls of ['leave-meeting-options__btn', 'leave-meeting-options__action']) {
  test('leave picks "Leave Meeting" and never "End Meeting for All" (.' + cls + ')', async () => {
    const end = h('button', { class: cls }, 'End Meeting for All');
    const go = h('button', { class: cls }, 'Leave Meeting');
    const { value } = await quiet(() => zoom(h('button', { 'aria-label': 'Leave' }), end, go).p.leave());
    assert.equal(value, true);
    assert.deepEqual([end.clicks, go.clicks], [0, 1]);
  });
}
