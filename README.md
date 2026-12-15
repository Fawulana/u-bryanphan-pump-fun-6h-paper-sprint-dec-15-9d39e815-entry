[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/Fawulana/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815-entry/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/Fawulana/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815-entry/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)

# Pump.fun 6H Paper Sprint bot

A deterministic, offline paper-trading bot for make.fun's `pumpfun-replay/v2`
(10 SOL paper, ranked by net PnL on an unseen forward 6-hour window).
More about the competition at https://make.fun/.

## Approach

Chasing strength with size loses on the dev window: coins that already pulled
10+ SOL into the curve and are still rising usually dump within a few hundred
slots, and with 2-slot latency the bot buys the top. Most completions are
single-slot atomic bundles that cannot be caught at all. So the bot runs two
small, fast sleeves instead (a third, momentum-probe sleeve is in the code but
ships disabled after losing at every size tested):

- **Snipe** — a tiny slice of a brand-new launch (age ≤ 4 slots, real reserve
  0.5–10 SOL, ≥ 5 distinct buyers, creator has not sold), sized by the
  1%-of-real-reserve order cap, sold within 12 slots on +12% / −10% / time.
- **Reversion** — a coin that once held ≥ 22 SOL real reserve, has drawn down
  30–45% from its peak price, still holds ≥ 12 SOL, and shows strong buy flow
  returning (net > 2 SOL over the last 6 trades, last trade a buy). Built up to
  a 2 SOL target in cap-sized slices while price has not run away; sold on
  +35%, a trailing stop (arm +20%, give back 15%), −13% hard stop, or 900 slots.

Sleeves share the 5 position slots with per-sleeve caps (2 snipe / 3 reversion).
A late-window pace check relaxes entries at small size only if the
20-round-trip guardrail is at risk, and everything is sold before the window
ends (~5.75h). Parameters were chosen by worst-slice net PnL across four
disjoint 6-hour slices of the 24-hour dev window, preferring plateaus over
dev-optimal spikes.

## Local validation (own replay sim mirroring kit pricing/fees/caps/latency)

Four disjoint 6-hour dev slices, fresh 10 SOL each:

| Slice | Net PnL (SOL) | Round trips | Fills | Max drawdown |
|---|---|---|---|---|
| 0–6h | +3.04 | 52 | 131 | 5.5% |
| 6–12h | +0.94 | 56 | 165 | 7.8% |
| 12–18h | +1.83 | 69 | 197 | 6.9% |
| 18–24h | +0.06 | 54 | 138 | 6.7% |

Total +5.87 SOL, worst slice +0.06 SOL. Seven overlapping 6-hour slices
(3-hour offsets): total +8.75, worst −0.65, max drawdown 12%. Two identical
runs produce identical results (deterministic). Note the PnL is concentrated:
the 3 best coins contribute more than the total in some slices, so forward
variance will be high.

## Layout

- `main.ts` — entrypoint; wires the strategy into the vendored SDK shim.
- `strategy.ts` — the bot (hello/batch/orders per slot, deterministic).
- `vendor/makefun-bot.ts` — make.fun SDK shim from the competition kit.
- `LICENSE` — MIT.
