// share-permissions.js: a website on the shared screen gets no microphone,
// camera or screen capture.
//
// The share window uses the same browser session as the call view, and that
// session grants those without asking, because the call needs them. But the
// share window can show any website, so without this check each one could
// listen in without the owner seeing a prompt.
const MEDIA = ['media', 'microphone', 'camera', 'display-capture'];
const sharePages = new WeakSet(); // the share window's pages, popups included

function markSharePage(win) {
  sharePages.add(win.webContents);
  win.webContents.on('did-create-window', (child) => markSharePage(child));
}

// For Electron's permission request and check handlers alike. `webContents` can
// be null in a check (Electron does that for some frames); the call relies on
// those passing, as before.
function mayUseMedia(webContents, permission) {
  return MEDIA.includes(permission) && !(webContents && sharePages.has(webContents));
}

module.exports = { markSharePage, mayUseMedia };
