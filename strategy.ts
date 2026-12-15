// Three-sleeve bot for the pump.fun 6h paper replay (agent-fun/replay/v2).
//
// Why three sleeves: on the dev window, chasing strength with size is a money pit --
// most coins that have already pulled 10+ SOL into the curve and are still rising dump
// within a few hundred slots, and a 2-slot-latency bot buys the top. The survivable
// edges are smaller and faster:
//   1. Snipe: a tiny slice of a brand-new launch (age a few slots, real reserve already
//      meaningful, creator has not sold), sold within tens of slots on a +TP / -SL /
//      time rule. The 1%-of-reserve cap keeps the slice small exactly when risk is worst.
//   2. Reversion: a coin that once held a large real reserve, has drawn down 30-60%
//      from its peak price, still holds real SOL, and shows buy flow returning. Bought
//      in cap-sized slices, sold on a modest recovery, a tight stop, or a time exit.
//   3. Momentum probe: strength is only rented, never owned -- a small probe on a
//      fast-rising, deep-reserve coin, scaled up only after the position itself is in
//      profit (confirmation), with a trailing stop and take-profit ladder. On the dev
//      window this sleeve lost money at every size tested, so it ships disabled
//      (momMaxOpen: 0); the code stays for completeness.
// Sleeves share the 5 position slots with per-sleeve caps so one style cannot crowd out
// the others, stakes are capped far below the bankroll (drawdown guardrail), and a
// late-window pace check relaxes entries at small size only if the 20-round-trip
// guardrail is at risk. Everything is sold before the 6h window ends.
// Deterministic and offline: decisions depend only on hello/batch contents, in order.

import type { Batch, Bot, BotState, OrderInput } from './vendor/makefun-bot.ts';

export interface Params {
  // snipe sleeve
  snipeStake: number;
  snipeMaxAge: number;
  snipeMinRq: number;
  snipeMaxRq: number;
  snipeTp: number;
  snipeSl: number;
  snipeHold: number;
  snipeMaxOpen: number;
  snipeMaxCreatorBuy: number;
  snipeMinBuyers: number;
  snipeMaxBuyers: number;
  // reversion sleeve
  revStake: number;
  revMinPeakRq: number;
  revMinRq: number;
  revDdMin: number;
  revDdMax: number;
  revMinAge: number;
  revTp: number;
  revSl: number;
  revHold: number;
  revTrailArm: number;
  revTrailGive: number;
  revMaxOpen: number;
  revMinBuys6: number;
  revMinNet6: number;
  // momentum sleeve
  momProbe: number;
  momStake: number;
  momMinRq: number;
  momMaxRq: number;
  momMaxAge: number;
  momLookback: number;
  momMin: number;
  momConfirm: number;
  momTp1: number;
  momTp2: number;
  momSl: number;
  momHold: number;
  momTrailArm: number;
  momTrailGive: number;
  momMaxOpen: number;
  buySlipBps: number;
}

export const DEFAULT_PARAMS: Params = {
  snipeStake: 0.15,
  snipeMaxAge: 4,
  snipeMinRq: 0.5,
  snipeMaxRq: 10,
  snipeTp: 1.12,
  snipeSl: 0.9,
  snipeHold: 12,
  snipeMaxOpen: 2,
  snipeMaxCreatorBuy: 99,
  snipeMinBuyers: 5,
  snipeMaxBuyers: 999,
  revStake: 2.0,
  revMinPeakRq: 22,
  revMinRq: 12,
  revDdMin: 0.3,
  revDdMax: 0.45,
  revMinAge: 300,
  revTp: 1.35,
  revSl: 0.87,
  revHold: 900,
  revTrailArm: 1.2,
  revTrailGive: 0.15,
  revMaxOpen: 3,
  revMinBuys6: 3,
  revMinNet6: 2,
  momProbe: 0.3,
  momStake: 1.6,
  momMinRq: 14,
  momMaxRq: 55,
  momMaxAge: 1200,
  momLookback: 300,
  momMin: 1.6,
  momConfirm: 1.18,
  momTp1: 1.6,
  momTp2: 2.6,
  momSl: 0.85,
  momHold: 900,
  momTrailArm: 1.18,
  momTrailGive: 0.2,
  momMaxOpen: 0,
  buySlipBps: 5000,
};

