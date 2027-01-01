// hosted-polly.js — what the site's answer to "does this account have hosted
// Amazon voices?" means for the voices the app already has.
//
// Only the site can say no. A request that never got an answer (Wi-Fi changing,
// waking from sleep, the site restarting) says nothing about the account, so it
// keeps what was known and asks again soon. It used to count as a no until the
// next check 6 hours later: on 2027-01-01 one ERR_NETWORK_CHANGED left a bot
// speaking in the Mac voice, with errors about a missing AWS sign-in.

const RETRY_MS = 60 * 1000;

// r:       websiteRequest's answer, { status, json }; status 0 = no answer
// current: what tts.hostedPolly is now (the last usage answer, or null)
// Returns { hosted, retry }.
function readHostedPolly(r, current = null) {
  const status = r?.status || 0;
  if (status === 0 || status === 408 || status === 429 || status >= 500) return { hosted: current, retry: true };
  const u = status === 200 ? r.json : null;
  const available = !!(u && Array.isArray(u.voices) && u.spentMicros < u.limitMicros);
  return { hosted: available ? u : null, retry: false };
}

module.exports = { readHostedPolly, RETRY_MS };
