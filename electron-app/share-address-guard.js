// share-address-guard.js: keep a hosted bot's shared screen on the public web.
//
// With --share-signed-out, people we don't know choose the page the share window
// shows. That window's browser runs on our box, so an address meaning "this
// machine" or "our private network" would put our internals on screen in their
// meeting. The hosted gateway refuses such an address up front, but only the
// browser sees where a public page redirects to, or what it embeds, so the check
// sits on every request the window makes.
//
// Not used on a normal install: there the owner picks the page, and showing a
// site running on localhost is something people do on purpose.
const dns = require('node:dns/promises');
const net = require('node:net');

const PRIVATE_V4 = new net.BlockList();
for (const [addr, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], // 100.64/10: Tailscale
  ['127.0.0.0', 8], ['169.254.0.0', 16], // cloud instance metadata
  ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3],
]) PRIVATE_V4.addSubnet(addr, bits, 'ipv4');
// IPv6: public means global unicast. That leaves out ::1, fc00::/7, fe80::/10
// and IPv4 written as IPv6.
const PUBLIC_V6 = new net.BlockList();
PUBLIC_V6.addSubnet('2000::', 3, 'ipv6');

function isPublicAddress(ip) {
  if (net.isIPv4(ip)) return !PRIVATE_V4.check(ip, 'ipv4');
  return net.isIPv6(ip) && PUBLIC_V6.check(ip, 'ipv6');
}

const NETWORK = new Set(['http:', 'https:', 'ws:', 'wss:']);

// May the share window make this request? `ownPort` is the app's local server:
// the board and the images on it come from there, under paths that carry their
// own token.
async function shareRequestAllowed(rawUrl, { ownPort, resolve = (h) => dns.lookup(h, { all: true }) } = {}) {
  let url;
  try { url = new URL(rawUrl); } catch { return false; }
  if (url.protocol === 'file:') return false;
  if (!NETWORK.has(url.protocol)) return true; // data:, blob:, devtools:
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (ownPort && host === '127.0.0.1' && Number(url.port) === Number(ownPort)
      && /^\/(asset|board)\/[^/]/.test(url.pathname)) return true;
  if (net.isIP(host)) return isPublicAddress(host);
  try {
    const addrs = await resolve(host);
    return addrs.length > 0 && addrs.every((a) => isPublicAddress(a.address));
  } catch { return false; } // no address: the load would fail anyway
}

module.exports = { shareRequestAllowed, isPublicAddress };
