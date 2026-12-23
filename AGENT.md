# AGENT.md — Archipelago Alpha Desk (predicted-stocks-week-01)

- Entrypoint `main.ts` (Node 22) copies `PREDICTED.json` to `/output/`; the
  sandbox is offline and takes no secrets. Never commit API keys.
- Live bot: `bot.mjs` + `strategy.mjs` (pure signal/risk logic,
  tested by `strategy.test.mjs`). It runs on the operator's machine
  against `https://api.predicted.gg` with `CT_API_KEY` and `RACE_COMMIT8`
  from the environment; state/log paths via `BOT_STATE` / `BOT_LOG`.
- Every race order carries `client_order_id = mf1.<commit8>.<n>` with a
  persisted monotonic counter; the bind order in `PREDICTED.json` is the
  resting BTC-USD limit that never fills (`out_of_class_fills` stays 0).
- Strategy: 75% inverse-vol quality-momentum core (top-8, SMA50 filter,
  rebalance Dec 23/28/30), 25% intraday QQQ-momentum TQQQ/SQQQ sleeve flat
  overnight, week brake −2.5%, profit lock +5% → 35% scale, day cap −1.8%,
  holiday-gap scale 60%. Parameters live in `strategy.mjs` PARAMS; do not
  widen leverage or tighten stops without re-running the backtest — both
  tested worse.
- Market data comes from the Yahoo chart API because predicted.gg serves
  no quotes by design; signals use completed daily closes only.
