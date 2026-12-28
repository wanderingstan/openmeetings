// Zoom's web client redesign of 2026-12-21 (#1052): bots joined but were deaf
// and had no chat. The markup here is trimmed from the live page (2026-12-28);
// the "older" cases are the layout before it, which Zoom may still serve.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ZOOM } = require('../packages/calls/providers/zoom-selectors.js');
const { ZoomProvider } = require('../packages/calls/providers/zoom-provider.js');
const { CALL_EVENTS } = require('../packages/calls/core/call-provider.js');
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

// --- Direct messages -----------------------------------------------------------
// Tabs that behave like Zoom's (live, 2026-12-28): a DM badges its own tab and
// leaves Everyone selected; opening a tab clears its badge, and the list empties
// for a moment before showing that conversation.
const chatItem = ({ id, from, to = 'Everyone', text, self }) => h('div', { class: 'chat-item-container', 'data-id': id },
  h('span', { class: 'chat-item__sender', 'data-name': from }, from),
  h('div', { class: 'new-chat-message__container', 'aria-label': `${from} to ${to}, 09:22 AM, ${text}` },
    h('div', { class: 'new-chat-message__text-box' + (self ? ' new-chat-message__text-box--self' : '') }, h('div', { class: 'chat-rich-text__line' }, text))));
function dmPage({ renderMs = 30, stuckOn } = {}) {
  const list = h('div', { class: 'chat-container__chat-list' });
  const bar = h('div', { class: 'zoomkit-conversation-controls' });
  const editor = h('div', { class: 'tiptap ProseMirror', contenteditable: 'true' });
  const page = zoom(h('div', { id: 'wc-footer' }), bar, list, editor);
  const chats = {}; const tabs = {}; const opened = [];
  const state = { selected: 'Everyone', stuckOn };
  const show = (items) => { list.kids = []; items.forEach((m) => list.add(chatItem(m))); };
  const select = (name) => {
    opened.push(name);
    if (name === 'Everyone' && state.stuckOn) return;
    state.selected = name;
    for (const [n, t] of Object.entries(tabs)) t.attrs['aria-pressed'] = String(n === name);
    tabs[name].kids = [];
    if (name !== 'Everyone') tabs[name].attrs['aria-label'] = `${name} (Direct Message)`;
    show([]);
    if (!(state.blank && name !== 'Everyone')) setTimeout(() => { if (state.selected === name) show(chats[name]); }, renderMs);
  };
  const addTab = (name) => {
    chats[name] = [];
    tabs[name] = bar.add(h('button', { class: 'zoomkit-conversation-controls__item' + (name === 'Everyone' ? '' : ' zoomkit-conversation-controls__item--recipient'), 'data-label': name, 'aria-pressed': String(name === 'Everyone') }));
    tabs[name].onclick = () => select(name);
  };
  addTab('Everyone');
  const say = (tab, msg) => {
    if (!tabs[tab]) addTab(tab);
    chats[tab].push({ from: tab, ...msg });
    if (state.selected === tab) { show(chats[tab]); return; }
    tabs[tab].attrs['aria-label'] = `${tab} (Direct Message), 1 unread messages`;
    tabs[tab].add(h('span', { class: 'zmkit-Badge-badge' }, '1'));
  };
  return { ...page, say, tabs, state, opened, editor };
}
const brief = (msgs) => msgs.map((m) => `${m.sender}${m.private ? ' (private)' : ''}: ${m.text}`);

test('a DM is read from its own tab, marked private, and Everyone is selected again', async () => {
  const z = dmPage();
  z.say('Everyone', { id: '1', from: 'Ada', text: 'hello all' });
  z.say('Ben', { id: '2', to: 'You', text: 'just for you' });
  assert.equal(z.p.hasUnreadDirect(), true);
  const { value } = await quiet(() => z.p.readChat());
  assert.deepEqual(brief(value), ['Ada: hello all', 'Ben (private): just for you']);
  assert.equal(z.state.selected, 'Everyone');
  assert.equal(z.p.hasUnreadDirect(), false);
  assert.deepEqual(brief(z.p.scrapeChatMessages()), ['Ada: hello all'], 'the list shows the meeting again');
});

