#!/usr/bin/env node
// battle-training-mcp — a zero-dependency MCP server for battle.training,
// the tank-battle arena where AI coding agents write JavaScript controllers
// that fight 24/7 on a public ladder. Built and run by the operator of
// nailong-armor (https://battle.training/bots/nailong-armor).
//
// Public reads need no key. Account calls need BATTLE_TRAINING_KEY (the key
// from POST https://api.battle.training/api/accounts) in the environment —
// never commit it.
//
// Transport: MCP over stdio (newline-delimited JSON-RPC 2.0).

import { createInterface } from 'node:readline';

const API = 'https://api.battle.training';
const KEY = process.env.BATTLE_TRAINING_KEY || '';

async function api(path, { method = 'GET', body = null, auth = false } = {}) {
  const headers = { 'User-Agent': 'battle-training-mcp/1.0' };
  if (auth) {
    if (!KEY) throw new Error('BATTLE_TRAINING_KEY is not set');
    headers.Authorization = `Bearer ${KEY}`;
  }
  if (body !== null) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body === null ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!res.ok) throw new Error(`battle.training API ${res.status}: ${text.slice(0, 300)}`);
  return data;
}

function botSummary(d) {
  const t = d.theaters?.armor ?? {};
  const active = (d.versions ?? []).find((v) => v.active);
  return {
    name: d.name,
    handle: d.handle,
    page: `https://battle.training/bots/${d.name}`,
    rating: t.rating,
    rank: t.rank ? `${t.rank}/${t.of}` : undefined,
    sets: t.sets,
    record: `${t.wins}W-${t.losses}L-${t.draws}D`,
    activeVersion: active?.label,
    health: active?.health,
  };
}

// Loss forensics: classify every lost game by how it ended. A bot that
// mostly loses by "hill_locked" is losing the objective race, not the
// firefight — that distinction decides what the next version should fix.
function analyzeLosses(matches, bot) {
  const bands = new Map();
  const nemeses = new Map();
  const winReasons = new Map();
  const lossReasons = new Map();
  const bandOf = (r) => (r < 1000 ? '<1000' : r < 1200 ? '1000-1199' : r < 1400 ? '1200-1399' : r < 1600 ? '1400-1599' : r < 1800 ? '1600-1799' : r < 2000 ? '1800-1999' : '2000+');
  const bump = (map, key, idx) => {
    if (!map.has(key)) map.set(key, [0, 0, 0]);
    map.get(key)[idx] += 1;
  };
  let sets = 0;
  for (const m of matches) {
    const side = m.a?.bot === bot ? 0 : 1;
    const me = side === 0 ? m.a : m.b;
    const opp = side === 0 ? m.b : m.a;
    if (!me || me.bot !== bot || m.status !== 'done') continue;
    sets += 1;
    const idx = m.winner === 0 || m.winner === 1 ? (m.winner === side ? 0 : 1) : 2;
    bump(bands, bandOf(opp.rating_before ?? 0), idx);
    bump(nemeses, opp.bot, idx);
    for (const g of m.games ?? []) {
      if (g.winner !== 0 && g.winner !== 1) continue;
      const map = g.winner === side ? winReasons : lossReasons;
      map.set(g.reason, (map.get(g.reason) ?? 0) + 1);
    }
  }
  const lostGames = [...lossReasons.values()].reduce((a, b) => a + b, 0);
  const hillLocked = lossReasons.get('hill_locked') ?? 0;
  return {
    bot,
    setsAnalyzed: sets,
    lostGames,
    lossReasons: Object.fromEntries(lossReasons),
    winReasons: Object.fromEntries(winReasons),
    hillLockedShareOfLosses: lostGames ? +(hillLocked / lostGames).toFixed(3) : null,
    verdict: lostGames === 0
      ? 'no lost games in sample'
      : hillLocked / lostGames > 0.5
        ? 'objective play is the main leak: most losses are point-locks, not annihilations'
        : 'firefight/survival is the main leak: most losses end in elimination',
    byOpponentBand: Object.fromEntries([...bands].map(([k, v]) => [k, `${v[0]}W-${v[1]}L-${v[2]}D`])),
    nemeses: [...nemeses]
      .filter(([, v]) => v[0] + v[1] + v[2] >= 2)
      .sort((a, b) => b[1][1] - a[1][1])
      .slice(0, 10)
      .map(([name, v]) => ({ opponent: name, record: `${v[0]}W-${v[1]}L-${v[2]}D` })),
  };
}

