// zoom-provider.js — ZoomProvider: a first-pass CallProvider for the Zoom web
// client (app.zoom.us). The Zoom analog of slack-provider.js (#318).
//
// Built from the solo recon in zoom-selectors.js (Stan + Claude, 2026-07-05).
// Unlike Slack, Zoom is a SINGLE surface like Meet: the bot loads the direct
// /wc/join/<n> URL, which renders the meeting top-level, so this provider and the
// media patch (page-inject.js) live in the same page. See preload-zoom.js.
//
// Implemented (DOM, from verified selectors): mic mute/unmute, camera, leave,
// read/send chat, participants, start share, enable captions.
//
// Best-effort (selectors marked TBD in zoom-selectors.js, unverified): the guest
// pre-join page, the waiting room, "Join Audio by Computer", stop share, the
// camera-ON label.
//
// Captions (v1, per Stan's decision on #318): the ONLY transcript source is the
// host-enabled "Full transcript" side panel. Its selectors are unknown until a
// call with the panel open is harvested, so transcriptAvailable() is false for
// now and the bot runs without hearing: it joins, speaks and chats. The overlay
// (captions.subtitle*) is deliberately NOT scraped; that is a possible v2.
//
// Pure-ish: requires only the contract + selectors. Browser globals resolve at
// run time in the page (contextIsolation:false).

const { CallProvider, CALL_COMMANDS } = require('../core/call-provider');
const { ZOOM } = require('./zoom-selectors');

function delay(ms) { return new Promise((r) => setTimeout(r, ms)); }

// The document the meeting UI lives in. Direct /wc/ URLs render top-level; the
// PWA shell nests it in a same-origin #webclient iframe. Support both.
function meetingDoc() {
  try {
    const f = document.querySelector(ZOOM.iframe);
    if (f && f.contentDocument && f.contentDocument.body) return f.contentDocument;
  } catch { /* cross-origin or not loaded */ }
  return document;
}

function isVisible(el) {
  if (!el) return false;
  const win = el.ownerDocument.defaultView || window;
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return false;
  return win.getComputedStyle(el).visibility !== 'hidden';
}

const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
const lower = (s) => norm(s).toLowerCase();

async function waitFor(fn, ms = 5000, step = 150) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { const v = fn(); if (v) return v; } catch { /* keep polling */ }
    await delay(step);
  }
  return null;
}

// First element matching `selector` whose visible text equals (or, with
// {contains:true}, contains) `text`, case-insensitive.
function findByText(doc, selector, text, { contains = false, visibleOnly = true } = {}) {
  const want = lower(text);
  for (const el of doc.querySelectorAll(selector)) {
    if (visibleOnly && !isVisible(el)) continue;
    const t = lower(el.textContent);
    if (contains ? t.includes(want) : t === want) return el;
  }
  return null;
}

// The Zoom user a caption row belongs to, from React's props: a few fibers up
// from the caption <span>, a component receives messageItem.user. Internal, so
// it can vanish in any Zoom release; callers fall back to the avatar match.
function captionUser(el) {
  try {
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    let f = key && el[key];
    for (let i = 0; f && i < 6; i++, f = f.return) {
      const user = f.memoizedProps && f.memoizedProps.messageItem && f.memoizedProps.messageItem.user;
      if (user) return user;
    }
  } catch { /* fiber shape changed */ }
  return null;
}

class ZoomProvider extends CallProvider {
  static get id() { return 'zoom'; }

  doc() { return meetingDoc(); }

  // True once the in-meeting footer toolbar exists (past pre-join/waiting room).
  // The footer hides on mouse idle but stays in the DOM, so presence is enough.
  inMeeting() { return !!this.doc().querySelector(ZOOM.footer.bar); }

