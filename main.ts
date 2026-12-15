// Pump.fun 6h paper sprint entry: snipe + reversion sleeves (see strategy.ts).
// The grader runs `node /bot/main.ts`; hello/batch/orders flow through the vendored
// make.fun SDK shim, which tracks curves, positions and pending orders per slot.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
