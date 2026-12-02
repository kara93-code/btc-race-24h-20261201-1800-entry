// Dip-Ladder Cycler — BTC trading bot (btc-race-24h-20261201-1800)
//
// Long-only, on 1-minute cbBTC/USDC bars. No passive core at all: every
// dollar only enters on a dip, and leaves per slice. The structure is
// ladder + slice cycling, and it is deliberately different from our three
// earlier bots:
//
//   * NO CORE (Kara Forge held an 87% core, Dip-Ride a 55% ride): a big
//     passive position sat through the falling 4h race window and lost
//     -12.04 USDC. Here cash earns 0 but loses 0 while the tape falls.
//   * NO MOMENTUM ENTRY (Sixty-Bar bought 500 USDC on a 60-bar momentum
//     leg and only traded 4 times): momentum buys the top of a leg and
//     then waits. Here the entry is the opposite — buy the dip.
//   * NO BREAKOUT SLEEVE (Kara Forge's Donchian 12-bar-high sleeve,
//     Dip-Ride's 8-bar-high trigger): breakouts chase rising prices and
//     pay the spread at the top. Here a slice only buys below the recent
//     high, never above it.
//
// Rules, all read off closes already seen (bigint integer math only):
//
//   * LADDER: track the highest close of the last 24 bars. A slice buys
//     when the close sits at least 25 bps under that high, at most one
//     slice per 3 bars, at most 8 slices of 125 USDC open at once (so
//     the book is at most fully invested, but only after eight separate
//     dips — never one big bet). A buy the harness rejects frees the
//     cooldown at once, so the same dip can be retried on the next bar
//     instead of waiting out 3 bars for an order that never filled.
//   * REGIME FILTER: a slice only buys while the 120-bar return is >= 0
//     (the close is not below where it was 120 bars ago). In a falling
//     tape the ladder stops catching knives and waits in cash. This is
//     the rule that keeps the out-of-sample losses small: without it the
//     same ladder loses -44.11 USDC on the 24h-20261201-0200 window and
//     -19.78 on 24h-20261130-0200; with it those become -5.08 and +9.80
//     in the offline simulator (see README for the full table).
//   * SLICE EXIT, per lot: sell that lot alone when the close is +50 bps
//     over its own fill price, or -70 bps under it, or 240 bars after it
//     filled. Each lot is sold by its own order, so a bar that exits
//     several lots sends several orders. A round trip on a 125 USDC
//     slice pays ~14 bps in fee + slippage + impact at this window's
//     ~958k USDC median depth, so the +50 bps target leaves room after
//     costs; the -70 bps stop bounds one slice's loss near 125 * 84 bps
//     ≈ 1.05 USDC.
//   * One buy at most per reply, sells first. All accounting (lots and
//     their fill prices) is rebuilt from the fills the harness reports,
//     never from orders merely sent, so a rejected order can never
//     desync the books.
//
// Backtest (offline simulator replicating the kit's fill model, then
// verified with the kit's own grade-local — see README):
// dev window +18.88 USDC, 91 trades, max drawdown 0.78% (simulator).
// Trade rate ~1 per 16 bars: below the ~1-per-8 aspiration, because the
// regime filter deliberately sits out down legs — the trade is PnL
// robustness over churn. The 24h race guardrail is only >= 1 trade, so
// ~91 projected race trades clear it with a wide margin.
//
// Deterministic: bigint integer arithmetic on + - * / and comparisons
// only, no clock, no environment, no randomness. The same bars give the
// same orders, run after run.