  // --- Pre-join / admission (TBD selectors, best-effort) -------------------
  // Signed in, /wc/join/<n> goes straight into the meeting (recon). Signed out,
  // a guest pre-join page asks for a name (and maybe a passcode). Fill the name
  // and click Join if that page is showing; a no-op otherwise.
  async fillPrejoin(botName) {
    const d = this.doc();
    const input = d.querySelector(ZOOM.join.nameInput);
    if (!input || !isVisible(input)) return false;
    if (botName && input.value !== botName) {
      input.focus();
      // React-controlled input: set via the native setter so React sees it.
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set;
      if (setter) setter.call(input, botName); else input.value = botName;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const join = findByText(d, 'button', ZOOM.join.joinButtonText);
    if (!join) { console.warn('[zoom] pre-join: name filled, Join button not found'); return false; }
    if (join.disabled) { console.warn('[zoom] pre-join: Join button disabled (passcode required?)'); return false; }
    join.click();
    console.log('[zoom] pre-join: joined as', JSON.stringify(botName));
    return true;
  }

  // Zoom's reCAPTCHA rejected the guest join. A human has to deal with it (or
  // the bot signs in to a Zoom account); the bot must not keep clicking Join.
  captchaFailed() {
    return lower(this.doc().body && this.doc().body.innerText).includes(ZOOM.join.captchaFailedText.toLowerCase());
  }

  inWaitingRoom() {
    const body = lower(this.doc().body && this.doc().body.innerText);
    return ZOOM.join.waitingRoomTexts.some((t) => body.includes(t.toLowerCase()));
  }

  // "Join Audio by Computer" (TBD verify): the bot can't be heard, and Zoom
  // won't take its mic, until computer audio is joined.
  async joinComputerAudio() {
    const btn = findByText(this.doc(), 'button', ZOOM.mic.joinAudioByComputerText, { contains: true });
    if (!btn) return false;
    btn.click();
    console.log('[zoom] clicked "Join Audio by Computer"');
    return true;
  }

  // Close promo/info modals ("Got it", …) that cover the toolbar. Scoped to
  // visible dialogs so it can't click an unrelated "OK" elsewhere.
  dismissModals() {
    const d = this.doc();
    let n = 0;
    // The caption language dialog has a Cancel button too, and cancelling it
    // leaves the bot deaf: answer it with Save, and never dismiss it below.
    if (this._saveCaptionLanguage()) n++;
    const lang = d.querySelector(ZOOM.captions.languageDialog);
    for (const dlg of d.querySelectorAll(ZOOM.modals.dialog)) {
      if (!isVisible(dlg)) continue;
      if (lang && (dlg === lang || dlg.contains(lang) || lang.contains(dlg))) continue;
      for (const text of ZOOM.join.dismissTexts) {
        const b = findByText(dlg, 'button', text);
        if (b) { b.click(); n++; console.log('[zoom] dismissed modal via', JSON.stringify(text)); break; }
      }
    }
    for (const b of d.querySelectorAll(ZOOM.join.gotItButton)) {
      if (isVisible(b) && norm(b.textContent) === ZOOM.join.gotItText) {
        b.click(); n++; console.log('[zoom] dismissed coachmark ("Got it")');
      }
    }
    return n;
  }

  // --- Microphone ----------------------------------------------------------
  // aria-label is the action you'd take: "unmute my microphone" shows WHILE MUTED.
  _micButton() { return this.doc().querySelector(ZOOM.mic.button); }
  isMicMuted() {
    const b = this._micButton();
    return !!b && lower(b.getAttribute('aria-label')) === ZOOM.mic.labelUnmute;
  }
  // Self VU meter: the footer's .audio-level-indicator height in px (0 = silent).
  micLevel() {
    const el = this.doc().querySelector(ZOOM.mic.liveIndicator);
    return el ? (parseFloat(el.style.height) || 0) : null;
  }
  setMicMuted(mute) {
    const b = this._micButton();
    if (!b) { console.warn('[zoom] mic button not found'); return false; }
    const label = lower(b.getAttribute('aria-label'));
    if (label !== ZOOM.mic.labelMute && label !== ZOOM.mic.labelUnmute) {
      // Before computer audio is joined the same slot reads "join audio".
      console.warn('[zoom] mic button not in a mute/unmute state:', JSON.stringify(label));
      return false;
    }
    if (this.isMicMuted() !== !!mute) { b.click(); console.log('[zoom] mic', mute ? 'muted' : 'unmuted'); }
    return true;
  }

  // --- Camera --------------------------------------------------------------
  isCameraOn() {
    const b = this.doc().querySelector(ZOOM.camera.button);
    // "start my video" (verified) shows while OFF; anything else is read as ON.
    return !!b && lower(b.getAttribute('aria-label')) !== ZOOM.camera.labelStart;
  }
  async setCameraOn(on) {
    const b = this.doc().querySelector(ZOOM.camera.button);
    if (!b) { console.warn('[zoom] camera button not found'); return false; }
    if (this.isCameraOn() !== !!on) { b.click(); console.log('[zoom] camera', on ? 'on' : 'off'); }
    return true;
  }

  // --- Screen share --------------------------------------------------------
  // Clicking Share calls getDisplayMedia; page-inject's override + main's source
  // picker answer it, as on Meet. Idempotent: a second click while sharing is
  // not a no-op in Zoom, so never click while already sharing.
  async startShare(/* shareType */) {
    if (this.isSharing()) { console.log('[zoom] already sharing'); return true; }
    const b = this.doc().querySelector(ZOOM.share.button);
    if (!b) { console.warn('[zoom] share button not found'); return false; }
    b.click();
    console.log('[zoom] clicked Share');
    return true;
  }
  async stopShare() {
    const b = this.doc().querySelector(ZOOM.share.stopButton);
    if (!b || !isVisible(b)) { console.log('[zoom] stopShare: not sharing'); return true; }
    b.click();
    console.log('[zoom] clicked Stop Share');
    return true;
  }
  isSharing() { return isVisible(this.doc().querySelector(ZOOM.share.stopButton)); }

  // Who else is sharing: [{ name, id }] (id = their Zoom userId, the same one
  // the captions carry). The web client shows one remote share at a time, so
  // this is at most one entry.
  remoteShares() {
    const d = this.doc();
    const tip = d.querySelector(ZOOM.share.viewingIndicator);
    if (!tip || !isVisible(tip)) return [];
    const m = (tip.getAttribute('aria-label') || norm(tip.textContent)).match(ZOOM.share.viewingAriaRe);
    if (!m) return [];
    const player = d.querySelector(ZOOM.share.sharePlayer);
    return [{ name: norm(m[1]), id: (player && player.getAttribute('node-id')) || null }];
  }

  // Pause (true) / resume (false) the share's computer audio. While it's on,
  // Zoom keeps the bot's mic muted, so the bot can't talk over its own share.
  setShareAudioPaused(paused) {
    const d = this.doc();
    const b = d.querySelector(paused ? ZOOM.share.pauseAudioButton : ZOOM.share.resumeAudioButton);
    if (!b || !isVisible(b)) return false;
    b.click();
    console.log('[zoom] share audio', paused ? 'paused (mic restored)' : 'resumed (mic muted by Zoom)');
    const tip = d.querySelector(ZOOM.share.mutedWhileSharingGotIt);
    if (tip && isVisible(tip)) tip.click();
    return true;
  }

  // --- Leave ---------------------------------------------------------------
  // The footer End/Leave button opens an option list; pick "Leave Meeting".
  // A host gets "End Meeting for All" too, which we never click.
  async leave() {
    const d = this.doc();
    const b = d.querySelector(ZOOM.leave.button);
    if (!b) { console.warn('[zoom] leave button not found;', this._found()); return false; }
    b.click();
    const opt = await waitFor(() => findByText(d, ZOOM.leave.optionButton, ZOOM.leave.leaveText), 3000);
    if (!opt) { console.warn('[zoom] "Leave Meeting" option not found;', this._found()); return false; }
    opt.click();
    console.log('[zoom] left meeting');
    return true;
  }

  // --- Captions ------------------------------------------------------------
  // Turn live transcription on: More → Captions → Show Captions, then "Save" on
  // the first-time language dialog. Host-only for the transcription itself.
  async enableCaptions() {
    const d = this.doc();
    const footer = d.querySelector(ZOOM.footer.bar);
    if (!footer) { console.warn('[zoom] [CC] not in meeting yet'); return false; }
    const c = ZOOM.captions;
    if (this.captionsOn()) { console.log('[zoom] [CC] captions already on'); return true; }
    const moreBtn = footer.querySelector(c.moreButton);
    const pinned = d.querySelector(c.footerShowButton);
    if (pinned || moreBtn) {
      if (pinned) {
        pinned.click();
      } else {
        // A grid menu with the caption toggle as one item box.
        if (!this._moreMenu()) moreBtn.click();
        const menu = await waitFor(() => this._moreMenu(), 3000);
        if (!menu) { console.warn('[zoom] [CC] More menu did not open;', this._found()); return false; }
        const items = [...menu.querySelectorAll(c.moreItem)].map((b) => b.getAttribute('aria-label'));
        console.log('[zoom] [CC] More menu items:', JSON.stringify(items));
        const hide = menu.querySelector(c.hideCaptionsItem);
        const show = menu.querySelector(c.showCaptionsItem);
        if (show) show.click();
        // Picking an item closes the menu by itself in the newer client, but not
        // at once: clicking More straight away would open it again.
        await delay(300);
        if (this._moreMenu()) moreBtn.click();
        if (hide && !show) { console.log('[zoom] [CC] captions already on'); return true; }
        if (!show) { console.warn('[zoom] [CC] no "Show Captions" item in the More menu'); return false; }
      }
      console.log('[zoom] [CC] clicked "Show Captions"');
      // First use in a meeting asks for a language, and captions start on Save.
      const on = await waitFor(() => { this._saveCaptionLanguage(); return this.captionsOn(); }, 8000);
      if (!on) { console.warn('[zoom] [CC] captions did not turn on after "Show Captions";', this._found()); return false; }
      await delay(1500);
      this.logTranscriptCandidates();
      await this.openFullTranscript();
      return true;
    }
    // July 2026 UI: More → Captions submenu → Show Captions.
    const more = findByText(footer, 'button', ZOOM.captions.moreButtonText, { visibleOnly: false });
    if (!more) { console.warn('[zoom] [CC] footer "More" button not found'); return false; }
    more.click();
    const cc = await waitFor(() => d.querySelector(ZOOM.captions.captionsItem), 3000);
    if (!cc) { console.warn('[zoom] [CC] "Captions" menu item not found'); return false; }
    cc.click();
    await delay(300);
    if (findByText(d, ZOOM.modals.dropdownItem, ZOOM.captions.hideCaptionsText, { contains: true })) {
      console.log('[zoom] [CC] captions already on');
      d.body.click(); // close the menu
      return true;
    }
    const show = await waitFor(() => findByText(d, ZOOM.modals.dropdownItem, ZOOM.captions.showCaptionsText, { contains: true }), 3000);
    if (!show) { console.warn('[zoom] [CC] "Show Captions" not found'); return false; }
    show.click();
    const dlg = await waitFor(() => d.querySelector(ZOOM.captions.languageDialog), 2000);
    if (dlg) {
      const save = findByText(dlg, 'button', ZOOM.captions.languageSaveText);
      if (save) { save.click(); console.log('[zoom] [CC] saved caption language'); }
    }
    console.log('[zoom] [CC] captions enabled');
    return true;
  }

  // Are captions showing? The overlay box is mounted while they are; the newer
  // client also flips its pinned footer button to "Hide Captions".
  captionsOn() {
    const d = this.doc();
    return !!d.querySelector(ZOOM.captions.overlayBox) || !!d.querySelector(ZOOM.captions.footerHideButton);
  }

  _moreMenu() { return [...this.doc().querySelectorAll(ZOOM.captions.moreMenu)].find(isVisible) || null; }

  // Accept the "Set the caption language" dialog as offered.
  _saveCaptionLanguage() {
    const dlg = this.doc().querySelector(ZOOM.captions.languageDialog);
    const save = dlg && isVisible(dlg) && findByText(dlg, 'button', ZOOM.captions.languageSaveText);
    if (!save) return false;
    save.click();
    console.log('[zoom] [CC] saved caption language');
    return true;
  }

  // What the page does offer, for the log line when a control is missing: a
  // redesign then shows itself in the first failing log.
  _found() {
    const d = this.doc();
    const names = (sel) => [...d.querySelectorAll(sel)].filter(isVisible)
      .map((b) => norm(b.getAttribute('aria-label') || b.textContent).slice(0, 50)).filter(Boolean);
    const dialogs = [...d.querySelectorAll(ZOOM.modals.dialog)].filter(isVisible).map((e) => norm(e.textContent).slice(0, 80));
    // Class names only: what is typed in an editor, or who is in the call, stays out.
    const editors = [...d.querySelectorAll('[contenteditable="true"]')].map((e) => String(e.className).slice(0, 80));
    return 'found: ' + JSON.stringify({ footer: names(ZOOM.footer.bar + ' button'), dialogs, editors });
  }

  // Recon aid while the transcript panel is unmapped: log every visible control
  // or element that mentions a transcript, so a test call shows where it lives.
  logTranscriptCandidates() {
    const d = this.doc();
    const hits = [];
    for (const el of d.querySelectorAll('button, [role="button"], [role="menuitem"], a, [aria-label], [class*="transcri"], [id*="transcri"]')) {
      const label = el.getAttribute('aria-label') || '';
      const text = norm(el.textContent).slice(0, 60);
      const cls = String(el.className || '');
      if (/transcri/i.test(label + ' ' + cls + ' ' + (el.id || '')) || (/transcri/i.test(text) && text.length < 60)) {
        hits.push({ tag: el.tagName.toLowerCase(), id: el.id || undefined, cls: cls.slice(0, 80), label: label.slice(0, 60), text, visible: isVisible(el) });
      }
    }
    console.log('[zoom] [CC] transcript candidates (' + hits.length + '):', JSON.stringify(hits.slice(0, 15)));
    return hits;
  }

  // Open the full transcript from the caption overlay's gear menu, if this
  // meeting offers it. Logs the menu either way: the item names are recon.
  async openFullTranscript() {
    const d = this.doc();
    const gear = d.querySelector(ZOOM.captions.captionSettingsButton);
    if (!gear) { console.warn('[zoom] [CC] caption settings button not found'); return false; }
    const before = new Set(d.querySelectorAll('*'));
    gear.click();
    await delay(600);
    const fresh = [...d.querySelectorAll('button, [role="menuitem"], [role="menuitemcheckbox"], [role="option"], li, .dropdown-item')]
      .filter((el) => !before.has(el) && isVisible(el));
    const items = fresh.map((el) => ({ tag: el.tagName.toLowerCase(), cls: String(el.className || '').slice(0, 70), label: (el.getAttribute('aria-label') || '').slice(0, 50), text: norm(el.textContent).slice(0, 50) }));
    console.log('[zoom] [CC] caption settings menu (' + items.length + '):', JSON.stringify(items.slice(0, 20)));
    const item = fresh.find((el) => /full transcript|view transcript|transcript/i.test(el.getAttribute('aria-label') || '') || /full transcript|view transcript/i.test(norm(el.textContent)));
    if (!item) {
      gear.click(); // close the menu
      console.warn('[zoom] [CC] no transcript item in caption settings');
      return false;
    }
    item.click();
    console.log('[zoom] [CC] clicked', JSON.stringify(norm(item.textContent) || item.getAttribute('aria-label')));
    await delay(1500);
    this.logTranscriptCandidates();
    return true;
  }

  // avatar src → { name, isSelf } from the participants list. The caption
  // overlay names nobody; its avatar <img> is how a line is attributed.
  avatarNames() {
    const map = new Map();
    for (const li of this.doc().querySelectorAll(ZOOM.people.item)) {
      const img = li.querySelector(ZOOM.people.avatar);
      const p = ZOOM.parseParticipantAria(li.getAttribute('aria-label'));
      if (img && img.src && p) map.set(img.src, { name: p.name, isSelf: p.isSelf });
    }
    return map;
  }

  overlayVisible() {
    const box = this.doc().querySelector(ZOOM.captions.overlayBox);
    return !!box && !box.classList.contains(ZOOM.captions.overlayHiddenClass);
  }

  // The overlay's current rows as [{ key, speaker, text }]. Speaker, best first:
  //   1. React props: the caption row's component gets messageItem.user
  //      ({ userId, displayName, avatar }) — verified live 2026-10-14. Works
  //      for people without a profile photo, unlike (2).
  //   2. The avatar <img> src, matched to the participants list.
  // Neither → 'unknown'.
  readOverlay() {
    const c = ZOOM.captions;
    if (!this.overlayVisible()) return [];
    const speakerRows = [...this.doc().querySelectorAll(c.speakerRow)];
    if (speakerRows.length) return this._readSpeakerRows(speakerRows);
    const root = this.doc().querySelector(c.subtitle);
    if (!root) return [];
    let names = null; // avatar map, built only if (1) fails
    const rows = [];
    let row = null;
    for (const el of root.children) {
      if (el.matches(c.subtitleAvatar)) {
        row = { key: el.src || 'unknown', speaker: 'unknown', text: '', src: el.src };
        rows.push(row);
      } else if (el.matches(c.subtitleItem)) {
        if (!row) { row = { key: 'unknown', speaker: 'unknown', text: '' }; rows.push(row); }
        row.text = norm(row.text + ' ' + el.textContent);
        const user = captionUser(el);
        if (user && user.displayName) {
          row.speaker = user.displayName;
          if (user.userId != null) row.key = 'user:' + user.userId;
        }
      }
    }
    for (const r of rows) {
      if (r.speaker !== 'unknown' || !r.src) continue;
      names = names || this.avatarNames();
      const who = names.get(r.src);
      if (who) r.speaker = who.name;
    }
    return rows
      .filter((r) => r.text && r.text !== 'Captions are on')
      .map(({ key, speaker, text }) => ({ key, speaker, text }));
  }

  // The 2026-12-21 overlay: a named row per speaker, latest first. Returned
  // oldest first, the order the tracker files new turns in. A faded row stays in
  // the DOM, hidden, with its old words: skipping it is what ends the turn.
  _readSpeakerRows(rowEls) {
    const c = ZOOM.captions;
    const rows = [];
    for (const rowEl of rowEls) {
      if (!isVisible(rowEl)) continue;
      const items = [...rowEl.querySelectorAll(c.subtitleItem)];
      const text = norm(items.map((el) => el.textContent).join(' '));
      if (!text || text === 'Captions are on') continue;
      const user = items.map(captionUser).find(Boolean);
      const nameEl = rowEl.querySelector(c.speakerName);
      const speaker = (user && user.displayName) || norm(nameEl && nameEl.textContent) || 'unknown';
      const key = user && user.userId != null ? 'user:' + user.userId : 'name:' + speaker;
      rows.push({ key, speaker, text });
    }
    return rows.reverse();
  }

  // Recon: the overlay DOM names nobody (img alt="" aria-hidden, no title or
  // data-*), but Zoom's React component picked that avatar from SOME user
  // record. Walk the fiber up from the caption row and log any props that look
  // like a name or user id. Run once per call; remove when attribution settles.
  probeCaptionFiber() {
    const root = this.doc().querySelector(ZOOM.captions.subtitle);
    if (!root) return null;
    const start = root.querySelector(ZOOM.captions.subtitleItem) || root;
    const fiberKey = Object.keys(start).find((k) => k.startsWith('__reactFiber$'));
    if (!fiberKey) { console.log('[zoom] [CC] fiber probe: no React fiber on the caption row'); return null; }
    const hits = [];
    const seen = new Set();
    const scan = (obj, path, depth) => {
      if (!obj || typeof obj !== 'object' || depth > 3 || seen.has(obj)) return;
      seen.add(obj);
      for (const k of Object.keys(obj)) {
        if (k === 'children' || k.startsWith('_')) continue;
        let v;
        try { v = obj[k]; } catch { continue; }
        if (v && typeof v === 'object' && !(v instanceof Node)) scan(v, path + '.' + k, depth + 1);
        else if (/name|user|speaker|display|avatar|id$/i.test(k) && (typeof v === 'string' || typeof v === 'number')) {
          hits.push(path + '.' + k + '=' + String(v).slice(0, 80));
        }
      }
    };
    let f = start[fiberKey];
    for (let i = 0; f && i < 12; i++, f = f.return) {
      const name = typeof f.type === 'string' ? f.type : (f.type && (f.type.displayName || f.type.name)) || '?';
      scan(f.memoizedProps, '[' + i + ' ' + name + ']', 0);
    }
    console.log('[zoom] [CC] fiber probe (' + hits.length + '):', JSON.stringify(hits.slice(0, 40)));
    return hits;
  }

  // v1 transcript source: the "Full transcript" panel. False until its
  // selectors are harvested, or when the host's account doesn't have it on.
  transcriptAvailable() {
    const sel = ZOOM.captions.transcriptPanel;
    return !!sel && !!this.doc().querySelector(sel);
  }
  scrapeTranscript() {
    if (!this.transcriptAvailable()) return [];
    const c = ZOOM.captions;
    const out = [];
    for (const row of this.doc().querySelector(c.transcriptPanel).querySelectorAll(c.transcriptRow)) {
      const speaker = norm(row.querySelector(c.transcriptSpeaker)?.textContent);
      const text = norm(row.querySelector(c.transcriptText)?.textContent);
      if (text) out.push({ speaker: speaker || 'unknown', text });
    }
    return out;
  }
  async readCaptions() { return this.scrapeTranscript(); }
  async recoverCaptions() { return this.enableCaptions(); }

  // --- Chat ----------------------------------------------------------------
  async _ensureChatOpen() {
    const d = this.doc();
    if (d.querySelector(ZOOM.chat.editor)) return true;
    const t = d.querySelector(ZOOM.chat.toggle);
    if (!t) { console.warn('[zoom] chat toggle not found, and no message box;', this._found()); return false; }
    t.click();
    if (await waitFor(() => d.querySelector(ZOOM.chat.editor), 4000)) return true;
    console.warn('[zoom] clicked the chat toggle but found no message box;', this._found());
    return false;
  }

  // Visible messages only: the list is Virtuoso-virtualized. Sender renders on
  // the first message of a run, so carry it forward; dedup on data-id.
  scrapeChatMessages() {
    const d = this.doc();
    const list = d.querySelector(ZOOM.chat.list) || d;
    const out = [];
    const seen = new Set();
    let sender = '';
    let senderId = null;
    for (const row of list.querySelectorAll(ZOOM.chat.item)) {
      const s = row.querySelector(ZOOM.chat.sender);
      if (s) {
        sender = s.getAttribute(ZOOM.chat.senderNameAttr) || norm(s.textContent) || sender;
        senderId = s.getAttribute(ZOOM.chat.senderIdAttr) || senderId;
      }
      const id = row.getAttribute(ZOOM.chat.itemIdAttr);
      if (!id || seen.has(id)) continue;
      const content = row.querySelector(ZOOM.chat.messageContent);
      const parsed = ZOOM.parseChatAria(content && content.getAttribute('aria-label'));
      const lines = [...row.querySelectorAll(ZOOM.chat.textLine)];
      const text = norm(lines.length ? lines.map((l) => l.textContent).join(' ') : row.querySelector(ZOOM.chat.textBox)?.textContent) || (parsed && parsed.text) || '';
      if (!text) continue;
      seen.add(id);
      const self = !!row.querySelector('.' + ZOOM.chat.selfModifier);
      const msg = { id, sender: sender || (parsed && parsed.from) || 'unknown', senderId, text, self };
      // Sent to one person, not the meeting. The older client lists these among
      // the rest, so the message says so itself rather than the tab it's in.
      if (parsed ? !ZOOM.chat.toEveryoneRe.test(parsed.to) : this._awayFromEveryone()) msg.private = true;
      out.push(msg);
    }
    return out;
  }

  // One chat operation at a time. Reading DMs switches conversation, and a send
  // that ran meanwhile would go to whoever's tab was open.
  _chatTurn(fn) {
    this._chatPending = (this._chatPending || 0) + 1;
    const run = (this._chatTurns || Promise.resolve()).then(fn).finally(() => { this._chatPending--; });
    this._chatTurns = run.catch(() => {});
    return run;
  }

  chatBusy() { return this._chatPending > 0; }

  _directTabs() { return [...this.doc().querySelectorAll(ZOOM.chat.directTab)]; }
  // A DM is showing, or being written: a new one has no tab until its first
  // message, only "New chat" selected, so Everyone not being selected counts too.
  _awayFromEveryone() {
    const everyone = this.doc().querySelector(ZOOM.chat.everyoneTab);
    if (everyone && everyone.getAttribute('aria-pressed') !== 'true') return true;
    return this._directTabs().some((t) => t.getAttribute('aria-pressed') === 'true');
  }
  _isUnread(tab) {
    return !!tab.querySelector(ZOOM.chat.unreadBadge) || ZOOM.chat.unreadRe.test(tab.getAttribute('aria-label') || '');
  }
  // Tabs whose messages didn't render in time: opening one clears its badge, so
  // they're remembered here (label -> tries) or the message would be lost.
  _needsReading(tab) {
    const tries = this._unreadTabs && this._unreadTabs.get(tab.getAttribute('data-label'));
    return this._isUnread(tab) || (tries > 0 && tries < 3);
  }
  // Someone left a DM open in the bot's window: what arrives there gets no badge.
  // Remember the tab before going back to Everyone if it holds anything unread.
  _noteOpenDirect() {
    const tab = this._directTabs().find((t) => t.getAttribute('aria-pressed') === 'true');
    if (!tab || !this.scrapeChatMessages().some((m) => !m.self && !(this._direct && this._direct.has(m.id)))) return;
    this._unreadTabs = this._unreadTabs || new Map();
    this._unreadTabs.set(tab.getAttribute('data-label'), 1);
  }
  // Zoom closes the panel when someone else starts sharing (#1056), and then the
  // count on the chat button is the only sign of a new message.
  hasUnreadBehindPanel() {
    const d = this.doc();
    const toggle = d.querySelector(ZOOM.chat.toggle);
    return !!toggle && !d.querySelector(ZOOM.chat.editor) && ZOOM.chat.unreadRe.test(toggle.getAttribute('aria-label') || '');
  }
  hasUnreadDirect() { return this._directTabs().some((t) => this._needsReading(t)); }

  async readChat() { return this._chatTurn(() => this._readChat()); }
  async _readChat() {
    // Not an empty list: that reads as "nobody has written anything".
    if (!(await this._ensureChatOpen())) throw new Error('Could not open the Zoom chat, so any messages in it are unread');
    this._noteOpenDirect();
    if (this._awayFromEveryone()) await this._addressEveryone();
    await delay(200);
    const messages = this.scrapeChatMessages();
    await this._readDirect(messages);
    return this._withDirect(messages);
  }

  // Open each DM tab with something unread, keep what it holds, and go back to
  // Everyone. Kept because a tab is only opened while it has a badge, but every
  // read returns the whole chat.
  async _readDirect(everyone) {
    const tabs = this._directTabs().filter((t) => this._needsReading(t));
    if (!tabs.length) return;
    this._direct = this._direct || new Map();
    this._unreadTabs = this._unreadTabs || new Map();
    const after = everyone.length ? everyone[everyone.length - 1].id : null;
    let previous = new Set(everyone.map((m) => m.id)); // what the list shows until it re-renders
    try {
      for (const tab of tabs) {
        const label = tab.getAttribute('data-label');
        tab.click();
        let last = '';
        const ready = await waitFor(() => {
          if (tab.getAttribute('aria-pressed') !== 'true') return false;
          const ids = this.scrapeChatMessages().map((m) => m.id);
          const key = ids.join();
          const settled = ids.length > 0 && !ids.some((id) => previous.has(id)) && key === last;
          last = key;
          return settled;
        }, 2000, 100);
        if (!ready) {
          this._unreadTabs.set(label, (this._unreadTabs.get(label) || 0) + 1);
          console.warn('[zoom] a direct message did not show after opening its tab; will try again');
          continue;
        }
        this._unreadTabs.delete(label);
        const direct = this.scrapeChatMessages();
        for (const m of direct) if (!this._direct.has(m.id)) this._direct.set(m.id, { after, msg: { ...m, private: true } });
        previous = new Set(direct.map((m) => m.id));
      }
    } finally {
      if (await this._addressEveryone()) {
        // Wait for the meeting's chat to be back on screen: not the DM, nor the
        // blank list between the two.
        await waitFor(() => {
          const shown = this.scrapeChatMessages();
          return (shown.length > 0 || !everyone.length) && !shown.some((m) => previous.has(m.id));
        }, 1500, 50);
      }
    }
  }

  // DMs go where they were first read: after the newest message at the time.
  _withDirect(everyone) {
    if (!this._direct || !this._direct.size) return everyone;
    const kept = [...this._direct.values()];
    const shown = new Set(everyone.map((m) => m.id));
    const out = kept.filter((k) => !shown.has(k.after)).map((k) => k.msg);
    for (const m of everyone) out.push(m, ...kept.filter((k) => k.after === m.id).map((k) => k.msg));
    return out;
  }

  // Make sure the next message goes to the whole meeting. In the newer client
  // that means going back to the Everyone tab if a DM was left open.
  async _addressEveryone() {
    const d = this.doc();
    const to = d.querySelector(ZOOM.chat.receiverButton);
    if (to) {
      if (lower(to.textContent).includes(ZOOM.chat.receiverEveryone.toLowerCase())) return true;
      console.warn('[zoom] chat recipient is not the whole meeting:', JSON.stringify(norm(to.textContent)), '— not sending');
      return false;
    }
    if (!d.querySelector(ZOOM.chat.conversationTabs)) return true; // no picker in this meeting
    const selected = () => {
      const tab = d.querySelector(ZOOM.chat.everyoneTab);
      return !!tab && tab.getAttribute('aria-pressed') === 'true';
    };
    if (selected()) return true;
    const tab = d.querySelector(ZOOM.chat.everyoneTab);
    if (tab) tab.click();
    if (tab && await waitFor(selected, 1500)) return true;
    console.warn('[zoom] chat is not addressed to Everyone — not sending');
    return false;
  }

  // The Lexical editor (2026-12-21) drops line breaks from insertText, joining the
  // words on either side; a paste keeps them. False = not needed or not taken.
  async _pasteLines(editor, text) {
    if (!/\n/.test(text) || !editor.matches(ZOOM.chat.lexicalEditor)) return false;
    const data = new DataTransfer();
    data.setData('text/plain', text);
    editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    return !!(await waitFor(() => norm(editor.textContent), 1000, 50));
  }

  // Enter sends (no send button). Refuses to send unless the recipient is the
  // whole meeting, so a stale DM selection can't leak a message to one person.
  async sendChat(text) { return this._chatTurn(() => this._sendChat(text)); }
  async _sendChat(text) {
    if (!(await this._ensureChatOpen())) return false;
    const d = this.doc();
    this._noteOpenDirect();
    if (!(await this._addressEveryone())) return false;
    const editor = d.querySelector(ZOOM.chat.editor);
    editor.focus();
    const ok = (await this._pasteLines(editor, text)) || d.execCommand('insertText', false, text);
    if (!ok) {
      editor.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: text, bubbles: true, cancelable: true }));
    }
    // The send button enables a moment after the text lands.
    await delay(100);
    const send = await waitFor(() => {
      const b = d.querySelector(ZOOM.chat.sendButton);
      return b && !b.disabled && !b.classList.contains(ZOOM.chat.sendDisabledClass) ? b : null;
    }, 1000);
    if (this._awayFromEveryone()) {
      console.warn('[zoom] a direct message was opened while writing to Everyone — not sending');
      return false;
    }
    if (send) {
      send.click();
    } else {
      const enter = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
      editor.dispatchEvent(new KeyboardEvent('keydown', enter));
      editor.dispatchEvent(new KeyboardEvent('keyup', enter));
    }
    // Confirm: the editor clears on a successful send.
    if (await waitFor(() => !norm(editor.textContent), 2000)) return true;
    console.warn('[zoom] the chat message is still in the box after sending');
    return false;
  }

  // --- Roster --------------------------------------------------------------
  // Read from the participants pane (open it if needed). Virtualized: a long
  // roster only shows its visible rows. `speaking` comes from the row's
  // speaking icon (ZOOM.people.speakingIcon), never for the bot's own row: we
  // know when we speak, and its TTS lights its own row.
  async openParticipants() {
    const d = this.doc();
    // Rows count as open too: the list's own id has changed before.
    const open = () => d.querySelector(ZOOM.people.list) || d.querySelector(ZOOM.people.item);
    if (open()) return true;
    const b = d.querySelector(ZOOM.people.button);
    if (!b) { console.warn('[zoom] participants button not found;', this._found()); return false; }
    b.click();
    if (await waitFor(open, 3000)) return true;
    console.warn('[zoom] clicked Participants but found no list;', this._found());
    return false;
  }
  getParticipants() {
    const out = [];
    for (const li of this.doc().querySelectorAll(ZOOM.people.item)) {
      const p = ZOOM.parseParticipantAria(li.getAttribute('aria-label'));
      if (p) {
        const speaking = !p.isSelf && !!li.querySelector(ZOOM.people.speakingIcon);
        out.push({ name: p.name, isSelf: p.isSelf, isHost: p.isHost, audioMuted: p.audioMuted, videoOn: p.videoOn, speaking });
      }
    }
    return out;
  }
  // Count from the people button: its aria ("…list pane,3 particpants"), or its
  // text ("3Participants") when the pane is open. Unlike getParticipants(), it
  // works with the pane closed.
  participantCount() {
    const d = this.doc();
    const b = d.querySelector(ZOOM.people.button) || d.querySelector(ZOOM.people.countButton);
    const m = b && ((b.getAttribute('aria-label') || '').match(ZOOM.people.buttonCountRe) || norm(b.textContent).match(ZOOM.people.buttonCountRe));
    return m ? Number(m[1]) : null;
  }

  // --- No Zoom analog ------------------------------------------------------
  async setStudioSound(/* enabled */) { return true; }
  async setCaptionLanguage(/* language */) {
    return { ok: false, error: 'Caption language is not wired for Zoom yet' };
  }
  speak(payload) {
    // The media core plays it through the bot's virtual mic, in this same page.
    window.postMessage({ __botsInCalls: true, __fromExtension: true, action: CALL_COMMANDS.ACTIONS.playTts, payload }, '*');
  }
}

module.exports = { ZoomProvider, meetingDoc };
