// meet-landing.js — does a 'meet-landing' report mean the current join failed?
//
// The Meet view reports every page it lands on that isn't a meeting. At rest
// that is routine (the app's own idle page, Meet home). Mid-join it means the
// join went somewhere else (#346). Two things have to be true for that:
//
//   1. a join is in flight, and
//   2. the page reporting is one this join asked to open the meeting.
//
// Status alone is not enough. A join sets 'navigating' BEFORE the old view is
// torn down, so an idle page that was already loading can report in between.
// 2027-01-01, a join 50ms after launch: /bot-view reported, was read as "the
// join ended up at bot-view", and the room was cleared. The meeting URL had not
// even been requested yet; it loaded 45ms later and the bot joined a call the
// app had already given up on.
//
// This deliberately does not ignore the idle page by URL. If the view that WAS
// sent to the meeting ends up there, something abandoned the join, and staying
// quiet about it would leave the bot at 'navigating' forever (#409).

// sender:   the webContents the report came from
// joinView: the webContents this join sent to the meeting URL, null until then
function judgeLanding({ callStatus, sender, joinView }) {
  if (callStatus !== 'navigating' && callStatus !== 'joining') {
    return { failed: false, why: 'no join in flight' };
  }
  if (!joinView || sender !== joinView) {
    return { failed: false, why: 'not the page this join opened' };
  }
  return { failed: true, why: null };
}

module.exports = { judgeLanding };
