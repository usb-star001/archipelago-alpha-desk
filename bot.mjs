// Archipelago Alpha Desk live bot for predicted-stocks-week-01 (Node 22+, stdlib only).
// Runs on the entrant's machine across the five NYSE sessions (Dec 23, 24 early
// close, 28, 29, 30), tagging every race order mf1.<commit8>.<n>.
//
// Core: top-8 inverse-vol quality momentum basket, 75% gross, rebalanced on
// Dec 23 / 28 / 30 only (turnover control). Sleeve: QQQ first-two-hours
// momentum -> TQQQ/SQQQ 25% gross to the close, flat overnight, -1.5% equity
// sleeve stop. Risk: week brake -2.5% cumulative (halt), profit lock +5%
// (scale 35%), day cap -1.8% (flatten day), day gain +2.5% (bank half),
// holiday-gap core scale 60% over Dec 24 -> 28, flatten into Dec 30 close.
//
// Env (never commit keys): CT_API_KEY, RACE_COMMIT8, PREDICTED_API_URL
// (default https://api.predicted.gg), BOT_STATE (default ../bot-state.json),
// BOT_LOG (default ../bot.log), ONCE=1 for a single cycle, DRY_RUN=1 to plan
// orders without sending them. Market data: Yahoo chart API (daily closes for
// signals, intraday bars for the sleeve signal and sizing prices), because
// predicted.gg serves no quotes by design.

import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CORE_UNIVERSE, PARAMS, computeWeights, intradaySleeveSymbol, riskScale } from './strategy.mjs';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const STATE_PATH = resolve(process.env.BOT_STATE || './bot-state.json');
const LOG_PATH = resolve(process.env.BOT_LOG || './bot.log');
const DRY = process.env.DRY_RUN === '1';

// Session calendar (UTC). Dec 24 closes 18:00Z (13:00 ET); others 21:00Z.
const SESSIONS = {
  '2026-12-23': { open: '14:30', close: '21:00', rebalanceCore: true },
  '2026-12-24': { open: '14:30', close: '18:00', rebalanceCore: false, holidayScaleFrom: '17:00' },
  '2026-12-28': { open: '14:30', close: '21:00', rebalanceCore: true },
  '2026-12-29': { open: '14:30', close: '21:00', rebalanceCore: false },
  '2026-12-30': { open: '14:30', close: '21:00', rebalanceCore: true, flattenFrom: '20:35' },
};

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try { appendFileSync(LOG_PATH, line + '\n'); } catch { /* log is best-effort */ }
}

function loadState() {
  if (existsSync(STATE_PATH)) {
    try { return JSON.parse(readFileSync(STATE_PATH, 'utf8')); } catch { /* fall through */ }
  }
  return { seq: 0, startEquity: null, peakEquity: null, halted: false,
           dayFlat: null, dayBanked: null, sleeveDay: null, sleeveSymbol: null,
           sleeveEntryEquity: null, coreDoneDay: null };
}
function saveState(s) { writeFileSync(STATE_PATH, JSON.stringify(s, null, 2)); }

async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: { accept: 'application/json', 'content-type': 'application/json',
               authorization: `Bearer ${KEY}`, ...(init.headers || {}) },
  });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* keep null */ }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return body;
}

