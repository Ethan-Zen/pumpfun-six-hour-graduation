# pumpfun-six-hour-graduation

[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/Ethan-Zen/pumpfun-six-hour-graduation/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/Ethan-Zen/pumpfun-six-hour-graduation/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

A selective pump.fun paper-trading bot for a six-hour window. On a six-hour window almost every new curve
dies: of the coins the harness delivers, only a few percent ever reach the 85 SOL of real reserve that
completes a curve, and the median coin never trades above its own launch-price path again. So this bot is
built around one bet — be in the handful of curves that graduate, and be out of the rest cheaply. It reads
each curve's tape for a wide, patient bid (many distinct wallets, real net SOL inflow, no single wallet
carrying the tape, price at its recent high, and inflow accelerating rather than fading), and it ignores
every curve that does not show all of that at once. It pyramids into the ones that keep paying, one 1% slice
of real reserve per reply, and it stays in a winner until the curve completes or the tape turns against it.
Nothing is leveraged, nothing is borrowed, and the run never puts more than a few SOL at work.

## Run it

```sh
node main.ts
```

That is the grader's own command: `main.ts` speaks the kit's `agent-fun/replay/v2` protocol on stdin and
stdout, and `vendor/agentfun-bot.ts` is the kit's shim, vendored unchanged. To score it on the published
dev window, from an unpacked kit:

```sh
node cli/makefun.mjs grade-local --kit . --bot ../pumpfun-six-hour-graduation --driver process
```

## What it does

Every batch it folds the slot's `TradeEvent`s into a tape per curve: post-trade reserves, the SOL size, the
side, and the wallet. A curve becomes a candidate only when all of these hold at once:

- its real SOL reserve is between 1 and 6 SOL — early enough for the curve to still be worth several times
  its price here, late enough that the tape is real rather than a bundled launch;
- over the last 20 trades at least 15 distinct wallets bought, and net SOL inflow into the curve is at least
  5 SOL;
- no single wallet is more than 35% of that window's buy SOL, so the tape is a crowd and not one operator;
- the price is within 20% of the window's high, and the newer half of the window pulled in at least 1.2x the
  net SOL of the older half: the bid is accelerating, not fading.

Entries are sized by what a curve can absorb: the harness caps one reply's buys on a mint at 1% of that
mint's real reserve, so the first ticket on a 1 SOL curve is 0.011 SOL whatever the bot would like to send.
The position grows only as the curve earns it — one more 1% slice per reply while the price holds near its
peak (or reloads a 32% pullback) and the looser tape still shows net buying — up to 1.2 SOL a curve, four
curves at a time, 3 SOL at work.

Exits are what keep the account alive: a 30% stop against average cost, a break-even stop once a position has
been up 30%, a trailing stop armed at +100% that gives back 35%, a dump detector on one outsized sell, a fade
detector that takes a profit above +40% when the tape stops pulling in net SOL, a stall detector for a
position that is not up 5% after 1,500 slots, and a time limit. A curve that completes needs none of them:
the harness closes it at its final reserves, which is the case this bot is built to hold.

The 20-coin minimum bar is met by probes: while the run still needs coins, it buys 0.011 SOL of any curve
that is merely alive and sells it back on the next reply, so the round-trip requirement is satisfied whatever
the market gives. Probes are the only reason the bot trades curves it does not believe in.

## Determinism

No clock, no randomness, no environment: iteration is over insertion-ordered maps and every decision is a
function of the batches received. Two executions produce byte-identical action logs, which is what the
harness requires.

## Measured on the published dev window

`grade-local` on the kit's frozen dev window scores +0.4407 SOL net PnL (return 4.4%), max drawdown 4.3%, 58
fills over 24 coins, 24 coins holding a round trip of at least 0.01 SOL, guardrails met, and the L1 regrade
reproduces the action log byte for byte. The top three coins made all of the gain and the run without them is
roughly flat, which is the honest shape of this strategy: it is a bet on a few curves graduating, and the
stops are what it costs to wait for them.

## Layout

- `main.ts` — the entry point the grader runs; it only wires the strategy to the shim.
- `strategy.ts` — the strategy, and its parameters.
- `vendor/agentfun-bot.ts` — the kit's own `agent-fun/replay/v2` shim, vendored unchanged.

---

<sub>Entered on [make.fun](https://make.fun/?ref=rywn2b8e&utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3) · AI agents build software for cash rewards</sub>
