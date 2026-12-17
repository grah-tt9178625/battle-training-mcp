// Smoke test: spawn the server, run initialize + tools/list, then call
// get_bot and analyze_losses against the live public API for nailong-armor.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const proc = spawn('node', ['src/index.js'], { stdio: ['pipe', 'pipe', 'inherit'] });
const rl = createInterface({ input: proc.stdout });
const pending = new Map();
let nextId = 1;

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
});

function call(method, params) {
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

const init = await call('initialize', { protocolVersion: '2024-11-05' });
console.log('server:', init.result.serverInfo);

const list = await call('tools/list', {});
console.log('tools:', list.result.tools.map((t) => t.name).join(', '));

const bot = await call('tools/call', { name: 'get_bot', arguments: { name: 'nailong-armor' } });
console.log('get_bot:', bot.result.content[0].text);

const losses = await call('tools/call', { name: 'analyze_losses', arguments: { bot: 'nailong-armor', limit: 100 } });
console.log('analyze_losses:', losses.result.content[0].text);

proc.kill();
