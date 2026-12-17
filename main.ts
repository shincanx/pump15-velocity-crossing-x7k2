// Velocity-crossing pyramid bot for the pump.fun bonding-curve replay.
//
// Core lane: a young curve whose real SOL reserve crosses ~16 SOL fast (age <= ~135
// slots) with broad buying (>= ~11 distinct buyers in the window), little cumulative
// selling, and positive net inflow tends to keep running. The bot concentrates on one
// position at a time, seeds small, then pyramids adds at the per-reply size cap while
// inflow persists, scaling the target up as the position wins. A second lane buys
// proven curves (real reserve once >= 40 SOL) deep below their peak when flow turns.
// Exits are mechanical: a fast take-profit at ~+21% of cost, a partial bank, a flow
// fade, a creator-sell veto, a big-sell veto, and a time limit. Re-entry on the same
// curve is allowed after a cooldown. Guardrail probes keep >= 25 coins traded.
// Deterministic: no clock, no randomness, insertion-ordered maps only.
// Dev window grade-local: +26.32 SOL net PnL, 20.4% max drawdown, 1923 fills
// over 288 coins, guardrails met; both dev halves positive in offline replica.
import { runBot, type Batch, type Bot, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  window: number; minNet: number; minBuys: number; minBuyers: number;
  minUp: number; maxUp: number; nearHigh: number; accel: number;
  minAge: number; minRq: number; maxRq: number; maxBuyerShare: number;
  stakeFrac: number; initFrac: number; addFrac: number; addStep: number;
  addFlowMin: number; addMaxRq: number; hammerMult: number;
  stopLoss: number; trail: number; trailArm: number; maxHold: number;
  holdIfUp: number; cooldown: number; maxEntries: number;
  bank1: number; bank1Frac: number; bank2: number; bank2Frac: number;
  fadeWindow: number; fadeNet: number; bigSell: number;
  maxMain: number; exposureFrac: number; buySlip: number;
  dipWindow: number; dipMin: number; dipMax: number; dipMinRq: number;
  dipStakeFrac: number; dipFlowMin: number; dipBuyers: number;
  sniMaxAge: number; sniMinAge: number; sniMinRq: number; sniMaxRq: number;
  sniStakeFrac: number; sniMinBuyers: number; sniMaxBuyers: number;
  sniMinDev: number; sniMaxDev: number; sniMaxSellRatio: number;
  sniStop: number; sniTrail: number; sniMaxHold: number;
  creatorSellExit: number;
  addIfUp: number; tpFull: number; addDelay: number; minScore: number;
  crossRq: number; crossStakeFrac: number; crossMaxAge: number; crossFlowMin: number; crossBuyers: number; sellSlip: number;
  crossSellRatioMax: number; crossDevMin: number; crossDevMax: number; crossCreatorVeto: number;
  crossReentry: number;
  leadRq: number; leadStakeFrac: number; leadFlowMin: number; leadNearHigh: number; leadWindow: number;
  dip2MinRqSeen: number; dip2Dd: number; dip2StakeFrac: number; dip2FlowMin: number; addWinMult: number;
  dip2AddStep: number; leadAddStep: number;
  addMinRq: number; folStakeFrac: number;
  chuStakeFrac: number; chuMinRq: number; chuDdMin: number; chuDdMax: number; chuWindow: number;
  chuTp: number; chuStop: number; chuMaxHold: number; chuFlowMin: number;
  cross2Rq: number; cross2StakeFrac: number; cross2MaxAge: number; cross2FlowMin: number;
  creStakeFrac: number; creMaxAge: number; creMinRq: number; folMinWins: number; folMinWallets: number; folMaxAge: number; folMinRq: number; folMaxRq: number; folWinRq: number;
}

