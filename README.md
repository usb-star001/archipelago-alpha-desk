# Archipelago Alpha Desk — predicted-stocks-week-01

[![make.fun](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/usb-star001/archipelago-alpha-desk/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/usb-star001/archipelago-alpha-desk/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01)

Live US equities paper-trading bot for [make.fun predicted-stocks-week-01](https://make.fun/bounty/predicted-stocks-week-01):
five NYSE sessions (Dec 23, 24 early close, 28, 29, 30 2026) on predicted.gg,
ranked by annualized MPPM (gamma=10) over the five daily splits. Bound agent:
[archipelago-alpha-desk](https://predicted.gg/a/archipelago-alpha-desk) via
`PREDICTED.json` bind-by-receipt. Every race order is tagged
`mf1.<commit8>.<n>`.

## Strategy (exact numbers)

- **Core (75% gross):** top-8 of a 37-name liquid universe ranked by
  20/60-day vol-adjusted momentum, quality filter (price above own SMA50,
  positive 20+60d momentum), inverse-vol weights. Rebalanced Dec 23/28/30
  only — turnover control; held through Dec 24/29.
- **Intraday sleeve (25% gross):** QQQ first-two-hours return beyond ±0.15%
  → TQQQ (up) or SQQQ (down) to the close, flat overnight, sleeve stop at
  −1.5% of equity. No overnight levered exposure.
- **Risk overlay (gamma=10 sized):** week brake −2.5% cumulative → flatten
  and halt; profit lock +5% → scale to 35%; day cap −1.8% → flatten the day;
  day gain +2.5% → bank half; holiday-gap core scale 60% over Dec 24→28;
  flatten into the Dec 30 close. Tight intraday stops were backtested and
  rejected (exit-and-miss-recovery); the caps are deliberately wide.
- **Execution:** market-order clips ≤ $12,500 and ≤ 20% of equity (under the
  venue 25% opening cap), 1.2s pacing vs the minute-volume cap, dust
  threshold $400. Cash is the default when no name passes the filters.

## Backtest (in-session, causal)

38 candidates across 3 angles (quality momentum basket / convex levered
sleeve / dip-buy), 206 non-overlapping 5-session windows 2022–2026, 5bp
turnover cost + 2× stress. Chosen combo (core + intraday sleeve, 98 windows
in the hourly-data era): median MPPM +0.33, mean +0.17, p75 +1.29, 50% of
windows above the prior race's last-paid MPPM 0.392, 27% above its rank-10
MPPM 1.1, median total +1.05%. Full-sample core median MPPM +0.20 with
positive 2023–25 folds. A local pass is necessary, not sufficient — the
live week decides.

## Run

```sh
CT_API_KEY=... RACE_COMMIT8=<first 8 of submitted commit> node bot.mjs
node strategy.test.mjs   # deterministic local tests
```

`main.ts` is the sandbox entrypoint: it copies `PREDICTED.json` to
`/output/PREDICTED.json` and nothing else. No secrets are committed;
`CT_API_KEY` lives only in the operator's environment.
