// The tape strategy this entry trades with.
//
// The bet: on a six-hour pump.fun window the money is in the few coins that graduate. A curve that
// completes ends at 85 SOL of real reserve, worth several times its price at 1-3 SOL — so the entry
// buys young curves that many different wallets are already buying and that are pulling in SOL faster
// than they did a few trades ago, then pyramids into the ones that keep paying, and stays in them
// until either the curve completes or the tape turns.
//
// Sizing follows what a curve can absorb: the harness caps one reply's buys on a mint at 1% of that
// mint's real SOL reserve, so a young coin can only take a small order however much we would like to
// send. That cap grows with the reserve, which is what makes a pyramid possible: each reply adds one
// more 1% slice of a curve that has earned it.
//
// Exits: a stop against average cost, a trailing stop that arms only after the position has paid for
// its own risk, a dump detector on one large sell in the tape, a fade detector that takes a profit
// when a run stops pulling in net SOL, and a time limit. A curve that completes is closed by the
// harness at its final reserves; that is the case this entry is built to hold.
//
// The minimum bar (20 distinct mints, each round-tripped for at least 0.01 SOL) is met by probes:
// while the run still needs mints, it buys 0.011 SOL of a curve that is merely alive and sells it
// back on the next reply. A probe costs a few tenths of a percent of 0.011 SOL plus one tx fee.
//
// Deterministic: no clock, no randomness, iteration only over insertion-ordered maps.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

const SOL = 1_000_000_000;

export interface Params {
  /** Trades kept per curve. */
  tape: number;
  /** Trades the signal reads. */
  look: number;
  minAge: number;
  minTrades: number;
  minRealSol: number;
  maxRealSol: number;
  /** Net SOL into the curve over the look window. */
  minNet: number;
  minBuyers: number;
  /** Largest buyer's share of the look window's buy SOL. */
  maxBuyerShare: number;
  /** Current price as a share of the look window's high. */
  nearHigh: number;
  /** Newer-half net inflow must be at least this multiple of the older half (0 = off). */
  accel: number;
  entrySol: number;
  /** Smallest order worth sending, fees considered. */
  minTicket: number;
  /** The looser tape the pyramid reads while a position is already up. */
  addNet: number;
  addBuyers: number;
  maxStakeSol: number;
  /** Add to a position once it is up this much on average cost. */
  addAtGain: number;
  /** A pullback this deep from the position's peak, with the tape still pulling in SOL, reloads. */
  dipGive: number;
  stopLoss: number;
  /** Take the whole position at this gain against cost (0 = off). */
  takeProfit: number;
  trailArm: number;
  trailGive: number;
  dumpSol: number;
  /** Look back this many trades for the fade check. */
  fadeTrades: number;
  /** Take a profit above this gain once the fade window's net inflow is not positive. */
  fadeGain: number;
  /** Adds only near the position's peak price (1) or anywhere on gain (0). */
  addOnHigh: number;
  /** Once the position has been up beArm, a fall back to beGive above cost closes it. */
  beArm: number;
  beGive: number;
  /** A position this old that is not up at least stallGain is closed. */
  stallSlots: number;
  stallGain: number;
  maxHold: number;
  maxMain: number;
  maxExposureSol: number;
  targetCoins: number;
  probeSol: number;
  maxProbes: number;
  buySlipBps: number;
  sellSlipBps: number;
}

export const DEFAULT: Params = {
  tape: 64,
  look: 20,
  minAge: 6,
  minTrades: 8,
  minRealSol: 1,
  maxRealSol: 6,
  minNet: 5,
  minBuyers: 15,
  maxBuyerShare: 0.35,
  nearHigh: 0.8,
  accel: 1.2,
  entrySol: 0.02,
  minTicket: 0.0105,
  addNet: 0.05,
  addBuyers: 3,
  maxStakeSol: 1.2,
  addAtGain: 0.25,
  dipGive: 0.32,
  stopLoss: 0.3,
  takeProfit: 0,
  trailArm: 1,
  trailGive: 0.35,
  dumpSol: 4,
  fadeTrades: 6,
  fadeGain: 0.4,
  addOnHigh: 1,
  beArm: 0.3,
  beGive: 0.02,
  stallSlots: 1500,
  stallGain: 0.05,
  maxHold: 8000,
  maxMain: 4,
  maxExposureSol: 3,
  targetCoins: 22,
  probeSol: 0.011,
  maxProbes: 1,
  buySlipBps: 900,
  sellSlipBps: 9_900,
};

interface Trade { slot: number; sol: number; buy: boolean; user: string; price: number }

interface Book {
  created: number | null;
  trades: number;
  tape: Trade[];
  openedSlot: number;
  peakValue: number;
  peakPrice: number;
  /** A round trip of at least 0.01 SOL has completed on this curve. */
  roundTrip: boolean;
  cooldown: number;
}

const books = new Map<Pubkey, Book>();
const probeMints = new Set<Pubkey>();
let roundTripsDone = 0;