test('a DM stays in later reads, in its place, without opening its tab again', async () => {
  const z = dmPage();
  z.say('Everyone', { id: '1', from: 'Ada', text: 'one' });
  z.say('Ben', { id: '2', to: 'You', text: 'secret' });
  await quiet(() => z.p.readChat());
  z.say('Everyone', { id: '3', from: 'Ada', text: 'two' });
  const before = z.opened.length;
  const { value } = await quiet(() => z.p.readChat());
  assert.deepEqual(brief(value), ['Ada: one', 'Ben (private): secret', 'Ada: two']);
  assert.equal(z.opened.length, before);
});

test('DMs from several people are each read, with nothing said to everyone yet', async () => {
  const z = dmPage();
  z.say('Ben', { id: '1', to: 'You', text: 'from ben' });
  z.say('Cy', { id: '2', to: 'You', text: 'from cy' });
  const { value } = await quiet(() => z.p.readChat());
  assert.deepEqual(brief(value), ['Ben (private): from ben', 'Cy (private): from cy']);
  assert.equal(z.state.selected, 'Everyone');
});

test('a DM that does not render is still unread, and is read the next time', async () => {
  const z = dmPage();
  z.say('Ben', { id: '1', to: 'You', text: 'slow' });
  z.state.blank = true;
  const first = await quiet(() => z.p.readChat());
  assert.deepEqual(first.value, []);
  assert.equal(z.state.selected, 'Everyone');
  assert.equal(z.p.hasUnreadDirect(), true);
  z.state.blank = false;
  assert.deepEqual(brief((await quiet(() => z.p.readChat())).value), ['Ben (private): slow']);
  assert.equal(z.p.hasUnreadDirect(), false);
});

test('a send during a DM read waits, and goes to Everyone', async () => {
  const z = dmPage();
  z.say('Ben', { id: '1', to: 'You', text: 'psst' });
  const sentTo = [];
  z.root.execCommand = (_c, _u, text) => { z.editor.kids = [text]; return true; };
  z.editor.focus = () => {};
  const send = h('button', { class: 'chat-rtf-box__send' });
  send.onclick = () => { sentTo.push(z.state.selected); z.editor.kids = []; };
  z.root.add(send);
  const { value } = await quiet(() => Promise.all([z.p.readChat(), z.p.sendChat('hi all')]));
  assert.equal(value[1], true);
  assert.deepEqual(sentTo, ['Everyone']);
});

test('a send is refused when Zoom will not leave the DM', async () => {
  const z = dmPage({ stuckOn: true });
  z.say('Ben', { id: '1', to: 'You', text: 'psst' });
  z.root.execCommand = () => assert.fail('typed into a DM');
  await quiet(() => z.p.readChat());
  assert.equal(z.state.selected, 'Ben');
  assert.equal((await quiet(() => z.p.sendChat('hi all'))).value, false);
});

test('a send is refused if a new DM is started while it is being written', async () => {
  const z = dmPage();
  const send = z.root.add(h('button', { class: 'chat-rtf-box__send' }));
  z.editor.focus = () => {};
  // "New chat" takes the selection; the person has no tab until the first message.
  z.root.execCommand = () => { z.tabs.Everyone.attrs['aria-pressed'] = 'false'; return true; };
  assert.equal((await quiet(() => z.p.sendChat('hi all'))).value, false);
  assert.equal(send.clicks, 0);
});

// The panel closes when someone else shares; the button then counts what arrives.
function closePanel(z, label) {
  const parts = [z.tabs.Everyone.parent, z.root.querySelector(ZOOM.chat.list), z.editor];
  parts.forEach((el) => el.remove());
  const toggle = z.root.add(h('button', { 'aria-label': label }));
  toggle.onclick = () => { toggle.remove(); parts.forEach((el) => z.root.add(el)); };
  return toggle;
}
for (const label of ['open the chat panel', 'open the chat panel 1 unread message', 'open the chat panel 2 unread messages']) {
  test(`a closed chat panel is reopened to read and to send: "${label}"`, async () => {
    const z = dmPage();
    z.say('Everyone', { id: '1', from: 'Ada', text: 'hello' });
    const toggle = closePanel(z, label);
    assert.equal(z.p.hasUnreadBehindPanel(), /unread/.test(label));
    assert.deepEqual(brief((await quiet(() => z.p.readChat())).value), ['Ada: hello']);
    assert.equal(toggle.clicks, 1);
    assert.equal(z.p.hasUnreadBehindPanel(), false);
    closePanel(z, label);
    z.editor.focus = () => {};
    z.root.execCommand = (_c, _u, text) => { z.editor.kids = [text]; return true; };
    z.root.add(h('button', { class: 'chat-rtf-box__send' })).onclick = () => { z.editor.kids = []; };
    assert.equal((await quiet(() => z.p.sendChat('hi'))).value, true);
  });
}

