// A test fleet must be able to run beside the real app. The REAL MCP server is
// given a decoy real app (a directory plus a bot) and a pinned test bot, and
// must never drive the decoy when VIBECONF_PORT_RANGE limits it to the test bot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MCP_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'mcp-server');
const SDK = path.join(MCP_DIR, 'node_modules', '@modelcontextprotocol', 'sdk', 'dist/esm/client');

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve({ port: s.address().port, close: () => { s.closeAllConnections(); s.close(); } }));
  });
}

// A bot that records every write. `frozen` stalls its status reads, the way the
// app did while it generated ack phrases on its main thread.
async function fakeBot({ name, profile, frozen = false }) {
  const writes = [];
  const bot = await listen((req, res) => {
    const json = (body) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method !== 'GET') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => { writes.push(`${req.url} ${body}`); json({ success: true, results: { join: { ok: true } } }); });
      return;
    }
    const reply = () => json({ success: true, roomId: null,
      status: { callStatus: 'idle', localProfile: profile, configuredBotName: name } });
    if (frozen) setTimeout(reply, 1500); else reply();
  });
  return { ...bot, writes };
}

async function joinAsAlice({ frozen, limited }) {
  const { Client } = await import(path.join(SDK, 'index.js'));
  const { StdioClientTransport } = await import(path.join(SDK, 'stdio.js'));
  const real = await fakeBot({ name: 'Jimmy', profile: null });
  const mine = await fakeBot({ name: 'Alice', profile: 'test-meet-guest-1', frozen });
  // The directory probes live, so a frozen bot is missing from it.
  const row = (port, profile, botName) => ({ port, profile, botName, configuredBotName: botName, callStatus: 'idle' });
  const directory = await listen((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, instances: [row(real.port, 'default', 'Jimmy'),
      ...(frozen ? [] : [row(mine.port, 'test-meet-guest-1', 'Alice')])] }));
  });
  const env = { ...process.env,
    VIBECONF_BASE_URL: `http://127.0.0.1:${mine.port}`,
    VIBECONF_SUPERVISOR_URL: `http://127.0.0.1:${directory.port}`,
    VIBECONF_BOT_NAME: 'Alice', VIBECONF_ROOM_ID: '' };
  delete env.VIBECONF_PORT_RANGE;
  if (limited) env.VIBECONF_PORT_RANGE = `${mine.port}-${mine.port}`;
  const client = new Client({ name: 'isolation-test', version: '0' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: [path.join(MCP_DIR, 'server.js')], cwd: MCP_DIR, env, stderr: 'ignore' }));
    await client.callTool({ name: 'join_call', arguments: { room_id: 'zzz-yyyy-xxx', bot_name: 'Alice' } });
    await client.callTool({ name: 'leave_call', arguments: {} });
    return { real: real.writes, mine: mine.writes };
  } finally {
    await client.close().catch(() => {});
    for (const s of [real, mine, directory]) s.close();
  }
}

test('limited to the test bot, a join never reaches the real app, even while the test bot is frozen', async () => {
  for (const frozen of [true, false]) {
    const { real, mine } = await joinAsAlice({ frozen, limited: true });
    assert.deepEqual(real, [], `the real app was driven (frozen=${frozen})`);
    assert.ok(mine.some((w) => w.includes('zzz-yyyy-xxx')), `the test bot got the join (frozen=${frozen})`);
  }
});

test('with no limit the directory still routes, which is what people rely on', async () => {
  // Also proves the decoy is reachable, so the test above cannot pass vacuously.
  const { real } = await joinAsAlice({ frozen: true, limited: false });
  assert.ok(real.some((w) => w.includes('zzz-yyyy-xxx')), 'the sole listed bot takes the join');
});
