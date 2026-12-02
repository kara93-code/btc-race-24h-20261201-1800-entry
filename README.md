# Dip-Ladder Cycler — BTC Trading Bot

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/kara93-code/btc-race-24h-20261201-1800-entry/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/kara93-code/btc-race-24h-20261201-1800-entry/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

Contest: [btc-race-24h-20261201-1800 on make.fun](https://make.fun/bounty/btc-race-24h-20261201-1800)

A long-only trading bot for the make.fun contest
**btc-race-24h-20261201-1800**: race a bot on 1-minute cbBTC/USDC bars
from the Orca Whirlpool, starting with 1,000 USDC of paper money.

## Result (dev window, kit grade-local)

| Metric | Value |
|---|---|
| Net PnL | **+18.55 USDC** |
| Trades | 124 |
| Max drawdown | 1.04% |
| Win rate | 71.4% |
| Fees | 6.61 USDC (net PnL at 2x fees: +11.93 USDC) |
| Rejected orders | 2 |
| Determinism | two executions byte-identical (L1 regrade reproduced byte for byte) |
| Guardrails | met |

## Strategy

No passive core at all — every dollar only enters on a dip, and leaves
per slice. The dev window drifts up +287 bps, but the design is built
for a window that might not:

1. **Ladder.** Track the highest close of the last 24 bars. A slice of
   125 USDC buys when the close sits at least 25 bps under that high,
   at most one slice per 3 bars, at most 8 slices open at once. The
   book is at most fully invested, but only after eight separate dips —
   never one big bet.
2. **Regime filter.** A slice only buys while the 120-bar return is
   >= 0. In a falling tape the ladder stops catching knives and waits
   in cash. This is the rule that keeps the out-of-sample losses small
   (see below).
3. **Slice exit, per lot.** Each lot is sold by its own order when the
   close is +50 bps over its own fill price, −70 bps under it, or 240
   bars after it filled. A round trip on a 125 USDC slice pays ~14 bps
   in fee + slippage + impact at this window's ~958k USDC median depth,
   so the +50 bps target leaves room after costs.

This is deliberately different from our three earlier bots: Kara Forge
held an 87% passive core (which sat through the falling 4h race window
and lost −12.04 USDC), Sixty-Bar bought 500 USDC on 60-bar momentum
legs (only 4 trades on its dev window), and Dip-Ride combined a 55%
ride with a breakout sleeve. Here there is no core, no momentum entry,
and no breakout — only dip slices under a regime filter.

## Out-of-sample (offline simulator, same rules, other kits' dev windows)

| Window | Drift | PnL | Trades* |
|---|---|---|---|
| this dev (btc-race-24h-20261201-1800) | +287 bps | +18.88 | 91 |
| btc-race-24h-20261123-0511 | +364 bps | −2.40 | 101 |
| btc-race-24h-20261130-0200 | +15 bps | +9.80 | 45 |
| btc-race-24h-20261201-0200 | −76 bps | −5.08 | 57 |
| btc-race-4h-20261129-1500 | +104 bps | +6.60 | 37 |
| btc-race-4h-20261201-1000 | +290 bps | +16.10 | 88 |

\*Simulator counts one sell order per bar; grade-local counts per lot,
so its trade count is higher (124 on this dev window vs 91 here).

Without the regime filter the same ladder loses −44.11 USDC on the
20261201-0200 window and −19.78 on 20261130-0200 — the filter is what
keeps a down window to a small loss instead of a big one. Honest limit:
the edge is dip-reversion inside an up-or-flat tape, not a law of
nature; in a falling race window this bot mostly waits in cash, which
is exactly what protects its PnL there.

Trade rate is ~1 per 12 bars on this dev window (124 trades / 1,440
bars) — below the ~1-per-8 aspiration, because the filter deliberately
sits out down legs. The 24h race guardrail is only ≥ 1 trade, so ~124
projected race trades clear it with a wide margin.

## Run it

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

Entrypoint: `main.ts` (Node 22, erasable TypeScript). `vendor/` holds a
byte-identical copy of the kit's `makefun-bars.ts` SDK shim.
