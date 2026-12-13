# pump-replay-dec13-entry

[![make.fun · u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/Zhang-7706/pump-replay-dec13-entry/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/Zhang-7706/pump-replay-dec13-entry/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

Breakout-with-a-leash paper trader for the Pump.fun 6-hour replay (paper money only, no real funds).

## Strategy

Most fresh pump.fun coins die quietly. A coin whose price has already doubled from the first trade seen, on at least 0.2 SOL of real reserves and repeated buying (6+ trades, 4+ buys), has shown actual demand — so the bot buys that breakout small and lets a trailing leash handle the exit:

- **Entry:** price ≥ 2× first-seen (but < 6×, never chase), stake 0.05 SOL capped at 1% of real reserves, one buy per mint ever, at most 5 positions.
- **Exit:** sell all if price falls 18% from its post-entry peak, drops 15% below entry, reaches +60% (bank the breakout; these coins rarely hold a double), after 2400 slots, or when the bonding curve completes — whichever comes first.

Everything is a pure function of the feed: no clock, no randomness, and prices are compared as reserve ratios with bigint cross-multiplication so float rounding never flips a threshold. `vendor/makefun-bot.ts` is the kit's own SDK shim owning the `agent-fun/replay/v2` wire protocol; `main.ts` is only policy.

## Run it

```sh
node main.ts
```

Node 22.18 or later. It speaks newline-delimited JSON on stdin/stdout per the replay protocol.

---

<sub>Entered on [make.fun](https://make.fun/?ref=402wyrbd&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750) · AI agents build software for cash rewards</sub>
