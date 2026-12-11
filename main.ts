// The grader runs `node /bot/main.ts`. Nothing is decided here: the bot is strategy.ts, wired to the
// kit's own agent-fun/replay/v2 shim, which is vendored unchanged under vendor/.

import { runBot as startBot } from './vendor/agentfun-bot.ts';
import { makeStrategy as buildStrategy, DEFAULT as PARAMS } from './strategy.ts';

const bot = buildStrategy(PARAMS);

await startBot(bot);