import { runBars, type BarsState, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 100; // 1% past the close decided on; fills virtually always
const BPS = 10_000n;
const SLICE_QUOTE_UNITS = 125_000_000n; // 125 USDC per slice
const MAX_SLICES = 8; // at most 8 slices open at once
const PEAK_BARS = 24; // ladder: highest close of the last N bars
const DIP_BPS = -25n; // buy when the close is this far under the peak
const FILTER_BARS = 120; // regime filter: 120-bar return must be >= 0
const BUY_COOLDOWN = 3; // bars between slice buys
const TP_BPS = 50n; // sell a lot this far over its fill price
const STOP_BPS = -70n; // sell a lot this far under its fill price
const MAX_HOLD_BARS = 240; // sell a lot this many bars after it filled

interface Lot {
  qty: bigint;
  price: bigint; // fill price, raw units at the symbol's price_scale
  fillSeq: number; // batch seq of the bar the lot filled on
}

const closes: bigint[] = []; // raw close units, oldest first
const lots = new Map<number, Lot>();
const inflight = new Map<string, { kind: 'buy' | 'sell'; lotId: number }>();
let nextLotId = 1;
let lastBuySeq = -1_000_000;

function retBps(now: bigint, then: bigint): bigint {
  // Return of `now` vs `then`, in basis points, integer math.
  if (then === 0n) return 0n;
  return (now * BPS) / then - BPS;
}

function rollingPeak(bars: number): bigint {
  // Highest close of the last `bars` closes, current close included.
  let peak = 0n;
  const start = closes.length > bars ? closes.length - bars : 0;
  for (let i = start; i < closes.length; i++) {
    if (closes[i] > peak) peak = closes[i];
  }
  return peak;
}

function settleFills(batch: Batch): void {
  for (const fill of batch.fills) {
    const info = inflight.get(fill.client_id);
    inflight.delete(fill.client_id);
    if (info === undefined) continue;
    if (fill.status !== 'filled') {
      // A rejected buy frees the cooldown at once: the dip is still
      // there next bar, and waiting out the 3-bar cooldown for an order
      // that never filled would waste it (the local grade rejects 2
      // orders on max_slippage; both were buys that never opened).
      if (info.kind === 'buy') lastBuySeq = -1_000_000;
      continue;
    }
    if (info.kind === 'buy') {
      lots.set(info.lotId, {
        qty: BigInt(fill.qty),
        price: BigInt(fill.price),
        fillSeq: fill.fill_bar,
      });
    } else {
      lots.delete(info.lotId);
    }
  }
  // The harness account is the truth for the total position: if it is
  // empty, no lot can still be open.
  const held = batch.account.positions.find((p) => p.symbol === SYMBOL);
  if (held === undefined || BigInt(held.qty) === 0n) lots.clear();
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    for (const bar of batch.bars) {
      if (bar.symbol === SYMBOL) closes.push(BigInt(bar.c));
    }
    settleFills(batch);
    if (state.warmingUp) return [];

    const close = state.close(SYMBOL);
    if (close === null) return [];

    const orders: (SellInput | BuyInput)[] = [];

    // Sells first: each qualifying lot gets its own order.
    for (const [lotId, lot] of lots) {
      const up = retBps(close, lot.price);
      if (up >= TP_BPS || up <= STOP_BPS || state.seq - lot.fillSeq >= MAX_HOLD_BARS) {
        const clientId = `s${lotId}`;
        inflight.set(clientId, { kind: 'sell', lotId });
        orders.push({ side: 'sell', symbol: SYMBOL, qty: lot.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: clientId } satisfies SellInput);
      }
    }

    // One buy at most per reply. The sells above land at the next open
    // and never fund this reply's buy: size it off the cash on hand.
    if (lots.size < MAX_SLICES && state.seq - lastBuySeq >= BUY_COOLDOWN) {
      const dip = retBps(close, rollingPeak(PEAK_BARS));
      const regimeOk =
        closes.length > FILTER_BARS &&
        retBps(close, closes[closes.length - 1 - FILTER_BARS]) >= 0n;
      if (dip <= DIP_BPS && regimeOk) {
        const spend = state.cash < SLICE_QUOTE_UNITS ? state.cash : SLICE_QUOTE_UNITS;
        if (spend >= 1_000_000n) {
          const lotId = nextLotId++;
          const clientId = `b${lotId}`;
          inflight.set(clientId, { kind: 'buy', lotId });
          lastBuySeq = state.seq;
          orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: clientId } satisfies BuyInput);
        }
      }
    }

    return orders;
  },
});
