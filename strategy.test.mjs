// Deterministic local tests: node node/strategy.test.mjs
import assert from 'node:assert';
import { computeWeights, intradaySleeveSymbol, mppmGamma10, riskScale, PARAMS } from './strategy.mjs';

// Synthetic history: steady uptrend names vs flat names.
const hist = new Map();
const trend = (start, drift, n = 90) =>
  Array.from({ length: n }, (_, i) => start * (1 + drift) ** i * (1 + 0.002 * Math.sin(i)));
for (const [sym, drift] of [['SPY', 0.001], ['QQQ', 0.0015], ['AAPL', 0.0012],
                            ['MSFT', 0.0008], ['NVDA', 0.002], ['AMZN', 0.0011],
                            ['META', 0.0013], ['AVGO', 0.0016], ['AMD', 0.0009],
                            ['TSLA', -0.001], ['GLD', 0.0004], ['TLT', -0.0005]]) {
  hist.set(sym, trend(100, drift));
}
const { weights, notes } = computeWeights(hist);
const gross = [...weights.values()].reduce((a, b) => a + b, 0);
assert.ok(weights.size > 0 && weights.size <= PARAMS.coreTopK, 'core size');
assert.ok(Math.abs(gross - PARAMS.coreGross) < 1e-9, `gross ${gross}`);
assert.ok(!weights.has('TSLA'), 'downtrend name excluded by qual/momentum');
console.log('core', notes.join(' | '), [...weights.entries()].map(([s, w]) => `${s}:${w.toFixed(3)}`).join(' '));

assert.equal(intradaySleeveSymbol(0.01), 'TQQQ');
assert.equal(intradaySleeveSymbol(-0.01), 'SQQQ');
assert.equal(intradaySleeveSymbol(0.0005), null);
assert.equal(intradaySleeveSymbol(null), null);

assert.equal(riskScale(0), 1);
assert.equal(riskScale(-0.03), 0);
assert.equal(riskScale(0.06), PARAMS.profitLockScale);

// MPPM: steady +0.2%/day for 5 days ~= 50.4*ln(1.002^5) ~= 0.503
const steady = mppmGamma10([0.002, 0.002, 0.002, 0.002, 0.002]);
assert.ok(Math.abs(steady - 0.503) < 0.01, `steady mppm ${steady}`);
// One -2% day among +0.5% days is punished hard at gamma=10.
const jagged = mppmGamma10([0.005, 0.005, -0.02, 0.005, 0.005]);
assert.ok(jagged < 0, `jagged mppm ${jagged}`);
assert.equal(mppmGamma10([0, 0, 0, 0, 0]), 0);
console.log(`mppm steady ${steady.toFixed(3)} jagged ${jagged.toFixed(3)}`);
console.log('all strategy tests passed');