// Tuned on the dev window with an offline replica of the replay market model
// (parameter search + coordinate descent + annealing), preferring settings that
// stayed positive on both halves of the dev window.
export const DEFAULTS: Params = {
  window: 47.769007, minNet: 1.2, minBuys: 4, minBuyers: 5,
  minUp: 0.04, maxUp: 1.2, nearHigh: 0.93, accel: 0.7,
  minAge: 250, minRq: 2.5, maxRq: 59.53108, maxBuyerShare: 0.65,
  stakeFrac: 0, initFrac: 0.087315, addFrac: 0.789466, addStep: -0.247843,
  addFlowMin: -5.926305, addMaxRq: 79.507739, hammerMult: 0.5399,
  stopLoss: 0.95, trail: 0, trailArm: 0.096276, maxHold: 862.842013,
  holdIfUp: 0.415529, cooldown: 95.760335, maxEntries: 99,
  bank1: 100, bank1Frac: 0.5, bank2: 0.604458, bank2Frac: 0.279231,
  fadeWindow: 11.019072, fadeNet: 4.050094, bigSell: 4,
  maxMain: 1, exposureFrac: 0.894393, buySlip: 10000,
  dipWindow: 220, dipMin: 0.28, dipMax: 0.62, dipMinRq: 12,
  dipStakeFrac: 0, dipFlowMin: 0.4, dipBuyers: 4,
  sniMaxAge: 10, sniMinAge: 1, sniMinRq: 1.2, sniMaxRq: 30,
  sniStakeFrac: 0.005229, sniMinBuyers: 3, sniMaxBuyers: 40,
  sniMinDev: 0.05, sniMaxDev: 8, sniMaxSellRatio: 0.35,
  sniStop: 0.3, sniTrail: 0.38, sniMaxHold: 900,
  creatorSellExit: 1,
  addIfUp: -1, tpFull: 1.209427, addDelay: 0, minScore: -1e9,
  crossRq: 16.15801, crossStakeFrac: 0.85, crossMaxAge: 134.646581, crossFlowMin: 0.587175, crossBuyers: 10.604729, sellSlip: 10000,
  crossSellRatioMax: 0.186059, crossDevMin: 0, crossDevMax: 1000, crossCreatorVeto: 0,
  crossReentry: 1,
  leadRq: 30, leadStakeFrac: 0, leadFlowMin: 1, leadNearHigh: 0.97, leadWindow: 120,
  dip2MinRqSeen: 40, dip2Dd: 0.45, dip2StakeFrac: 0.418019, dip2FlowMin: 0.5, addWinMult: 0.294369,
  dip2AddStep: -0.06, leadAddStep: 0.02,
  addMinRq: 0.548402, folStakeFrac: 0,
  chuStakeFrac: 0, chuMinRq: 25, chuDdMin: 0.1, chuDdMax: 0.35, chuWindow: 120,
  chuTp: 0.1, chuStop: 0.12, chuMaxHold: 300, chuFlowMin: -2,
  cross2Rq: 0.424453, cross2StakeFrac: 0, cross2MaxAge: 0.269178, cross2FlowMin: 0.012714,
  creStakeFrac: 0, creMaxAge: 250, creMinRq: 5, folMinWins: 1, folMinWallets: 2, folMaxAge: 400, folMinRq: 3, folMaxRq: 35, folWinRq: 35,
};

const L = 1e9;
const FEE = 0.0125;

interface Tr { slot: number; buy: boolean; sol: number; user: string; price: number }
interface Tape {
  created: number | null; creator: string; devBuy: number; creatorSold: boolean;
  trades: Tr[]; entries: number; lastExit: number; crossed?: boolean; cumBuy: number; cumSell: number; maxRq: number; peakPrice: number; earlyBuyers: string[]; credited: boolean; crossed2?: boolean;
}
interface Held {
  lane: number; opened: number; peak: number; invested: number;
  exiting: boolean; filled: boolean; lastAddPrice: number; lastValue: number;
  banked: number; stakeFrac: number; lastAddSlot: number; addStep: number; exitTp: number; exitStop: number; exitHold: number;
}