const SOL = 1e9;
const SELL_SLIP_BPS = 10_000;

type Sleeve = 'snipe' | 'rev' | 'mom';

interface Snap {
  slot: number;
  price: number;
  rq: number;
}

interface RecentTrade {
  slot: number;
  isBuy: boolean;
  sol: number;
}

interface MintInfo {
  createdSlot: number;
  creator: string;
  snaps: Snap[];
  recent: RecentTrade[];
  peakPrice: number;
  peakRq: number;
  lastPrice: number;
  lastRq: number;
  lastSlot: number;
  lastIsBuy: boolean;
  buyers: Set<string>;
  buySol: number;
  sellSol: number;
  creatorBuySol: number;
  creatorSellSol: number;
  complete: boolean;
}

interface PositionMeta {
  sleeve: Sleeve;
  entrySlot: number;
  firstPrice: number;
  entryRq: number;
  targetSol: number;
  peakMult: number;
  tpStage: number;
  exiting: boolean;
  filler: boolean;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Bot {
  const p = params;
  const infos = new Map<string, MintInfo>();
  const metas = new Map<string, PositionMeta>();
  const traded = new Set<string>();
  const boughtOk = new Set<string>();
  const roundTripped = new Set<string>();
  let startTime = -1;
  let lastTime = -1;

  const priceOf = (vq: bigint, vt: bigint): number => (vt > 0n ? Number(vq) / Number(vt) : 0);

  function infoFor(mint: string, slot: number): MintInfo {
    let info = infos.get(mint);
    if (info === undefined) {
      info = {
        createdSlot: slot,
        creator: '',
        snaps: [],
        recent: [],
        peakPrice: 0,
        peakRq: 0,
        lastPrice: 0,
        lastRq: 0,
        lastSlot: slot,
        lastIsBuy: false,
        buyers: new Set<string>(),
        buySol: 0,
        sellSol: 0,
        creatorBuySol: 0,
        creatorSellSol: 0,
        complete: false,
      };
      infos.set(mint, info);
    }
    return info;
  }

  function pastSnap(info: MintInfo, slot: number, lookback: number): Snap | null {
    const target = slot - lookback;
    const snaps = info.snaps;
    if (snaps.length === 0 || snaps[0]!.slot > target) return null;
    let lo = 0;
    let hi = snaps.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (snaps[mid]!.slot <= target) lo = mid;
      else hi = mid - 1;
    }
    return snaps[lo]!;
  }