function book(mint: Pubkey): Book {
  let b = books.get(mint);
  if (b === undefined) {
    b = { created: null, trades: 0, tape: [], openedSlot: 0, peakValue: 0, peakPrice: 0, roundTrip: false, cooldown: 0 };
    books.set(mint, b);
  }
  return b;
}

function priceOf(vq: bigint, vt: bigint): number {
  if (vt === 0n) return 0;
  return Number(vq) / Number(vt);
}

/** What the position would fetch in SOL if sold now, curve fees taken off. */
function valueSol(state: BotState, mint: Pubkey): number {
  const pos = state.positions.get(mint);
  const curve = state.curves.get(mint);
  if (pos === undefined || curve === undefined) return 0;
  const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
  const gross = (Number(pos.token_amount) * price) / SOL;
  const feeBps = state.hello.fees.protocol_bps_fallback + state.hello.fees.creator_bps_fallback;
  return gross * (1 - feeBps / 10_000);
}

interface Signal { ok: boolean; net: number; strength: number; price: number }

/** Read the look window of one curve's tape. */
function readSignal(b: Book, p: Params, realSol: number): Signal {
  const none: Signal = { ok: false, net: 0, strength: 0, price: 0 };
  if (b.tape.length < p.look) return none;
  const look = b.tape.slice(b.tape.length - p.look);
  let inflow = 0;
  let outflow = 0;
  let high = 0;
  const byUser = new Map<string, number>();
  for (const t of look) {
    if (t.buy) {
      inflow += t.sol;
      byUser.set(t.user, (byUser.get(t.user) ?? 0) + t.sol);
    } else {
      outflow += t.sol;
    }
    if (t.price > high) high = t.price;
  }
  if (inflow <= 0) return none;
  let top = 0;
  for (const v of byUser.values()) if (v > top) top = v;
  const half = look.length >> 1;
  let older = 0;
  let newer = 0;
  for (let i = 0; i < look.length; i++) {
    const t = look[i];
    const delta = t.buy ? t.sol : -t.sol;
    if (i < half) older += delta;
    else newer += delta;
  }
  const price = look[look.length - 1].price;
  const net = inflow - outflow;
  const nearHigh = high > 0 ? price / high : 0;
  const ok =
    net >= p.minNet &&
    byUser.size >= p.minBuyers &&
    top / inflow <= p.maxBuyerShare &&
    nearHigh >= p.nearHigh &&
    (p.accel <= 0 || newer >= older * p.accel);
  return { ok, net, strength: net / Math.max(0.05, realSol), price };
}

/** Fold our fills into the books: starting slot and probe accounting. */
function noteFills(batch: Batch): void {
  for (const f of batch.fills) {
    if (f.status !== 'filled') {
      // An order that never filled must not keep its mint marked as a live probe.
      if (f.side === 'buy') probeMints.delete(f.mint);
      continue;
    }
    const b = book(f.mint);
    const sol = Number(f.quote_lamports) / SOL;
    if (f.side === 'buy') {
      if (!probeMints.has(f.mint)) b.openedSlot = f.slot;
    } else {
      if (sol >= 0.0105 && !b.roundTrip) {
        b.roundTrip = true;
        roundTripsDone += 1;
      }
      if (probeMints.has(f.mint)) probeMints.delete(f.mint);
      b.peakValue = 0;
      b.peakPrice = 0;
      b.cooldown = f.slot + 600;
    }
  }
}

