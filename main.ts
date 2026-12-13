// The Cautious Sprinter, second outing.
//
// A 6-hour pump.fun replay is a graveyard with a few fireworks in it. Most
// newborn curves take one hopeful buy and then sit there while the slot
// clock runs. This bot therefore refuses to be first: a coin only becomes
// interesting once strangers have already put real SOL into its curve, and
// only while its price is still close to where it was born. Chasing a coin
// that has already doubled is how paper accounts go to die.
//
// Each qualifying coin gets one small, fixed stake -- never averaged, never
// re-entered. The exit is just as mechanical: bank a solid gain, cut a
// solid loss, or leave when the coin has had long enough to prove itself
// and has not. Fixed stake, fixed exits, a hard cap on how many coins we
// ever touch: the whole strategy fits on an index card, which is the
// point. In a window this short, discipline beats cleverness.

import { runBot, type OrderInput } from './vendor/makefun-bot.ts';

// --- knobs (swept on the dev window; see README) ---
const STAKE_LAMPORTS = 30_000_000n; // 0.03 SOL per coin
const MAX_COINS = 23; // distinct mints ever entered (guardrail needs 20)
const MAX_AGE_SLOTS = 200; // only newborn curves
const MAX_PRICE_RATIO = 1.4; // spot vs birth price, at most +40%
const TAKE_PROFIT = 2.5; // sell when marked value >= 250% of cost: let winners run
const STOP_LOSS = 0.7; // sell when marked value <= 70% of cost: cut losers early
const TIME_STOP_SLOTS = 750; // sell a position held this long regardless
const SLIPPAGE_BPS = 3000;

// Birth reserves of a fresh pump.fun curve: 30 virtual SOL against
// 1.073e15 virtual token base units. Spot price is virtual_quote /
// virtual_token, so the ratio to birth is a plain float division.
const BIRTH_PRICE = 30_000_000_000 / 1_073_000_000_000_000;

const entered = new Set<string>();
const boughtAtSlot = new Map<string, number>();

await runBot({
  onBatch: (state, batch) => {
    const orders: OrderInput[] = [];
    const slot = batch.slot;

    // --- exits first: free up slots before considering new entries ---
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
      const marked = Number(holding.token_amount) * price;
      const ratio = marked / Number(holding.cost_lamports);
      const heldFor = slot - (boughtAtSlot.get(mint) ?? slot);
      if (ratio >= TAKE_PROFIT || ratio <= STOP_LOSS || heldFor >= TIME_STOP_SLOTS) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: SLIPPAGE_BPS,
        });
      }
    }

    // --- entries: young, proven, not yet pumped ---
    const openOrPending =
      state.positions.size +
      [...state.pending.values()].filter((p) => p.order.side === 'buy').length -
      orders.filter((o) => o.side === 'sell').length;
    let room = Math.min(5 - openOrPending, MAX_COINS - entered.size);

    if (room > 0) {
      for (const curve of state.curves.values()) {
        if (room <= 0) break;
        if (curve.complete || entered.has(curve.mint)) continue;
        if (curve.created_slot === null) continue;
        if (slot - curve.created_slot > MAX_AGE_SLOTS) continue;
        // The harness caps a buy at 1% of the curve's real SOL reserve, so
        // a full stake needs real reserves of at least 100x the stake.
        // That doubles as the proof-of-demand filter: real money is in.
        if (curve.real_quote_reserves < STAKE_LAMPORTS * 100n) continue;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        if (price / BIRTH_PRICE > MAX_PRICE_RATIO) continue;
        if (state.freeCashLamports() < STAKE_LAMPORTS) break;
        entered.add(curve.mint);
        boughtAtSlot.set(curve.mint, slot);
        orders.push({
          side: 'buy',
          mint: curve.mint,
          quote_lamports: STAKE_LAMPORTS,
          max_slippage_bps: SLIPPAGE_BPS,
        });
        room -= 1;
      }
    }

    return orders;
  },
});