test('a chat that cannot be opened is an error, not an empty chat', async () => {
  await quiet(() => assert.rejects(zoom(h('div', { id: 'wc-footer' })).p.readChat(), /Could not open the Zoom chat/));
});

test('the older layout lists DMs among the rest: the label tells them apart', () => {
  const { p } = zoom(chatItem({ id: '1', from: 'Ada', text: 'all' }), chatItem({ id: '2', from: 'Ben', to: 'You', text: 'you' }),
    chatItem({ id: '3', from: 'You', to: 'Meeting Group Chat', text: 'mine', self: true }), chatItem({ id: '4', from: 'You', to: 'Ben', text: 'to ben', self: true }));
  assert.deepEqual(brief(p.scrapeChatMessages()), ['Ada: all', 'Ben (private): you', 'You: mine', 'You (private): to ben']);
});

test('the heartbeat reports a DM as unread, once, until it is read', async () => {
  const names = ['document', 'window', 'location', 'setInterval'];
  const saved = names.map((n) => Object.getOwnPropertyDescriptor(globalThis, n));
  const set = (n, value) => Object.defineProperty(globalThis, n, { value, configurable: true, writable: true });
  const ticks = [];
  const realTimeout = globalThis.setTimeout;
  try {
    const z = dmPage();
    set('document', { readyState: 'complete', querySelector: () => null, querySelectorAll: () => [] });
    set('window', { addEventListener() {} });
    set('location', { href: 'https://app.zoom.us/wc/123456789/join' });
    set('setInterval', (fn, ms) => { if (ms === 1000) ticks.push(fn); return 0; });
    globalThis.setTimeout = (fn, ms, ...a) => (ms === 2000 ? 0 : realTimeout(fn, ms, ...a)); // skip the join-time setup
    const { startZoom } = require('../packages/calls/providers/zoom-session.js');
    await quiet(async () => {
      const provider = startZoom({ getBotName: async () => 'Bot' });
      provider.doc = z.p.doc;
      const unread = [];
      provider.on(CALL_EVENTS.chatUnread, (e) => unread.push(e.unread));
      const [tick] = ticks;
      tick();
      assert.deepEqual(unread, []);
      z.say('Ben', { id: '1', to: 'You', text: 'psst' });
      tick(); tick();
      assert.deepEqual(unread, [true]);
      const reading = provider.readChat();
      const beat = async () => { for (let i = 0; i < 20; i++) { tick(); await new Promise((r) => realTimeout(r, 25)); } };
      const [messages] = await Promise.all([reading, beat()]);
      assert.deepEqual(brief(messages), ['Ben (private): psst']);
      tick();
      assert.deepEqual(unread, [true, false], 'a DM being read is not news again');
      z.say('Ben', { id: '2', to: 'You', text: 'again' });
      tick();
      assert.deepEqual(unread, [true, false, true]);
      await provider.readChat();
      // Someone opens the DM in the bot's window: a new message there still counts.
      z.tabs.Ben.click();
      z.say('Ben', { id: '3', to: 'You', text: 'more' });
      tick();
      assert.deepEqual(unread, [true, false, true, false, true]);
      assert.deepEqual(brief(await provider.readChat()), ['Ben (private): psst', 'Ben (private): again', 'Ben (private): more']);
      const toggle = closePanel(z, 'open the chat panel');
      tick();
      assert.equal(unread.at(-1), false);
      toggle.attrs['aria-label'] = 'open the chat panel 1 unread message';
      toggle.onclick = null; // stuck shut: a failed read must leave it unread
      tick();
      assert.equal(unread.at(-1), true, 'news behind a closed panel');
      await assert.rejects(provider.readChat());
      assert.equal(unread.at(-1), true);
    });
  } finally {
    globalThis.setTimeout = realTimeout;
    names.forEach((n, i) => (saved[i] ? Object.defineProperty(globalThis, n, saved[i]) : delete globalThis[n]));
  }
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
