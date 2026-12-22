// Top-3 Momentum, Breadth-Scaled, 8-Hour Clean Rotation.
// A cleaner, slower revision of our Top-3 momentum book: the three
// strongest symbols by blended 24h/6h momentum are held only in
// proportion to market breadth. When most of the seven symbols are
// trending up over 24 hours the book is fully deployed; when only
// two are, two thirds of the money stays in cash no matter how
// pretty the leader looks. Rebalancing every eight hours keeps
// turnover and fees low, and a ten-percent trailing guard ends
// the experiment rather than averaging into a falling tape.
import { BPS, runBars, type OrderInput } from './vendor/makefun-bars.ts';

const history = new Map<string, number[]>();
let peak = 0n;
let halted = false;

await runBars({
  onBatch(state) {
    for (const s of state.hello.symbols) {
      const c = state.close(s.symbol);
      if (c === null) continue;
      const h = history.get(s.symbol) ?? [];
      h.push(Number(c));
      if (h.length > 72) h.shift();
      history.set(s.symbol, h);
    }
    if (state.warmingUp) return [];
    if (state.equity > peak) peak = state.equity;
    const orders: OrderInput[] = [];
    const sellAll = () => {
      for (const [symbol, p] of state.positions) {
        if (p.qty > 0n) orders.push({ side: 'sell', symbol, qty: p.qty, max_slippage_bps: 300 });
      }
    };
    if (!halted && peak > 0n && state.equity * 100n < peak * 90n) {
      halted = true;
      sellAll();
      return orders;
    }
    if (halted) return [];
    const seq = state.seq - state.warmupBars;
    if (seq % 8 !== 0) return [];
    const ranked = state.hello.symbols
      .map((s) => s.symbol)
      .map((symbol) => {
        const h = history.get(symbol) ?? [];
        if (h.length < 25) return { symbol, score: -Infinity, mom24: -Infinity };
        const now = h[h.length - 1];
        const mom24 = now / h[h.length - 25] - 1;
        const mom6 = now / h[h.length - 7] - 1;
        return { symbol, score: 0.6 * mom24 + 0.4 * mom6, mom24 };
      })
      .sort((a, b) => b.score - a.score);
    const breadth = ranked.filter((x) => x.mom24 > 0).length;
    // Breadth floor: with fewer than three of seven trending up,
    // the tape is hostile and the book holds cash entirely rather
    // than deploying a token slice into a falling market.
    const deployBps =
      breadth < 3 ? 0n : BigInt(Math.round((breadth / Math.max(ranked.length, 1)) * 9200));
    const scored = ranked.filter((x) => x.score > 0.002).slice(0, 3);
    const wanted = new Set(scored.map((x) => x.symbol));
    for (const [symbol, p] of state.positions) {
      if (!wanted.has(symbol) && p.qty > 0n) {
        orders.push({ side: 'sell', symbol, qty: p.qty, max_slippage_bps: 300 });
      }
    }
    const fresh = scored.filter((x) => !state.positions.has(x.symbol));
    if (fresh.length > 0 && state.cash > 0n && deployBps > 0n) {
      const { caps, fees } = state.hello;
      const byWeight = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
      const budget = (state.equity * deployBps) / BPS;
      const even = budget / BigInt(Math.max(scored.length, 1));
      const slice = even < byWeight ? even : byWeight;
      if (slice >= BigInt(fees.min_notional_quote_units)) {
        for (const x of fresh) {
          orders.push({ side: 'buy', symbol: x.symbol, notional_quote_units: slice, max_slippage_bps: 300 });
        }
      }
    }
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