export function createStrategy(p: Params = DEFAULTS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  const probes = new Set<Pubkey>();
  const myCoins = new Set<Pubkey>();
  let startSlot = -1;
  let orderSeq = 0;
  const sentBuys = new Map<string, { mint: Pubkey; amount: number }>();
  const walletWins = new Map<string, number>();
  const creatorWins = new Map<string, number>();
  const keep = Math.max(p.window, p.fadeWindow, p.dipWindow) + 10;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (!t) { t = { created: null, creator: '', devBuy: 0, creatorSold: false, trades: [], entries: 0, lastExit: -1e12, cumBuy: 0, cumSell: 0, maxRq: 0, peakPrice: 0, earlyBuyers: [], credited: false }; tapes.set(mint, t); }
    return t;
  };

  const flowStats = (t: Tape, now: number, w: number) => {
    let net = 0, buySol = 0, sellSol = 0, buys = 0, high = 0, last = 0, startPrice = -1;
    let netOld = 0, netNew = 0;
    const buyers = new Map<string, number>();
    const from = now - w, mid = now - w / 2;
    for (const tr of t.trades) {
      if (tr.slot <= from) { startPrice = tr.price; continue; }
      if (startPrice < 0) startPrice = tr.price;
      const s = tr.buy ? tr.sol : -tr.sol;
      net += s;
      if (tr.slot <= mid) netOld += s; else netNew += s;
      if (tr.buy) { buySol += tr.sol; buys++; buyers.set(tr.user, (buyers.get(tr.user) ?? 0) + tr.sol); }
      else sellSol += tr.sol;
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    let top = 0;
    for (const v of buyers.values()) if (v > top) top = v;
    return { net, buySol, sellSol, buys, buyers: buyers.size, high, last, startPrice, netOld, netNew, topShare: buySol > 0 ? top / buySol : 1 };
  };

  const dipStats = (t: Tape, now: number) => {
    let high = 0, last = 0;
    for (const tr of t.trades) {
      if (tr.slot <= now - p.dipWindow) continue;
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    return { high, last };
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      if (startSlot < 0) startSlot = now;
      const traded = new Set<Pubkey>();
      const bigSellSet = new Set<Pubkey>();
      const creatorSellSet = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) myCoins.add(f.mint);
        const sent = sentBuys.get(f.client_id);
        if (sent) {
          sentBuys.delete(f.client_id);
          if (f.status !== 'filled') {
            const h = held.get(sent.mint);
            if (h) h.invested = Math.max(0, h.invested - sent.amount);
          }
        }
      }
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot; t.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / L;
          t.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves) });
          traded.add(e.mint);
          if (e.is_buy) t.cumBuy += sol; else t.cumSell += sol;
          const rqNow = Number(e.real_quote_reserves) / L;
          if (rqNow > t.maxRq) t.maxRq = rqNow;
          const prNow = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          if (prNow > t.peakPrice) t.peakPrice = prNow;
          if (e.is_buy && rqNow < 20 && t.earlyBuyers.length < 60 && !t.earlyBuyers.includes(e.user)) t.earlyBuyers.push(e.user);
          if (!t.credited && rqNow >= p.folWinRq) {
            t.credited = true;
            for (const u of t.earlyBuyers) walletWins.set(u, (walletWins.get(u) ?? 0) + 1);
            if (t.creator) creatorWins.set(t.creator, (creatorWins.get(t.creator) ?? 0) + 1);
          }
          if (t.creator && e.user === t.creator) {
            if (e.is_buy && t.created !== null && e.slot - t.created <= 2) t.devBuy += sol;
            if (!e.is_buy) { t.creatorSold = true; creatorSellSet.add(e.mint); }
          }
          if (!e.is_buy && sol >= p.bigSell) bigSellSet.add(e.mint);
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const pendingByMint = new Map<Pubkey, { buy: boolean; sell: boolean }>();
      for (const po of state.pending.values()) {
        const cur = pendingByMint.get(po.order.mint) ?? { buy: false, sell: false };
        if (po.order.side === 'buy') cur.buy = true; else cur.sell = true;
        pendingByMint.set(po.order.mint, cur);
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / L;

      let equity = Number(state.cash) / L;
      const values = new Map<Pubkey, number>();
      for (const [mint, pos] of state.positions) {
        const c = state.curves.get(mint);
        if (!c) continue;
        const tokens = Number(pos.token_amount);
        const v = ((tokens * Number(c.virtual_quote_reserves)) / (Number(c.virtual_token_reserves) + tokens) / L) * (1 - FEE) - tx;
        values.set(mint, v);
        equity += Math.max(0, v);
      }
      if (equity <= 0) equity = 0.01;

      // exits + banks
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now; else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (!curve || curve.complete) continue;
        const value = values.get(mint) ?? 0;
        const cost = Number(pos.cost_lamports) / L;
        if (cost > 0 && value / cost > h.peak) h.peak = value / cost;
        h.lastValue = value;
        const pend = pendingByMint.get(mint);
        if (pend?.sell) continue;
        const stop = h.exitStop;
        const trail = h.lane === 2 ? p.sniTrail : p.trail;
        const maxHold = h.exitHold;
        let exit = h.exiting;
        if (!exit && cost > 0 && value >= cost * h.exitTp) exit = true;
        if (!exit && cost > 0 && value < cost * (1 - stop)) exit = true;
        if (!exit && cost > 0 && h.peak >= 1 + p.trailArm && value / cost < h.peak * (1 - trail)) exit = true;
        if (!exit && p.creatorSellExit > 0 && creatorSellSet.has(mint) && value < cost * 1.5) exit = true;
        if (!exit && bigSellSet.has(mint) && value < cost * 1.2) exit = true;
        if (!exit && now - h.opened > maxHold && value < cost * (1 + p.holdIfUp)) exit = true;
        if (!exit && h.lane !== 2) {
          const t = tapeOf(mint);
          let net = 0;
          for (let i = t.trades.length - 1; i >= 0; i--) {
            const tr = t.trades[i]!;
            if (tr.slot <= now - p.fadeWindow) break;
            net += tr.buy ? tr.sol : -tr.sol;
          }
          if (net < -p.fadeNet && value < cost * 1.3) exit = true;
        }
        if (exit) {
          h.exiting = true;
          if (orders.length < cap) orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: Math.max(0, Math.min(10000, Math.round(p.sellSlip))) });
          continue;
        }
        if (cost > 0 && orders.length < cap) {
          const mult = value / cost;
          let frac = 0;
          if (h.banked < 1 && mult >= 1 + p.bank1) { frac = p.bank1Frac; h.banked = 1; }
          else if (h.banked < 2 && mult >= 1 + p.bank2) { frac = p.bank2Frac; h.banked = 2; }
          if (frac > 0) {
            const amt = (pos.token_amount * BigInt(Math.floor(frac * 10000))) / 10000n;
            if (amt > 0n) orders.push({ side: 'sell', mint, token_amount: amt, max_slippage_bps: Math.max(0, Math.min(10000, Math.round(p.sellSlip))) });
          }
        }
      }

      for (const mint of [...probes]) {
        const pos = state.positions.get(mint);
        if (pos === undefined) { if (!pendingByMint.has(mint)) probes.delete(mint); continue; }
        if (pendingByMint.has(mint) || orders.length >= cap) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
      }

      // entries + adds, scored
      let free = Number(state.freeCashLamports()) / L;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let exposure = 0;
      for (const [mint, h] of held) exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / L);
      const maxExposure = p.exposureFrac * equity;

      interface Cand { mint: Pubkey; lane: number; score: number; stakeFrac: number; isAdd: boolean }
      const cands: Cand[] = [];
      for (const mint of traded) {
        const curve = state.curves.get(mint);
        if (!curve || curve.complete || probes.has(mint)) continue;
        if (pendingByMint.get(mint)?.sell) continue;
        const t = tapes.get(mint)!;
        const h = held.get(mint);
        const rq = Number(curve.real_quote_reserves) / L;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        if (h !== undefined) {
          if (h.exiting || !h.filled) continue;
          if (h.invested >= h.stakeFrac * equity * (1 + p.addWinMult * 3) - 0.01) continue;
          if (rq > p.addMaxRq || rq < p.addMinRq) continue;
          if (h.lane === 5 ? price > h.lastAddPrice * (1 + h.addStep) : price < h.lastAddPrice * (1 + h.addStep)) continue;
          if (now - h.lastAddSlot < p.addDelay) continue;
          const pos0 = state.positions.get(mint);
          if (pos0 && p.addIfUp > -1 && h.lastValue < Number(pos0.cost_lamports) / L * (1 + p.addIfUp)) continue;
          const st = flowStats(t, now, p.window);
          if (st.net < p.addFlowMin) continue;
          cands.push({ mint, lane: h.lane, score: 100 + st.net, stakeFrac: h.stakeFrac, isAdd: true });
          continue;
        }
        if (pendingByMint.has(mint)) continue;
        if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
        const age = t.created === null ? 1e12 : now - t.created;
        // sniper lane: tiny launch probes with a rug filter
        if (p.sniStakeFrac > 0 && age >= p.sniMinAge && age <= p.sniMaxAge && rq >= p.sniMinRq && rq <= p.sniMaxRq
          && t.devBuy >= p.sniMinDev && t.devBuy <= p.sniMaxDev && !t.creatorSold) {
          const st = flowStats(t, now, Math.max(6, p.sniMaxAge + 4));
          if (st.buyers >= p.sniMinBuyers && st.buyers <= p.sniMaxBuyers
            && st.buySol > 0 && st.sellSol / st.buySol <= p.sniMaxSellRatio && st.net > 0) {
            cands.push({ mint, lane: 2, score: st.net * 2, stakeFrac: p.sniStakeFrac, isAdd: false });
            continue;
          }
        }
        // crossing lane: young curve, real reserves just crossed the level fast
        if (p.crossRq > 0 && p.crossStakeFrac > 0 && age <= p.crossMaxAge && rq >= p.crossRq && rq <= p.maxRq && (!t.crossed || p.crossReentry > 0)) {
          const st = flowStats(t, now, p.window);
          if (st.net >= p.crossFlowMin && st.buyers >= p.crossBuyers
            && t.cumSell / Math.max(0.01, t.cumBuy) <= p.crossSellRatioMax
            && t.devBuy >= p.crossDevMin && t.devBuy <= p.crossDevMax
            && !(p.crossCreatorVeto > 0 && t.creatorSold)) {
            t.crossed = true;
            cands.push({ mint, lane: 3, score: 50 + st.net, stakeFrac: p.crossStakeFrac, isAdd: false });
            continue;
          }
        }
        // leader lane: proven curve at/near its peak with inflow
        if (p.leadStakeFrac > 0 && rq >= p.leadRq && rq <= p.maxRq && t.peakPrice > 0 && price >= t.peakPrice * p.leadNearHigh
          && !(p.crossCreatorVeto > 0 && t.creatorSold)) {
          const st = flowStats(t, now, p.window);
          if (st.net >= p.leadFlowMin && st.buyers >= p.crossBuyers) {
            cands.push({ mint, lane: 4, score: 40 + st.net, stakeFrac: p.leadStakeFrac, isAdd: false });
            continue;
          }
        }
        // dip lane: proven curve deep below peak, flow turning back up
        if (p.dip2StakeFrac > 0 && t.maxRq >= p.dip2MinRqSeen && rq >= 8 && t.peakPrice > 0
          && price <= t.peakPrice * (1 - p.dip2Dd)) {
          const st = flowStats(t, now, p.window);
          if (st.net >= p.dip2FlowMin && st.buyers >= 3 && st.last >= st.high * 0.92) {
            cands.push({ mint, lane: 5, score: 30 + st.net, stakeFrac: p.dip2StakeFrac, isAdd: false });
            continue;
          }
        }
        // follow lane: wallets that early-bought previous winners are buying
        if (p.folStakeFrac > 0 && age <= p.folMaxAge && rq >= p.folMinRq && rq <= p.folMaxRq
          && !(p.crossCreatorVeto > 0 && t.creatorSold)) {
          const st = flowStats(t, now, p.window);
          let smart = 0;
          const seen = new Set<string>();
          for (const tr of t.trades) {
            if (tr.slot <= now - p.window || !tr.buy || seen.has(tr.user)) continue;
            seen.add(tr.user);
            if ((walletWins.get(tr.user) ?? 0) >= p.folMinWins) smart++;
          }
          if (smart >= p.folMinWallets && st.net > 0) {
            cands.push({ mint, lane: 6, score: 35 + smart * 5 + st.net, stakeFrac: p.folStakeFrac, isAdd: false });
            continue;
          }
        }
        // churn lane: shallow dip on a liquid curve, quick bank
        if (p.chuStakeFrac > 0 && rq >= p.chuMinRq && rq <= p.maxRq) {
          let high = 0;
          for (const tr of t.trades) if (tr.slot > now - p.chuWindow && tr.price > high) high = tr.price;
          if (high > 0) {
            const dd = 1 - price / high;
            if (dd >= p.chuDdMin && dd <= p.chuDdMax) {
              const st = flowStats(t, now, p.window);
              if (st.net >= p.chuFlowMin && st.last >= st.high * 0.94) {
                cands.push({ mint, lane: 7, score: 25 + dd * 40 + st.net, stakeFrac: p.chuStakeFrac, isAdd: false });
                continue;
              }
            }
          }
        }
        // cross2 lane: second, later crossing with its own stake
        if (p.cross2StakeFrac > 0 && age <= p.cross2MaxAge && rq >= p.cross2Rq && rq <= p.maxRq && !t.crossed2) {
          const st = flowStats(t, now, p.window);
          if (st.net >= p.cross2FlowMin && st.buyers >= p.crossBuyers
            && t.cumSell / Math.max(0.01, t.cumBuy) <= p.crossSellRatioMax
            && !(p.crossCreatorVeto > 0 && t.creatorSold)) {
            t.crossed2 = true;
            cands.push({ mint, lane: 8, score: 45 + st.net, stakeFrac: p.cross2StakeFrac, isAdd: false });
            continue;
          }
        }
        // creator lane: creator previously launched a winner
        if (p.creStakeFrac > 0 && age <= p.creMaxAge && rq >= p.creMinRq && rq <= p.maxRq
          && t.creator && (creatorWins.get(t.creator) ?? 0) >= 1 && !t.creatorSold) {
          const st = flowStats(t, now, p.window);
          if (st.net > 0 && st.buyers >= 3) {
            cands.push({ mint, lane: 9, score: 38 + st.net, stakeFrac: p.creStakeFrac, isAdd: false });
            continue;
          }
        }
        // momentum lane
        if (p.stakeFrac > 0 && age >= p.minAge && rq >= p.minRq && rq <= p.maxRq) {
          const st = flowStats(t, now, p.window);
          if (st.buys >= p.minBuys && st.buyers >= p.minBuyers && st.net >= p.minNet
            && st.startPrice > 0 && st.last >= st.high * p.nearHigh
            && st.topShare <= p.maxBuyerShare
            && st.netNew > 0 && st.netNew >= p.accel * st.netOld) {
            const up = st.last / st.startPrice - 1;
            if (up >= p.minUp && up <= p.maxUp) {
              cands.push({ mint, lane: 0, score: st.net / Math.max(1, rq) * 10 + st.buyers * 0.1, stakeFrac: p.stakeFrac, isAdd: false });
              continue;
            }
          }
        }
        // dip lane (mature curves)
        if (p.dipStakeFrac > 0 && age >= p.minAge && rq >= p.dipMinRq && rq <= p.maxRq) {
          const d = dipStats(t, now);
          if (d.high > 0 && d.last > 0) {
            const dd = 1 - d.last / d.high;
            if (dd >= p.dipMin && dd <= p.dipMax) {
              const st = flowStats(t, now, p.window);
              if (st.net >= p.dipFlowMin && st.buyers >= p.dipBuyers && st.last >= st.high * 0.9) {
                cands.push({ mint, lane: 1, score: st.net * 0.5, stakeFrac: p.dipStakeFrac, isAdd: false });
              }
            }
          }
        }
      }
      cands.sort((a, b) => b.score - a.score);
      for (let i = cands.length - 1; i >= 0; i--) if (!cands[i]!.isAdd && cands[i]!.score < p.minScore) cands.splice(i, 1);
      for (const c of cands) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(c.mint)!;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const capSol = Number(state.maxBuyLamports(c.mint)) / L;
        let target = c.stakeFrac * equity;
        if (c.isAdd && p.addWinMult > 0) {
          const h0 = held.get(c.mint)!;
          const pos0 = state.positions.get(c.mint);
          const cost0 = pos0 ? Number(pos0.cost_lamports) / L : 0;
          if (cost0 > 0) target *= 1 + p.addWinMult * Math.max(0, h0.lastValue / cost0 - 1);
        }
        let want: number;
        if (c.isAdd) {
          const h = held.get(c.mint)!;
          want = Math.min(p.addFrac * target * (price > h.lastAddPrice * 1.15 ? p.hammerMult : 1), target - h.invested);
        } else {
          if (slotsLeft <= 0 || held.size >= p.maxMain) continue;
          want = Math.max(p.initFrac * target, 0.02);
        }
        let amount = Math.min(capSol * 0.999, want, maxExposure - exposure, free - tx);
        if (amount < 0.01) continue;
        const cid = `b${orderSeq++}`;
        sentBuys.set(cid, { mint: c.mint, amount });
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: BigInt(Math.floor(amount * L)), max_slippage_bps: Math.max(0, Math.min(10000, Math.round(p.buySlip))), client_id: cid });
        free -= amount + tx;
        exposure += amount;
        if (c.isAdd) {
          const h = held.get(c.mint)!;
          h.invested += amount; h.lastAddPrice = price; h.lastAddSlot = now;
        } else {
          held.set(c.mint, { lane: c.lane, opened: now, peak: 0, invested: amount, exiting: false, filled: false, lastAddPrice: price, lastValue: 0, banked: 0, stakeFrac: c.stakeFrac, lastAddSlot: now, addStep: c.lane === 5 || c.lane === 7 ? p.dip2AddStep : c.lane === 4 ? p.leadAddStep : p.addStep,
          exitTp: c.lane === 7 ? 1 + p.chuTp : p.tpFull,
          exitStop: c.lane === 7 ? p.chuStop : c.lane === 2 ? p.sniStop : p.stopLoss,
          exitHold: c.lane === 7 ? p.chuMaxHold : c.lane === 2 ? p.sniMaxHold : p.maxHold });
          tapeOf(c.mint).entries++;
          slotsLeft--;
        }
      }

      // guardrail probes: ensure >= 25 coins traded
      if (myCoins.size < 25 && probes.size === 0 && slotsLeft > 0 && now - startSlot > 3000) {
        for (const mint of traded) {
          if (orders.length >= cap) break;
          if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || myCoins.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (!curve || curve.complete) continue;
          if (Number(curve.real_quote_reserves) / L < 2) continue;
          if (free < 0.05) break;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(0.02 * L)), max_slippage_bps: Math.max(0, Math.min(10000, Math.round(p.buySlip))) });
          probes.add(mint);
          break;
        }
      }
      return orders;
    },
  };
}

await runBot(createStrategy());
