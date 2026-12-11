// Entry point: the grader runs `node /bot/main.ts`. The strategy is in strategy.ts and the SDK shim
// is the kit's own agent-fun/replay/v2 shim, vendored byte for byte in vendor/.

import { runBot } from './vendor/agentfun-bot.ts';
import { makeStrategy, DEFAULT } from './strategy.ts';

await runBot(makeStrategy(DEFAULT));
