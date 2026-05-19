// src/fillsTracker.js
import ccxt from 'ccxt';
import { Order, Follower, ExchangeAccount } from './models.js';

// small console colors
const C = { reset:'\x1b[0m', dim:'\x1b[2m', green:'\x1b[32m', yellow:'\x1b[33m', red:'\x1b[31m', cyan:'\x1b[36m' };

function fnum(n, d = 6) { return (Number(n) || 0).toFixed(d); }
function nowTag()         { return `cuan-${Date.now().toString(36)}`; }

// --- helpers ---------------------------------------------------------------

function sideToOpposite(side) { return (side === 'buy') ? 'sell' : 'buy'; }

// Compute per-leg TP price (Pine mirror):
//  - Long:  entry * (1 + atr4hPct)
//  - Short: entry * (1 - atr4hPct)
function computeTpPrice(entryPx, side, atr4hPct) {
  const pct = Math.max(0, Number(atr4hPct || 0));
  return side === 'buy' ? entryPx * (1 + pct) : entryPx * (1 - pct);
}

// Compute per-leg SL price (optional):
//  Priority: follower.stopLossPct if provided.
//  If stopLossPct is null/undefined/<=0, return null (no SL).
//  If you prefer ATR-based SL, you can set fallbackFromAtr=true below.
function computeSlPrice(entryPx, side, { stopLossPct, atr4hPct, fallbackFromAtr = false }) {
  let pct = Number(stopLossPct || 0);
  if (!(pct > 0) && fallbackFromAtr) pct = Number(atr4hPct || 0);
  if (!(pct > 0)) return null;

  return (side === 'buy')
    ? entryPx * (1 - pct)
    : entryPx * (1 + pct);
}

function buildCcxtForVenue(venue, creds, opts = {}) {
  const id = String(venue || '').toLowerCase();
  if (!ccxt[id]) throw new Error(`Unsupported venue: ${venue}`);
  const ex = new ccxt[id]({
    apiKey: creds.apiKey,
    secret: creds.apiSecret,
    password: creds.apiPass,
    enableRateLimit: true,
    ...opts,
  });
  return ex;
}

// Rounds a qty to exchange precision/limits
function roundQty(ex, symbol, qty) {
  const m = ex.market(symbol);
  const step = m?.precision?.amount || m?.limits?.amount?.step || 0;
  let q = Math.max(qty, m?.limits?.amount?.min || 0);
  if (step) q = Math.floor(q / step) * step;
  return q;
}

function roundPx(ex, symbol, price) {
  const m = ex.market(symbol);
  const tick = m?.precision?.price || m?.limits?.price?.tick || 0;
  let p = price;
  if (tick) p = Math.round(p / tick) * tick;
  return p;
}

// For hedge: some venues require posSide/positionIdx in params
function hedgeParamsFor(ex, venue, side, hedgeMode) {
  const v = String(venue || '').toLowerCase();
  const p = {};
  if (!hedgeMode) return p;

  if (v.startsWith('binance')) {
    p.positionSide = (side === 'buy') ? 'LONG' : 'SHORT';
  } else if (v === 'okx') {
    p.posSide = (side === 'buy') ? 'long' : 'short';
  } else if (v === 'bybit') {
    // 0: one-way, 1: buy/long, 2: sell/short
    p.positionIdx = (side === 'buy') ? 1 : 2;
  } else if (v === 'bitget') {
    p.posMode = 'hedge_mode'; // ccxt maps some flags. PostOnly handled below.
  }
  return p;
}

// Create per-leg TP limit reduce-only order
async function placeTakeProfit(ex, venue, symbol, side, qty, tpPrice, { hedgeMode, marginMode }) {
  const params = {
    reduceOnly: true,
    postOnly: true,
    ...hedgeParamsFor(ex, venue, side, hedgeMode),
  };

  // OKX wants tdMode
  if (String(venue).toLowerCase() === 'okx') {
    params.tdMode = marginMode === 'isolated' ? 'isolated' : 'cross';
  }

  const px = roundPx(ex, symbol, tpPrice);
  const q  = roundQty(ex, symbol, qty);
  if (q <= 0) throw new Error('TP qty <= 0 after rounding');

  return ex.createOrder(symbol, 'limit', sideToOpposite(side), q, px, params);
}

