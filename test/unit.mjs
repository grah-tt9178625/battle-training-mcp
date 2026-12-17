// Offline unit test against recorded live-API fixtures (2026-12-17).
import { readFileSync } from 'node:fs';
import { analyzeLosses, botSummary } from '../src/index.js';

const bot = JSON.parse(readFileSync(new URL('./fixtures-bot.json', import.meta.url)));
const matchesRaw = JSON.parse(readFileSync(new URL('./fixtures-matches.json', import.meta.url)));
const matches = Array.isArray(matchesRaw) ? matchesRaw : matchesRaw.matches;

console.log('botSummary:', JSON.stringify(botSummary(bot), null, 2));
const report = analyzeLosses(matches, 'nailong-armor');
console.log('analyzeLosses:', JSON.stringify(report, null, 2));
if (!report.setsAnalyzed || report.hillLockedShareOfLosses === null) {
  console.error('FAIL: analysis produced no sets');
  process.exit(1);
}
console.log('PASS');
