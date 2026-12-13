// A breakout buyer with a short leash, for the Pump.fun 6h replay.
//
// Most newborn pump.fun coins fade without ever finding buyers. The
// ones worth a paper trade are the exceptions: price already at
// least double the first print we witnessed, backed by real SOL in
// the curve and by several distinct buy trades rather than one
// whale. Those get a small 0.05 SOL ticket — exactly one per mint,
// ever — and then the exit rules take over completely:
//
//   * trailing leash: out if price sinks 18% under its post-entry
//     peak;
//   * hard stop: out if price falls 15% below the entry print;
//   * take-profit: out at +60%, banking the breakout instead of
//     hoping a meme coin holds a double;
//   * clock: out after 2400 slots regardless;
//   * completion: out when the bonding curve finishes.
//
// Sizing guardrails: never more than five positions open (pending
// buys included), never more than 1% of a coin's real reserves in
// one buy (the harness cap), and a 0.01 SOL minimum ticket so the
// round-trip count stays meaningful. The policy is a pure function
// of the event feed — no wall clock, no randomness — and every
// price comparison is done by cross-multiplying reserve ratios in
// bigint, so float rounding can never flip a threshold. The wire
// protocol belongs to the vendored shim in vendor/makefun-bot.ts;
// this file only decides.

import { runBot } from './vendor/makefun-bot.ts';
import type { Batch, OrderInput } from './vendor/makefun-bot.ts';

// Money, in lamports.
const SOL = 1_000_000_000n;
const TICKET = SOL / 20n; // 0.05 SOL aimed at each breakout
const SMALLEST_TICKET = SOL / 100n; // below 0.01 SOL, skip the trade
const RESERVE_MINIMUM = SOL / 5n; // want 0.2 SOL of real reserves

// Portfolio shape.
const POSITION_CAP = 5;
const ORDER_CAP = 8;
const MAX_HOLD_SLOTS = 2400;
const SLIPPAGE_TOLERANCE_BPS = 1200;
// Slots a sent buy may take to show up in the account before we
// treat a missing position as genuinely closed.
const SETTLE_GRACE_SLOTS = 180;

// A curve price, kept as the reserve ratio it came from:
// price = virtual quote reserves / virtual token reserves.
interface ReserveRatio {
  quoteSide: bigint;
  tokenSide: bigint;
}

// Exact percentage tests against a reference print, with no floats:
//   now >= ref * pct/100  <=>  nowQ*refT*100 >= refQ*nowT*pct
function reachedPercent(
  now: ReserveRatio,
  ref: ReserveRatio,
  pct: bigint,
): boolean {
  return now.quoteSide * ref.tokenSide * 100n >= ref.quoteSide * now.tokenSide * pct;
}

function sankToPercent(
  now: ReserveRatio,
  ref: ReserveRatio,
  pct: bigint,
): boolean {
  return now.quoteSide * ref.tokenSide * 100n <= ref.quoteSide * now.tokenSide * pct;
}

// Everything remembered about one mint seen on the feed.
interface TrackedCoin {
  firstPrint: ReserveRatio;
  lastPrint: ReserveRatio;
  realReserveLamports: bigint;
  buyTrades: number;
  allTrades: number;
  curveDone: boolean;
  alreadyTried: boolean;
}

// Bookkeeping for a position we opened (or are opening).
interface OpenTicket {
  entryPrint: ReserveRatio;
  highestPrint: ReserveRatio;
  openedAtSlot: number;
  exitSent: boolean;
}

const tracked = new Map<string, TrackedCoin>();
const tickets = new Map<string, OpenTicket>();

// Fold one batch's events and marks into the tracked state.
function absorb(batch: Batch): void {
  for (const event of batch.events) {
    if (event.event === 'CompleteEvent') {
      const coin = tracked.get(event.mint);
      if (coin) coin.curveDone = true;
      continue;
    }
    if (event.event !== 'TradeEvent') continue;
    const print: ReserveRatio = {
      quoteSide: BigInt(event.virtual_quote_reserves),
      tokenSide: BigInt(event.virtual_token_reserves),
    };
    if (print.tokenSide === 0n) continue;
    const coin = tracked.get(event.mint);
    if (!coin) {
      tracked.set(event.mint, {
        firstPrint: print,
        lastPrint: print,
        realReserveLamports: BigInt(event.real_quote_reserves),
        buyTrades: event.is_buy ? 1 : 0,
        allTrades: 1,
        curveDone: false,
        alreadyTried: false,
      });
    } else {
      coin.lastPrint = print;
      coin.realReserveLamports = BigInt(event.real_quote_reserves);
      coin.allTrades += 1;
      if (event.is_buy) coin.buyTrades += 1;
    }
    liftPeak(event.mint, print);
  }
  // Marks refresh reserves for held mints even when a batch is quiet.
  for (const mark of batch.marks) {
    const coin = tracked.get(mark.mint);
    if (!coin) continue;
    const print: ReserveRatio = {
      quoteSide: BigInt(mark.virtual_quote_reserves),
      tokenSide: BigInt(mark.virtual_token_reserves),
    };
    if (print.tokenSide === 0n) continue;
    coin.lastPrint = print;
    coin.realReserveLamports = BigInt(mark.real_quote_reserves);
    liftPeak(mark.mint, print);
  }
}

