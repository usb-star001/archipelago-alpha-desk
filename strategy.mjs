// Archipelago Alpha Desk strategy — fresh-authored for predicted-stocks-week-01.
//
// Design (from the in-session backtest, see README): a vol-adjusted quality
// momentum core (top-8 of a 37-name liquid universe, inverse-vol weights,
// 75% gross, quality filter above own SMA50) plus an intraday momentum
// sleeve (QQQ first-two-hours signal -> TQQQ/SQQQ at 25% gross to the close,
// flat overnight). Risk overlay sized for MPPM(gamma=10): wide week brake,
// profit-lock scale-down, and a holiday-gap scale-down, because gamma=10
// punishes one bad daily split far more than it rewards one good one.
// Tight intraday stops tested badly (exit-and-miss-recovery), so the day
// cap is wide. Cash is the default whenever no name passes the filters.

export const CORE_UNIVERSE = [
  'SPY', 'QQQ', 'IWM', 'DIA', 'AAPL', 'MSFT', 'NVDA', 'AMZN', 'META', 'GOOGL',
  'AVGO', 'AMD', 'TSLA', 'PLTR', 'MU', 'ARM', 'APP', 'ANET', 'MRVL', 'CRDO',
  'ALAB', 'LITE', 'COHR', 'WDC', 'STX', 'HOOD', 'CRCL', 'NBIS', 'IREN', 'RKLB',
  'ASTS', 'OKLO', 'VST', 'GEV', 'BE', 'GLD', 'TLT',
];
export const LEVERED_LONG = [
  'TQQQ', 'SOXL', 'UPRO', 'MSTU', 'NVDL', 'TSLL', 'BITU', 'LABU', 'TNA',
  'FAS', 'NUGT', 'AGQ', 'JNUG', 'BOIL',
];
export const LEVERED_INV = ['SQQQ', 'SOXS', 'SPXU', 'TZA', 'UVXY', 'KOLD'];

export const PARAMS = {
  coreGross: 0.75,
  coreTopK: 8,
  sleeveGross: 0.25,      // intraday TQQQ/SQQQ sleeve, flat overnight
  sleeveSignalThresh: 0.0015, // QQQ first-2h move needed to trade the sleeve
  sleeveStop: 0.015,      // cut sleeve at -1.5% of equity intraday
  dayLossCap: 0.018,      // flatten for the day at -1.8% intraday (wide)
  dayGainBank: 0.025,     // bank half at +2.5% intraday
  weekBrake: 0.025,       // halt the week at -2.5% cumulative
  profitLock: 0.05,       // scale to 35% once +5% cumulative
  profitLockScale: 0.35,
  holidayScale: 0.6,      // core scale over the Dec24->28 holiday gap
  maxClipFrac: 0.20,      // per-order cap, under the venue 25% opening cap
  maxClipUsd: 12500,      // clip size vs the venue minute-volume cap
  minTradeUsd: 400,       // ignore dust rebalances
};

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const pstdev = (xs) => {
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
};

/** closes: array oldest->newest, last element is the latest completed close. */
export function momentum(closes, k) {
  if (!closes || closes.length <= k) return null;
  const a = closes[closes.length - 1 - k];
  const b = closes[closes.length - 1];
  if (!a || !b) return null;
  return b / a - 1;
}

export function dailyVol(closes, k = 20) {
  if (!closes || closes.length <= k) return null;
  const rs = [];
  for (let i = closes.length - k; i < closes.length; i++) {
    if (closes[i - 1] && closes[i]) rs.push(closes[i] / closes[i - 1] - 1);
  }
  return rs.length >= k * 0.7 ? pstdev(rs) : null;
}

export function sma(closes, k) {
  if (!closes || closes.length < k) return null;
  const xs = closes.slice(-k).filter(Boolean);
  return xs.length >= k * 0.8 ? mean(xs) : null;
}

export function aboveSma(closes, k) {
  const m = sma(closes, k);
  return Boolean(m && closes[closes.length - 1] > m);
}

/**
 * Target weights from completed daily closes.
 * history: Map symbol -> closes array (oldest first, completed sessions only).
 * Returns { weights: Map, notes: string[] }.
 */
export function computeWeights(history, params = PARAMS) {
  const weights = new Map();
  const notes = [];
  const add = (sym, w) => weights.set(sym, (weights.get(sym) ?? 0) + w);

  // Core: quality filter (above own SMA50), rank by 20/60d vol-adjusted momentum.
  const scored = [];
  for (const sym of CORE_UNIVERSE) {
    const closes = history.get(sym);
    if (!closes || !aboveSma(closes, 50)) continue;
    const m20 = momentum(closes, 20);
    const m60 = momentum(closes, 60);
    const v = dailyVol(closes);
    if (m20 === null || m60 === null || !v) continue;
    if (m20 + m60 <= 0) continue;
    scored.push({ sym, score: ((m20 + m60) / 2) / (v * Math.sqrt(20)), v });
  }
  scored.sort((a, b) => b.score - a.score);
  const core = scored.slice(0, params.coreTopK);
  const invSum = core.reduce((acc, x) => acc + 1 / x.v, 0) || 1;
  for (const x of core) add(x.sym, (params.coreGross * (1 / x.v)) / invSum);
  notes.push(`core ${core.map((x) => x.sym).join(',') || 'cash'}`);

  return { weights, notes };
}

/**
 * Intraday sleeve decision from QQQ's first-two-hours return.
 * Returns 'TQQQ', 'SQQQ', or null (cash) — momentum continuation to the close.
 */
export function intradaySleeveSymbol(qqqFirstTwoHourReturn, params = PARAMS) {
  if (!Number.isFinite(qqqFirstTwoHourReturn)) return null;
  if (qqqFirstTwoHourReturn > params.sleeveSignalThresh) return 'TQQQ';
  if (qqqFirstTwoHourReturn < -params.sleeveSignalThresh) return 'SQQQ';
  return null;
}

/** Risk scale from cumulative week return; 0 means halt/flatten. */
export function riskScale(cumReturn, params = PARAMS) {
  if (cumReturn <= -params.weekBrake) return 0;
  if (cumReturn >= params.profitLock) return params.profitLockScale;
  return 1;
}

/** Annualized MPPM at gamma=10 over daily split returns (scoring formula). */
export function mppmGamma10(dailyReturns) {
  if (dailyReturns.some((r) => 1 + r <= 0)) return -100;
  const meanG = mean(dailyReturns.map((r) => (1 + r) ** -9));
  return (252 / -9) * Math.log(meanG);
}