export function makeStrategy(p: Params = DEFAULT) {
  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const orders: OrderInput[] = [];
      const slot = batch.slot;

      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          book(e.mint).created = e.slot;
          continue;
        }
        if (e.event === 'CompleteEvent') continue;
        const b = book(e.mint);
        b.trades += 1;
        b.tape.push({
          slot: e.slot,
          sol: Number(e.sol_amount) / SOL,
          buy: e.is_buy,
          user: e.user,
          price: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
        });
        if (b.tape.length > p.tape) b.tape.shift();
      }

      noteFills(batch);

      const budget = Number(state.freeCashLamports()) / SOL;
      let planned = 0;

      // Exits and adds for everything held.
      const main: { mint: Pubkey; cost: number }[] = [];
      for (const [mint, pos] of state.positions) {
        if (probeMints.has(mint)) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlipBps });
          continue;
        }
        const b = book(mint);
        const cost = Number(pos.cost_lamports) / SOL;
        const value = valueSol(state, mint);
        const curve = state.curves.get(mint);
        const price = curve === undefined ? 0 : priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (b.openedSlot === 0) b.openedSlot = slot;
        if (value > b.peakValue) b.peakValue = value;
        if (price > b.peakPrice) b.peakPrice = price;
        main.push({ mint, cost });

        const gain = cost > 0 ? value / cost - 1 : 0;
        const last = b.tape.length > 0 ? b.tape[b.tape.length - 1] : null;
        const dumped = last !== null && !last.buy && last.sol >= p.dumpSol;
        const stopped = cost > 0 && value <= cost * (1 - p.stopLoss);
        const paid = p.takeProfit > 0 && gain >= p.takeProfit;
        const armed = b.peakValue >= cost * (1 + p.trailArm);
        const trailing = armed && value <= b.peakValue * (1 - p.trailGive);
        const expired = slot - b.openedSlot >= p.maxHold;
        const stalled = slot - b.openedSlot >= p.stallSlots && gain < p.stallGain;
        const breakEven = b.peakValue >= cost * (1 + p.beArm) && value <= cost * (1 + p.beGive);

        // Fade: a run that stops pulling in net SOL is not going to complete.
        let fanned = false;
        if (gain >= p.fadeGain && b.tape.length >= p.fadeTrades) {
          let fnet = 0;
          const start = b.tape.length - p.fadeTrades;
          for (let i = start; i < b.tape.length; i++) fnet += b.tape[i].buy ? b.tape[i].sol : -b.tape[i].sol;
          fanned = fnet <= 0;
        }

        if (dumped || stopped || paid || trailing || expired || fanned || stalled || breakEven) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlipBps });
          b.cooldown = slot + 600;
          b.peakValue = 0;
          b.peakPrice = 0;
          continue;
        }

        // The pyramid: add into a curve that has earned a bigger slice, or reload a pullback while
        // the tape is still pulling in SOL. Either way only one slice of 1% of the real reserve.
        if (curve === undefined || cost >= p.maxStakeSol) continue;
        const room = p.maxStakeSol - cost;
        const dip = b.peakPrice > 0 && price <= b.peakPrice * (1 - p.dipGive) && gain > 0.15;
        const atHigh = b.peakPrice > 0 && price >= b.peakPrice * (1 - 0.02);
        if (gain < p.addAtGain && !dip) continue;
        if (p.addOnHigh > 0 && !atHigh && !dip) continue;
        if (budget - planned < p.minTicket) continue;
        const addP: Params = { ...p, minNet: p.addNet, minBuyers: p.addBuyers, maxBuyerShare: 0.8, nearHigh: 0.3, accel: 0 };
        const sig = readSignal(b, addP, Number(curve.real_quote_reserves) / SOL);
        if (!sig.ok) continue;
        const cap = Number(state.maxBuyLamports(mint)) * 0.95 / SOL;
        const want = Math.min(cap, room, budget - planned);
        if (want < p.minTicket) continue;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(want * SOL)), max_slippage_bps: p.buySlipBps });
        planned += want;
      }

      // Probes: the run needs a fixed number of round-tripped mints, whatever the market gives.
      if (roundTripsDone < p.targetCoins && probeMints.size < p.maxProbes) {
        for (const [mint, b] of books) {
          if (roundTripsDone >= p.targetCoins || probeMints.size >= p.maxProbes) break;
          if (b.created === null || b.trades < 4 || slot - b.created < 4) continue;
          if (b.roundTrip || state.positions.has(mint) || probeMints.has(mint)) continue;
          if (b.cooldown > slot || orders.some(o => o.mint === mint)) continue;
          const cap = Number(state.maxBuyLamports(mint)) * 0.95 / SOL;
          const want = Math.min(p.probeSol, cap, budget - planned);
          if (want < 0.0105) continue;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(want * SOL)), max_slippage_bps: p.buySlipBps });
          probeMints.add(mint);
          planned += want;
          break;
        }
      }

      // Main entries, strongest inflow first.
      const exposure = main.reduce((s, m) => s + m.cost, 0);
      const open = state.committedPositionCount();
      if (open < p.maxMain && exposure < p.maxExposureSol) {
        const cands: { mint: Pubkey; strength: number }[] = [];
        for (const [mint, curve] of state.curves) {
          if (curve.complete || state.positions.has(mint) || probeMints.has(mint)) continue;
          if (orders.some(o => o.mint === mint)) continue;
          const b = books.get(mint);
          if (b === undefined || b.created === null || b.cooldown > slot) continue;
          if (slot - b.created < p.minAge || b.trades < p.minTrades) continue;
          const real = Number(curve.real_quote_reserves) / SOL;
          if (real < p.minRealSol || real > p.maxRealSol) continue;
          const sig = readSignal(b, p, real);
          if (sig.ok) cands.push({ mint, strength: sig.strength });
        }
        cands.sort((a, b) => (b.strength - a.strength) || (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0));
        let left = p.maxExposureSol - exposure;
        let slots = p.maxMain - open;
        for (const c of cands) {
          if (slots <= 0 || left <= 0) break;
          const cap = Number(state.maxBuyLamports(c.mint)) * 0.95 / SOL;
          const want = Math.min(p.entrySol, cap, left, budget - planned);
          if (want < p.minTicket) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: BigInt(Math.floor(want * SOL)), max_slippage_bps: p.buySlipBps });
          left -= want;
          planned += want;
          slots -= 1;
        }
      }

      return orders.slice(0, 15);
    },
  };
}