// The trailing leash is only honest if the peak never goes stale.
function liftPeak(mint: string, print: ReserveRatio): void {
  const ticket = tickets.get(mint);
  if (ticket && reachedPercent(print, ticket.highestPrint, 100n)) {
    ticket.highestPrint = print;
  }
}

// Why a held position should be sold right now, if it should.
function exitReason(
  coin: TrackedCoin,
  ticket: OpenTicket,
  slot: number,
): string | null {
  if (coin.curveDone) return 'curve complete';
  if (sankToPercent(coin.lastPrint, ticket.highestPrint, 82n)) {
    return 'trailing leash';
  }
  if (reachedPercent(coin.lastPrint, ticket.entryPrint, 160n)) {
    return 'take profit';
  }
  if (sankToPercent(coin.lastPrint, ticket.entryPrint, 85n)) {
    return 'hard stop';
  }
  if (slot - ticket.openedAtSlot >= MAX_HOLD_SLOTS) return 'held too long';
  return null;
}

// Has this coin proven a breakout worth one small ticket?
function breakoutProven(coin: TrackedCoin): boolean {
  if (coin.allTrades < 6 || coin.buyTrades < 4) return false;
  if (coin.realReserveLamports < RESERVE_MINIMUM) return false;
  // Doubled from the first print is the proof of demand...
  if (!reachedPercent(coin.lastPrint, coin.firstPrint, 200n)) return false;
  // ...but a coin already six times up is a chase, not a breakout.
  if (reachedPercent(coin.lastPrint, coin.firstPrint, 600n)) return false;
  return true;
}

// Ticket size after the reserve cap and the cash on hand.
function sizedTicket(coin: TrackedCoin, cashLeft: bigint): bigint {
  let size = TICKET;
  const reserveCap = coin.realReserveLamports / 100n;
  if (size > reserveCap) size = reserveCap;
  if (size > cashLeft) size = cashLeft;
  return size;
}

// Open positions plus buys still inside their settle grace: the
// count the position cap is enforced against.
function effectiveOpenCount(batch: Batch, liveMints: Set<string>): number {
  let count = batch.account.positions.length;
  for (const [mint, ticket] of tickets) {
    if (!liveMints.has(mint) && batch.slot - ticket.openedAtSlot <= SETTLE_GRACE_SLOTS) {
      count += 1;
    }
  }
  return count;
}

function decide(batch: Batch): OrderInput[] {
  absorb(batch);
  const orders: OrderInput[] = [];
  const cash = BigInt(batch.account.cash_lamports);
  const liveMints = new Set(batch.account.positions.map((p) => p.mint));

  // Forget tickets whose position the harness already closed
  // (completion, flattening, a filled sell) — but only once the
  // settle grace has passed, so a just-sent buy that has not
  // appeared in the account yet keeps its exit leash.
  for (const [mint, ticket] of [...tickets.entries()]) {
    if (!liveMints.has(mint) && batch.slot - ticket.openedAtSlot > SETTLE_GRACE_SLOTS) {
      tickets.delete(mint);
    }
  }

  // Exits before entries, always.
  for (const position of batch.account.positions) {
    if (orders.length >= ORDER_CAP) break;
    const coin = tracked.get(position.mint);
    const ticket = tickets.get(position.mint);
    if (!coin || !ticket || ticket.exitSent) continue;
    if (exitReason(coin, ticket, batch.slot) !== null) {
      ticket.exitSent = true;
      orders.push({
        side: 'sell',
        mint: position.mint,
        token_amount: position.token_amount,
        max_slippage_bps: SLIPPAGE_TOLERANCE_BPS,
      });
    }
  }

  // Entries, with pending buys counted against the cap.
  let openCount = effectiveOpenCount(batch, liveMints);
  let committed = 0n;
  for (const [mint, coin] of tracked) {
    if (orders.length >= ORDER_CAP || openCount >= POSITION_CAP) break;
    if (coin.alreadyTried || coin.curveDone || liveMints.has(mint)) continue;
    if (!breakoutProven(coin)) continue;

    const size = sizedTicket(coin, cash - committed);
    if (size < SMALLEST_TICKET) continue;

    coin.alreadyTried = true;
    tickets.set(mint, {
      entryPrint: coin.lastPrint,
      highestPrint: coin.lastPrint,
      openedAtSlot: batch.slot,
      exitSent: false,
    });
    committed += size;
    openCount += 1;
    orders.push({
      side: 'buy',
      mint,
      quote_lamports: size,
      max_slippage_bps: SLIPPAGE_TOLERANCE_BPS,
    });
  }

  return orders;
}

await runBot({ onBatch: (_state, batch) => decide(batch) });