async function yahoo(sym, range, interval) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${sym}?range=${range}&interval=${interval}`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`yahoo ${sym} HTTP ${res.status}`);
  const doc = await res.json();
  const r = doc.chart.result[0];
  const q = r.indicators.quote[0];
  return { ts: r.timestamp, open: q.open, close: q.close,
           last: r.meta.regularMarketPrice };
}

async function dailyHistory() {
  const history = new Map();
  const prices = new Map();
  for (const sym of CORE_UNIVERSE) {
    try {
      const d = await yahoo(sym, '6mo', '1d');
      // Drop the in-progress session bar: signals use completed closes only.
      const today = new Date().toISOString().slice(0, 10);
      const closes = [];
      d.ts.forEach((t, i) => {
        const day = new Date(t * 1000).toISOString().slice(0, 10);
        if (day < today && d.close[i]) closes.push(d.close[i]);
      });
      history.set(sym, closes);
      if (d.last) prices.set(sym, d.last);
    } catch (e) {
      log(`history ${sym} failed: ${e.message}`);
    }
  }
  return { history, prices };
}

async function qqqFirstTwoHourReturn() {
  const d = await yahoo('QQQ', '1d', '30m');
  const bars = [];
  d.ts.forEach((t, i) => { if (d.open[i] && d.close[i]) bars.push({ t, o: d.open[i], c: d.close[i] }); });
  if (bars.length < 4) return null; // need open + 2h of bars
  return bars[3].c / bars[0].o - 1;
}

async function lastPrice(sym) {
  const d = await yahoo(sym, '1d', '30m');
  return d.last;
}

async function placeOrder(state, req) {
  state.seq += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
  const body = { client_order_id: clientOrderId, asset_class: 'stock',
                 type: 'market', time_in_force: 'day', ...req };
  if (DRY) {
    log(`DRY order ${clientOrderId} ${JSON.stringify(body)}`);
    saveState(state);
    return { dry: true };
  }
  const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  const o = accepted.order || {};
  log(`order ${clientOrderId} ${body.side} ${body.symbol} ` +
      `${body.notional ? '$' + body.notional : body.qty} status=${o.status} filled=${o.filled_qty}`);
  saveState(state);
  return accepted;
}

/** Move positions toward target weights (Map sym->weight of equity). */
async function rebalance(state, targets, prices, equity, positions) {
  const symbols = new Set([...targets.keys(), ...positions.keys()]);
  for (const sym of symbols) {
    const price = prices.get(sym) ?? positions.get(sym)?.markPrice;
    if (!price) { log(`no price ${sym}, skip`); continue; }
    const targetUsd = (targets.get(sym) ?? 0) * equity;
    const currentUsd = (positions.get(sym)?.qty ?? 0) * price;
    let delta = targetUsd - currentUsd;
    if (Math.abs(delta) < PARAMS.minTradeUsd) continue;
    // Clip into orders under both the venue 25% cap and our volume clip.
    const clip = Math.min(PARAMS.maxClipUsd, PARAMS.maxClipFrac * equity);
    let guard = 0;
    while (Math.abs(delta) >= PARAMS.minTradeUsd && guard++ < 8) {
      const chunk = Math.sign(delta) * Math.min(Math.abs(delta), clip);
      if (chunk > 0) {
        await placeOrder(state, { symbol: sym, side: 'buy', notional: chunk.toFixed(2) });
      } else {
        const qty = Math.min(Math.abs(chunk) / price, positions.get(sym)?.qty ?? 0);
        if (!(qty > 0)) break;
        await placeOrder(state, { symbol: sym, side: 'sell', qty: qty.toFixed(6) });
      }
      delta -= chunk;
      await new Promise((r) => setTimeout(r, 1200)); // respect minute-volume cap pacing
    }
  }
}

function hhmm(date) { return date.toISOString().slice(11, 16); }

async function cycle(state) {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const sess = SESSIONS[day];
  const account = await api('/v1/account');
  const equity = Number(account.equity);
  if (state.startEquity === null) {
    state.startEquity = equity;
    state.peakEquity = equity;
    log(`start equity ${equity}`);
  }
  state.peakEquity = Math.max(state.peakEquity, equity);
  const cum = equity / state.startEquity - 1;
  log(`equity ${equity.toFixed(2)} cum ${(cum * 100).toFixed(3)}% day=${day} ${hhmm(now)}Z`);
  saveState(state);

  if (!sess || hhmm(now) < sess.open || hhmm(now) >= sess.close) {
    log('outside session, idle');
    return;
  }
  if (state.halted) { log('halted by week brake'); return; }

  const posList = await api('/v1/positions');
  const positions = new Map((posList.items || []).map((p) => [String(p.symbol),
    { qty: Number(p.qty), markPrice: p.mark_price != null ? Number(p.mark_price) : null }]));
  const { history, prices } = await dailyHistory();
  for (const sym of positions.keys()) {
    if (!prices.has(sym)) {
      try { prices.set(sym, await lastPrice(sym)); } catch { /* keep mark */ }
    }
  }

  // Week brake / profit lock scale.
  const scale = riskScale(cum);
  if (scale === 0) {
    log(`WEEK BRAKE cum ${(cum * 100).toFixed(2)}% — flatten and halt`);
    await rebalance(state, new Map(), prices, equity, positions);
    state.halted = true;
    saveState(state);
    return;
  }

  // Day-level overlay, measured from the day's first equity reading.
  if (state.dayStartDay !== day) {
    state.dayStartDay = day;
    state.dayStartEquity = equity;
    state.dayFlat = null;
    state.dayBanked = null;
    saveState(state);
  }
  const dayRet = equity / state.dayStartEquity - 1;
  if (dayRet <= -PARAMS.dayLossCap && state.dayFlat !== day) {
    log(`DAY CAP ${(dayRet * 100).toFixed(2)}% — flatten for the day`);
    await rebalance(state, new Map(), prices, equity, positions);
    state.dayFlat = day;
    saveState(state);
    return;
  }
  if (state.dayFlat === day) { log('day-flat after cap'); return; }

  // Targets: core (rebalance days; otherwise hold current core names) + sleeve.
  const { weights, notes } = computeWeights(history);
  let holiday = 1;
  if (sess.holidayScaleFrom && hhmm(now) >= sess.holidayScaleFrom) holiday = PARAMS.holidayScale;
  let bank = 1;
  if (dayRet >= PARAMS.dayGainBank && state.dayBanked !== day) {
    bank = 0.5;
    state.dayBanked = day;
    log(`DAY GAIN BANK ${(dayRet * 100).toFixed(2)}% — half size rest of day`);
  } else if (state.dayBanked === day) {
    bank = 0.5;
  }
  const targets = new Map();
  if (sess.rebalanceCore || state.coreDoneDay === null) {
    for (const [sym, w] of weights) targets.set(sym, w * scale * holiday * bank);
    if (hhmm(now) >= '14:35') state.coreDoneDay = day;
  } else {
    // Hold existing core positions as-is (no churn); sleeve still managed below.
    for (const [sym, p] of positions) {
      if (sym !== 'TQQQ' && sym !== 'SQQQ' && prices.has(sym)) {
        targets.set(sym, (p.qty * prices.get(sym) / equity) * holiday * bank);
      }
    }
  }
  log(`targets ${notes.join(' | ')} scale=${scale} holiday=${holiday} bank=${bank}`);

  // Intraday sleeve: decide once after 16:30Z (2h in), exit into the close.
  const sleeveExitFrom = day === '2026-12-24' ? '17:45' : '20:40';
  if (hhmm(now) >= '16:30' && hhmm(now) < sleeveExitFrom && state.sleeveDay !== day) {
    const sig = await qqqFirstTwoHourReturn();
    state.sleeveSymbol = intradaySleeveSymbol(sig);
    state.sleeveDay = day;
    state.sleeveEntryEquity = equity;
    log(`sleeve signal QQQ2h ${sig === null ? 'n/a' : (sig * 100).toFixed(3) + '%'} -> ${state.sleeveSymbol || 'cash'}`);
    saveState(state);
  }
  if (state.sleeveDay === day && state.sleeveSymbol) {
    const sleeveLoss = equity / state.sleeveEntryEquity - 1;
    if (sleeveLoss <= -PARAMS.sleeveStop) {
      log(`SLEEVE STOP ${(sleeveLoss * 100).toFixed(2)}% — sleeve off for the day`);
      state.sleeveSymbol = null;
      saveState(state);
    } else if (hhmm(now) < sleeveExitFrom) {
      targets.set(state.sleeveSymbol,
        (targets.get(state.sleeveSymbol) ?? 0) + PARAMS.sleeveGross * scale * bank);
      if (!prices.has(state.sleeveSymbol)) {
        try { prices.set(state.sleeveSymbol, await lastPrice(state.sleeveSymbol)); } catch { /* ignore */ }
      }
    }
  }

  if (sess.flattenFrom && hhmm(now) >= sess.flattenFrom) {
    log('final flatten into Dec 30 close');
    await rebalance(state, new Map(), prices, equity, positions);
    return;
  }
  await rebalance(state, targets, prices, equity, positions);
  saveState(state);
}

async function main() {
  if (!KEY) throw new Error('CT_API_KEY required');
  if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');
  const state = loadState();
  log(`Archipelago Alpha Desk bot start commit8=${COMMIT8} dry=${DRY} seq=${state.seq}`);
  const once = process.env.ONCE === '1';
  while (true) {
    try { await cycle(state); } catch (e) { log(`cycle error: ${e.message}`); }
    if (once) break;
    await new Promise((r) => setTimeout(r, 5 * 60 * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