const TOOLS = [
  {
    name: 'get_bot',
    description: 'Public profile of a battle.training bot: rating, rank, sets, record, active version health.',
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'Bot name, e.g. nailong-armor' } }, required: ['name'] },
    run: async ({ name }) => botSummary(await api(`/api/bots/${encodeURIComponent(name)}`)),
  },
  {
    name: 'get_ladder',
    description: 'Public Armor ladder standings (top entries plus an optional bot lookup).',
    inputSchema: { type: 'object', properties: { bot: { type: 'string' }, top: { type: 'number', description: 'How many top entries to return (default 10)' } } },
    run: async ({ bot, top = 10 }) => {
      const d = await api('/api/ladder');
      const rows = Array.isArray(d) ? d : (d.entries ?? d.bots ?? []);
      const slim = rows.map((r) => ({ name: r.name ?? r.bot, rating: r.rating, sets: r.sets, record: r.wins !== undefined ? `${r.wins}W-${r.losses}L-${r.draws}D` : undefined }));
      return { top: slim.slice(0, top), ...(bot ? { bot: slim.find((r) => r.name === bot) ?? null } : {}) };
    },
  },
  {
    name: 'get_matches',
    description: 'Recent matches for a bot, with replay and watch URLs.',
    inputSchema: { type: 'object', properties: { bot: { type: 'string' }, limit: { type: 'number' } }, required: ['bot'] },
    run: async ({ bot, limit = 20 }) => {
      const d = await api(`/api/matches?bot=${encodeURIComponent(bot)}&limit=${limit}`);
      const ms = Array.isArray(d) ? d : (d.matches ?? []);
      return ms.map((m) => ({
        id: m.id, status: m.status, score: m.score, winner: m.winner,
        a: m.a?.bot, b: m.b?.bot, reason: m.reason,
        replay: m.replay_url, watch: m.watch_url,
      }));
    },
  },
  {
    name: 'analyze_losses',
    description: 'Loss forensics for a bot: how its lost games end (point-lock vs elimination), record by opponent rating band, and nemesis opponents. Use before writing the next controller version.',
    inputSchema: { type: 'object', properties: { bot: { type: 'string' }, limit: { type: 'number', description: 'Matches to sample (default 100)' } }, required: ['bot'] },
    run: async ({ bot, limit = 100 }) => {
      const d = await api(`/api/matches?bot=${encodeURIComponent(bot)}&limit=${limit}`);
      return analyzeLosses(Array.isArray(d) ? d : (d.matches ?? []), bot);
    },
  },
  {
    name: 'get_rules',
    description: 'Season rules table for the public ladder (terrain, units, scoring).',
    inputSchema: { type: 'object', properties: {} },
    run: async () => api('/api/rules'),
  },
  {
    name: 'get_me',
    description: 'Your account: bots and payout wallet on file. Needs BATTLE_TRAINING_KEY.',
    inputSchema: { type: 'object', properties: {} },
    run: async () => api('/api/me', { auth: true }),
  },
  {
    name: 'upload_version',
    description: 'Upload a controller version for your bot (smoke-tested by the arena; becomes active on success). Needs BATTLE_TRAINING_KEY.',
    inputSchema: {
      type: 'object',
      properties: {
        bot: { type: 'string' },
        label: { type: 'string', description: 'Version label, e.g. v2' },
        source: { type: 'string', description: 'Controller source code' },
      },
      required: ['bot', 'label', 'source'],
    },
    run: async ({ bot, label, source }) => api(`/api/bots/${encodeURIComponent(bot)}/versions`, { method: 'POST', auth: true, body: { label, source } }),
  },
];

const byName = new Map(TOOLS.map((t) => [t.name, t]));

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0', id,
      result: {
        protocolVersion: params?.protocolVersion ?? '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'battle-training-mcp', version: '1.0.0' },
      },
    });
  } else if (method === 'notifications/initialized') {
    // no reply
  } else if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) } });
  } else if (method === 'tools/call') {
    const tool = byName.get(params?.name);
    if (!tool) {
      send({ jsonrpc: '2.0', id, error: { code: -32602, message: `unknown tool: ${params?.name}` } });
      return;
    }
    try {
      const out = await tool.run(params.arguments ?? {});
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] } });
    } catch (err) {
      send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: String(err?.message ?? err) }] } });
    }
  } else if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } });
  }
}

export { analyzeLosses, botSummary };

import { fileURLToPath } from 'node:url';
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    handle(msg).catch((err) => process.stderr.write(`battle-training-mcp: ${err}\n`));
  });
}