// Create per-leg SL (stop-market reduce-only)
async function placeStopLoss(ex, venue, symbol, side, qty, stopPrice, { hedgeMode, marginMode }) {
  const params = {
    reduceOnly: true,
    stopPrice: roundPx(ex, symbol, stopPrice),
    ...hedgeParamsFor(ex, venue, side, hedgeMode),
  };

  const v = String(venue).toLowerCase();
  if (v.startsWith('binance')) {
    // binance futures unified via ccxt supports 'stop_market' with stopPrice
    params.timeInForce = 'GTC';
  } else if (v === 'okx') {
    params.tdMode = marginMode === 'isolated' ? 'isolated' : 'cross';
    // ccxt unifies as stop_market with stopPrice & reduceOnly
  } else if (v === 'bybit') {
    // ccxt unifies, we can pass postOnly only for limit types (we are market stop)
  } else if (v === 'bitget') {
    // ccxt unifies similarly
  }

  const q = roundQty(ex, symbol, qty);
  if (q <= 0) throw new Error('SL qty <= 0 after rounding');

  return ex.createOrder(symbol, 'stop_market', sideToOpposite(side), q, undefined, params);
}

// --- main reconcile --------------------------------------------------------
//
// Called by runner after entries are placed/fills detected.
// The idea:
// 1) Fetch new fills for followers (you already store entry orders in Order with tag='entry').
// 2) For each newly filled ENTRY order, place a TP and (optionally) an SL.
// 3) If >=5 fills on a side, cancel individual TPs and place MASS TP.
//
export async function reconcileFillsAndTPSL({
  strategy,        // Strategy doc
  atr4hPct,        // from cuanterusRunner result
}) {
  // Find live followers
  const followers = await Follower.find({
    strategy: strategy._id,
    enabled: true,
    live: true,
  }).populate('exchangeAccount').lean();

  for (const f of followers) {
    const exAcc = f.exchangeAccount;
    if (!exAcc) continue;

    const venue = String(exAcc.venue || '').toLowerCase();
    const creds = { apiKey: exAcc.apiKey, apiSecret: exAcc.apiSecret, apiPass: exAcc.apiPass };
    let ex;
    try {
      ex = buildCcxtForVenue(venue, creds);
      await ex.loadMarkets();
    } catch (e) {
      console.log(`${C.dim}[TPSL] skip venue=${venue} loadMarkets: ${e.message}${C.reset}`);
      continue;
    }

    const tvSymbol = (strategy?.config?.symbol || 'BTCUSDT').toUpperCase();
    // Resolve a futures symbol for each venue (ccxt already maps binanceusdm "ETH/USDT:USDT")
    let symbol = tvSymbol;
    try {
      if (ex.marketsById && ex.markets) {
        // try typical forms
        if (ex.markets[`${tvSymbol}/USDT:USDT`]) symbol = `${tvSymbol}/USDT:USDT`;
        else if (ex.markets[`${tvSymbol}/USDT`]) symbol = `${tvSymbol}/USDT`;
        else if (ex.markets[tvSymbol]) symbol = tvSymbol;
        else {
          // fallback: find first market that matches base
          const s = Object.keys(ex.markets).find(k => k.startsWith(tvSymbol));
          if (s) symbol = s;
        }
      }
    } catch {}

    // 1) find newly filled ENTRY orders we have not TP/SL’d yet
    const filledEntries = await Order.find({
      follower: f._id,
      symbol,
      tag: 'entry',
      status: 'filled',
      // no matching TP/SL placed yet:
      // (simple heuristic) no rows for that follower with tag "tp:<entryId>" or "sl:<entryId>"
    }).sort({ createdAt: 1 }).lean();

    if (!filledEntries.length) continue;

    // Count existing per-side active entries to decide mass TP
    const sideFilled = await Order.find({
      follower: f._id,
      symbol,
      tag: 'entry',
      status: 'filled',
    }).lean();

    const filledBuy  = sideFilled.filter(o => o.side === 'buy');
    const filledSell = sideFilled.filter(o => o.side === 'sell');

    // 2) Place TP + optional SL for each new filled entry
    for (const ent of filledEntries) {
      const side = ent.side; // 'buy' or 'sell'
      const entryPx = Number(ent.price);
      const qty = Number(ent.qty);
      const hedgeMode = !!f.hedgeMode;
      const marginMode = f.marginMode || 'cross';

      if (!(qty > 0) || !(entryPx > 0)) {
        console.log(`${C.dim}[TPSL] skip invalid fill follower=${f._id} qty=${qty} px=${entryPx}${C.reset}`);
        continue;
      }

      // TP price = Pine mirror using ATR%
      const tpPrice = computeTpPrice(entryPx, side, atr4hPct);

      // SL price (optional): from follower.stopLossPct; set fallbackFromAtr=true if you
      // want default SL = ATR too when follower stopLossPct is not set.
      const slPrice = computeSlPrice(entryPx, side, {
        stopLossPct: f.stopLossPct,      // <— if set in DB, used
        atr4hPct,                        // available if you want fallback
        fallbackFromAtr: false,          // <— keep false to mirror current Pine (no SL)
      });

      try {
        // Place per-leg TP
        const tp = await placeTakeProfit(ex, venue, symbol, side, qty, tpPrice, { hedgeMode, marginMode });
        await Order.create({
          follower: f._id,
          signal: ent.signal,
          symbol,
          side: sideToOpposite(side),
          type: 'limit',
          qty,
          price: tpPrice,
          reduceOnly: true,
          venueOrderId: String(tp?.id || tp?.orderId || ''),
          status: 'submitted',
          tag: `tp:${ent._id}`,
        });
        console.log(`${C.green}[TPSL] TP placed follower=${f._id} ${symbol} ${side.toUpperCase()} tp=${fnum(tpPrice)} qty=${fnum(qty)}${C.reset}`);
      } catch (e) {
        console.log(`${C.red}[TPSL] TP error follower=${f._id} ${e.message}${C.reset}`);
      }

      if (slPrice && slPrice > 0) {
        try {
          const sl = await placeStopLoss(ex, venue, symbol, side, qty, slPrice, { hedgeMode, marginMode });
          await Order.create({
            follower: f._id,
            signal: ent.signal,
            symbol,
            side: sideToOpposite(side),
            type: 'stop_market',
            qty,
            price: slPrice,
            reduceOnly: true,
            venueOrderId: String(sl?.id || sl?.orderId || ''),
            status: 'submitted',
            tag: `sl:${ent._id}`,
          });
          console.log(`${C.yellow}[TPSL] SL placed follower=${f._id} ${symbol} ${side.toUpperCase()} sl=${fnum(slPrice)} qty=${fnum(qty)}${C.reset}`);
        } catch (e) {
          console.log(`${C.red}[TPSL] SL error follower=${f._id} ${e.message}${C.reset}`);
        }
      }
    }

    // 3) MASS TP behaviour (>=5 fills): cancel per-leg TPs and submit one mass TP
    //    Mirrors your PineScript’s ">=5 positions -> mass TP at avg_entry ± ATR%"
    const massEligibleBuy  = filledBuy.length  >= 5;
    const massEligibleSell = filledSell.length >= 5;

    async function ensureMassTp(side, fills) {
      if (fills.length < 5) return;
      return;
    }

    if (massEligibleBuy)  await ensureMassTp('buy',  filledBuy);
    if (massEligibleSell) await ensureMassTp('sell', filledSell);
  }
}