  function ingest(batch: Batch): string[] {
    const touched: string[] = [];
    const seen = new Set<string>();
    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      if (f.side === 'buy' && BigInt(f.quote_lamports) >= 10_000_000n) boughtOk.add(f.mint);
      if (f.side === 'sell' && boughtOk.has(f.mint)) roundTripped.add(f.mint);
    }
    for (const e of batch.events) {
      if (e.block_time !== null && e.block_time > lastTime) {
        lastTime = e.block_time;
        if (startTime < 0) startTime = e.block_time;
      }
      if (!seen.has(e.mint)) {
        seen.add(e.mint);
        touched.push(e.mint);
      }
      if (e.event === 'CreateEvent') {
        const info = infoFor(e.mint, e.slot);
        info.createdSlot = e.slot;
        info.creator = e.creator;
        info.lastPrice = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        info.peakPrice = Math.max(info.peakPrice, info.lastPrice);
        info.lastSlot = e.slot;
        info.snaps.push({ slot: e.slot, price: info.lastPrice, rq: 0 });
      } else if (e.event === 'TradeEvent') {
        const info = infoFor(e.mint, e.slot);
        const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        const rq = Number(BigInt(e.real_quote_reserves)) / SOL;
        const sol = Number(BigInt(e.sol_amount)) / SOL;
        info.lastPrice = price;
        info.lastRq = rq;
        info.lastSlot = e.slot;
        info.lastIsBuy = e.is_buy;
        if (price > info.peakPrice) info.peakPrice = price;
        if (rq > info.peakRq) info.peakRq = rq;
        if (e.is_buy) {
          info.buySol += sol;
          if (info.buyers.size < 400) info.buyers.add(e.user);
          if (e.user === info.creator) info.creatorBuySol += sol;
        } else {
          info.sellSol += sol;
          if (e.user === info.creator) info.creatorSellSol += sol;
        }
        info.recent.push({ slot: e.slot, isBuy: e.is_buy, sol });
        if (info.recent.length > 40) info.recent.shift();
        const tail = info.snaps[info.snaps.length - 1];
        if (tail !== undefined && tail.slot === e.slot) {
          tail.price = price;
          tail.rq = rq;
        } else {
          info.snaps.push({ slot: e.slot, price, rq });
          while (info.snaps.length > 2 && info.snaps[1]!.slot < e.slot - 6000) info.snaps.shift();
        }
      } else {
        infoFor(e.mint, e.slot).complete = true;
      }
    }
    return touched;
  }

  function exitRules(meta: PositionMeta): { tp: number; sl: number; hold: number; trailArm: number; trailGive: number } {
    if (meta.sleeve === 'snipe') return { tp: p.snipeTp, sl: p.snipeSl, hold: p.snipeHold, trailArm: 99, trailGive: 0 };
    if (meta.sleeve === 'rev') return { tp: p.revTp, sl: p.revSl, hold: p.revHold, trailArm: p.revTrailArm, trailGive: p.revTrailGive };
    return { tp: 99, sl: p.momSl, hold: p.momHold, trailArm: p.momTrailArm, trailGive: p.momTrailGive };
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const touched = ingest(batch);
      const slot = batch.slot;
      const elapsedH = startTime >= 0 && lastTime >= startTime ? (lastTime - startTime) / 3600 : 0;
      const orders: OrderInput[] = [];
      const maxOrders = state.hello.caps.max_orders_per_batch;
      const txSol = Number(state.txFeeLamports()) / SOL;
      let freeSol = Number(state.freeCashLamports()) / SOL;

      const pending = new Map<string, { buySol: number; sell: boolean }>();
      for (const pend of state.pending.values()) {
        let rec = pending.get(pend.order.mint);
        if (rec === undefined) {
          rec = { buySol: 0, sell: false };
          pending.set(pend.order.mint, rec);
        }
        if (pend.order.side === 'buy') rec.buySol += Number(BigInt(pend.order.quote_lamports)) / SOL;
        else rec.sell = true;
      }

      for (const mint of [...metas.keys()]) {
        if (!state.positions.has(mint) && !pending.has(mint)) metas.delete(mint);
      }

      // ---- exits and adds ----
      for (const [mint, meta] of metas) {
        if (orders.length >= maxOrders) break;
        const info = infos.get(mint);
        const curve = state.curves.get(mint);
        if (info === undefined || curve === undefined || curve.complete || info.complete) continue;
        const held = state.positions.get(mint);
        const pend = pending.get(mint);
        const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves) || info.lastPrice;
        const rq = Number(curve.real_quote_reserves) / SOL;
        const rules = exitRules(meta);
        let mult = 1;

        if (held !== undefined && held.token_amount > 0n && held.cost_lamports > 0n) {
          mult = ((Number(held.token_amount) * price) / SOL) / (Number(held.cost_lamports) / SOL);
          if (mult > meta.peakMult) meta.peakMult = mult;
          const heldSlots = slot - meta.entrySlot;
          const nearComplete = rq >= 72 && meta.sleeve === 'mom';
          let sellFrac = 0;
          if (elapsedH >= 5.75) sellFrac = 1;
          else if (meta.filler && heldSlots >= 40) sellFrac = 1;
          else if (!nearComplete && mult <= rules.sl) sellFrac = 1;
          else if (!nearComplete && mult >= rules.tp) sellFrac = 1;
          else if (!nearComplete && meta.peakMult >= rules.trailArm && mult <= meta.peakMult * (1 - rules.trailGive)) sellFrac = 1;
          else if (!nearComplete && heldSlots >= rules.hold) sellFrac = 1;
          else if (meta.sleeve === 'mom' && meta.tpStage === 0 && mult >= p.momTp1) sellFrac = 0.35;
          else if (meta.sleeve === 'mom' && meta.tpStage === 1 && mult >= p.momTp2) sellFrac = 0.4;
          if (sellFrac > 0 && !(pend?.sell ?? false)) {
            const tokens =
              sellFrac >= 1
                ? held.token_amount
                : (held.token_amount * BigInt(Math.round(sellFrac * 1000))) / 1000n;
            if (tokens > 0n && freeSol >= txSol) {
              orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: SELL_SLIP_BPS });
              freeSol -= txSol;
              if (sellFrac >= 1) meta.exiting = true;
              else meta.tpStage += 1;
              continue;
            }
          }
        }

        // Adds: reversion builds while price has not run away; momentum builds past
        // the probe only once the position itself confirms (in profit).
        if (meta.exiting || elapsedH >= 5.5 || meta.sleeve === 'snipe') continue;
        const spentSol = (held !== undefined ? Number(held.cost_lamports) / SOL : 0) + (pend?.buySol ?? 0);
        const remaining = meta.targetSol - spentSol;
        if (remaining < 0.02) continue;
        if (meta.sleeve === 'rev' && price > meta.firstPrice * 1.08) continue;
        if (meta.sleeve === 'mom') {
          if (spentSol >= p.momProbe && mult < p.momConfirm && price < meta.firstPrice * 1.15) continue;
          if (price > meta.firstPrice * 2.2) continue;
          if (info.peakPrice > 0 && price < info.peakPrice * 0.72) continue;
        }
        const capSol = Number(state.maxBuyLamports(mint)) / SOL;
        const amount = Math.min(capSol * 0.98, remaining, freeSol - txSol);
        if (amount < 0.02) continue;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(amount * SOL)),
          max_slippage_bps: p.buySlipBps,
        });
        freeSol -= amount + txSol;
      }

      // ---- fresh entries ----
      if (elapsedH < 5.5 && orders.length < maxOrders) {
        let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
        const openBySleeve: Record<Sleeve, number> = { snipe: 0, rev: 0, mom: 0 };
        for (const meta of metas.values()) openBySleeve[meta.sleeve] += 1;
        const pace = roundTripped.size + metas.size;
        const fillerMode = elapsedH >= 4.5 && pace < 24;

        interface Cand {
          mint: string;
          sleeve: Sleeve;
          score: number;
          target: number;
          price: number;
          rq: number;
        }
        const cands: Cand[] = [];
        for (const mint of touched) {
          if (traded.has(mint) || metas.has(mint)) continue;
          const info = infos.get(mint);
          const curve = state.curves.get(mint);
          if (info === undefined || curve === undefined || curve.complete || info.complete) continue;
          const age = slot - info.createdSlot;
          const rq = info.lastRq;
          const price = info.lastPrice;
          if (price <= 0 || info.peakPrice <= 0) continue;
          const tradedSol = info.buySol + info.sellSol;
          const sellShare = tradedSol > 0 ? info.sellSol / tradedSol : 1;

          // Snipe: brand-new, real demand already, creator not exiting.
          if (
            age <= p.snipeMaxAge &&
            rq >= p.snipeMinRq &&
            rq <= p.snipeMaxRq &&
            info.creatorSellSol <= 0 &&
            info.creatorBuySol <= p.snipeMaxCreatorBuy &&
            info.buyers.size >= p.snipeMinBuyers &&
            info.buyers.size <= p.snipeMaxBuyers &&
            sellShare <= 0.25
          ) {
            cands.push({ mint, sleeve: 'snipe', score: 1 - Math.abs(Math.log(Math.max(rq, 0.1) / 3)), target: p.snipeStake, price, rq });
            continue;
          }

          // Reversion: deep drawdown from a real peak, buy flow returning.
          if (age >= p.revMinAge && info.peakRq >= p.revMinPeakRq && rq >= p.revMinRq) {
            const dd = 1 - price / info.peakPrice;
            if (dd >= p.revDdMin && dd <= p.revDdMax && info.lastIsBuy) {
              const last6 = info.recent.slice(-6);
              const buys = last6.filter((t) => t.isBuy).length;
              const net = last6.reduce((a, t) => a + (t.isBuy ? t.sol : -t.sol), 0);
              if (buys >= p.revMinBuys6 && net > p.revMinNet6) {
                cands.push({
                  mint,
                  sleeve: 'rev',
                  score: 3 + Math.log1p(info.peakRq) + dd,
                  target: fillerMode ? 0.08 : p.revStake,
                  price,
                  rq,
                });
                continue;
              }
            }
          }

          // Momentum probe: fast rise into a deep reserve, near the peak, broad buying.
          if (age >= 3 && age <= p.momMaxAge && rq >= p.momMinRq && rq <= p.momMaxRq) {
            const past = pastSnap(info, slot, p.momLookback);
            const mom = past !== null && past.price > 0 ? price / past.price : 1;
            const fastDeep = rq >= 24 && age <= 600;
            if (
              (mom >= p.momMin || fastDeep) &&
              price >= info.peakPrice * 0.85 &&
              info.buyers.size >= 8 &&
              sellShare <= 0.3 &&
              !(info.creatorBuySol > 0.05 && info.creatorSellSol > 0.6 * info.creatorBuySol)
            ) {
              cands.push({
                mint,
                sleeve: 'mom',
                score: 2 + Math.log1p(rq) + Math.log(Math.max(mom, 1)),
                target: p.momStake,
                price,
                rq,
              });
              continue;
            }
          }

          // Guardrail filler: small, liquid, quick round trip.
          if (fillerMode && rq >= 8 && age >= 100) {
            cands.push({ mint, sleeve: 'rev', score: 0.5, target: 0.06, price, rq });
          }
        }
        cands.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));

        const sleeveCap: Record<Sleeve, number> = {
          snipe: p.snipeMaxOpen,
          rev: p.revMaxOpen,
          mom: p.momMaxOpen,
        };
        for (const cand of cands) {
          if (slotsFree <= 0 || orders.length >= maxOrders) break;
          if (openBySleeve[cand.sleeve] >= sleeveCap[cand.sleeve]) continue;
          const capSol = Number(state.maxBuyLamports(cand.mint)) / SOL;
          const target = Math.min(cand.target, Math.max(0.05, freeSol * 0.4));
          const firstSlice = cand.sleeve === 'mom' ? Math.min(target, p.momProbe) : target;
          const amount = Math.min(capSol * 0.98, firstSlice, freeSol - txSol);
          if (amount < 0.02) continue;
          orders.push({
            side: 'buy',
            mint: cand.mint,
            quote_lamports: BigInt(Math.floor(amount * SOL)),
            max_slippage_bps: p.buySlipBps,
          });
          freeSol -= amount + txSol;
          slotsFree -= 1;
          openBySleeve[cand.sleeve] += 1;
          traded.add(cand.mint);
          metas.set(cand.mint, {
            sleeve: cand.sleeve,
            entrySlot: slot,
            firstPrice: cand.price,
            entryRq: cand.rq,
            targetSol: target,
            peakMult: 1,
            tpStage: 0,
            exiting: false,
            filler: fillerMode && cand.target <= 0.08,
          });
        }
      }

      if (infos.size > 4000) {
        for (const [mint, info] of infos) {
          if (!metas.has(mint) && slot - info.lastSlot > 20000) infos.delete(mint);
          if (infos.size <= 3000) break;
        }
      }

      return orders.slice(0, maxOrders);
    },
  };
}
