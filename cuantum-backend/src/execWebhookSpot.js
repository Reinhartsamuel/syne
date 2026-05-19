import { Order, UserCredit } from './models.js';
import {
  getClient,
  loadMarkets,
  resolveMarketSymbol,
  fetchAvailableUSD,
  preCheckAndRound,
  calcTpPrice
} from './adapters/ccxtUnified.js';
import { logTradeEvent } from './services/tradeLogger.js';
import { awaitFilled } from './services/awaitFill.js';
import { watchTpFillAndFinalize } from './services/watchTpFillAndFinalize.js';

const C = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  yellow: '\x1b[33m',
  green: '\x1b[32m',
  red: '\x1b[31m',
};

const f2 = (n) => (Number(n) || 0).toFixed(2);
const f6 = (n) => (Number(n) || 0).toFixed(6);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function resolveSpotSymbol(ex, venue, tvSymbol) {
  // Resolve using shared logic, but ex is configured for spot
  // which prevents 'swap' forcing.
  return resolveMarketSymbol(ex, venue, tvSymbol);
}

export async function executeSpotBuy({
  follower,
  strategy,
  price,
  symbol, // input symbol
  tvSymbol, // resolved tv symbol
  logPfx
}) {
  const f = follower;
  const exAcc = f.exchangeAccount;
  const venue = (exAcc.venue || '').toLowerCase();

  // 1. Check Credits
  const wallet = await UserCredit.findOne({ user: f.user }).lean();
  const creditBal = Number(wallet?.balance || 0);
  if (creditBal <= 0) {
    console.log(`${C.yellow}${logPfx}skip (no credits: ${creditBal})${C.reset}`);
    return;
  }

  // 2. Init Exchange (Spot Mode)
  const ex = getClient(venue, {
    apiKey: exAcc.apiKey,
    apiSecret: exAcc.apiSecret,
    apiPass: exAcc.apiPass,
    accountType: 'spot' // 🔑 Force Spot
  });
  await loadMarkets(ex);

  // 3. Resolve Symbol
  const baseSym = f.symbolOverride || strategy.config?.symbol || tvSymbol || 'BTCUSDT';
  let symbolResolved;
  try {
    symbolResolved = await resolveSpotSymbol(ex, venue, baseSym);
  } catch (e) {
    console.log(`${C.red}${logPfx}Symbol resolve failed: ${e.message}${C.reset}`);
    return;
  }

  const mkt = ex.market(symbolResolved);

  // 4. Calculate Quantity
  const availUSD = await fetchAvailableUSD(ex, venue);
  const capitalUSD = Number(f.capitalUSD || 0);
  const walletCap = Math.min(capitalUSD, availUSD); 

  if (!(walletCap > 0)) {
    console.log(`${C.yellow}${logPfx}skip (no capital: cap=${capitalUSD}, avail=${availUSD})${C.reset}`);
    return;
  }

  // No leverage in spot.
  const qtyRaw = walletCap / price;

  const pre = preCheckAndRound(mkt, price, qtyRaw, 1, ex);
  if (!pre.ok) {
    console.log(`${C.red}${logPfx}Qty invalid (needWallet=${f2(pre.needWalletUSD)}, minQty=${pre.minQty}, minCost=${pre.minCost})${C.reset}`);
    return;
  }

  if (pre.needWalletUSD > walletCap + 1e-9) {
    console.log(`${C.red}${logPfx}Capital too small; need ${f2(pre.needWalletUSD)}, have ${f2(walletCap)}${C.reset}`);
    return;
  }

  // 5. Place Order
  let ord;
  let retryLimit = 3;

  // Step size for reduction
  let stepSize = 0;
  if (mkt.precision?.amount) {
     stepSize = Number(mkt.precision.amount);
     if (ex.precisionMode === 0) stepSize = Math.pow(10, -stepSize);
  }
  if (!stepSize || stepSize <= 0) stepSize = 0.001;

  while (retryLimit > 0) {
    try {
      const symbolToSend = (venue === 'okx' && mkt?.id) ? mkt.id : symbolResolved;
      ord = await ex.createOrder(
        symbolToSend,
        'limit',
        'buy',
        pre.qtyRounded,
        pre.pxRounded,
        {
          timeInForce: 'GTC',
        }
      );
      break;
    } catch (e) {
      const msg = (e.message || '').toLowerCase();
      const isFundsError =
        msg.includes('insufficient') ||
        msg.includes('balance') ||
        msg.includes('account') ||
        msg.includes('funds') ||
        msg.includes('ab not enough') ||
        msg.includes('code 110007') || // Bybit
        msg.includes('code 51008');    // OKX

      if (isFundsError && retryLimit > 1) {
        console.log(`${C.yellow}${logPfx}Insufficient funds (err: ${e.message}). Reducing qty...${C.reset}`);
        
        // Reduce by stepSize
        let newQty = pre.qtyRounded;
        // Aim for 5% reduction or at least 1 step
        const targetQty = newQty * 0.95;
        
        while (newQty > targetQty && newQty > 0) {
             newQty -= stepSize;
             try { newQty = Number(ex.amountToPrecision(symbolResolved, newQty)); } catch {}
        }
        
        if (newQty < pre.minQty || newQty <= 0) {
           console.error(`${C.red}${logPfx}Order failed: Cannot reduce further (minQty=${pre.minQty})${C.reset}`);
           return;
        }

        // Re-check minCost
        if (pre.minCost && (newQty * pre.pxRounded < pre.minCost)) {
           console.error(`${C.red}${logPfx}Order failed: Cannot reduce further (minCost=${pre.minCost})${C.reset}`);
           return;
        }

        pre.qtyRounded = newQty;
        console.log(`${logPfx}Retrying with qty=${pre.qtyRounded}`);
        retryLimit--;
        await sleep(500);
      } else {
        console.error(`${C.red}${logPfx}Order failed: ${e.message}${C.reset}`);
        // Log failure event?
        return;
      }
    }
  }

  const venueOrderId = String(ord?.id || ord?.orderId || '');

  // 6. DB Log
  await Order.create({
    follower: f._id,
    signal: `tv-buy-${Date.now()}`,
    symbol: symbolResolved,
    side: 'buy',
    type: 'limit',
    qty: pre.qtyRounded,
    price: pre.pxRounded,
    reduceOnly: false,
    initialMargin: pre.needWalletUSD,
    venueOrderId,
    status: 'submitted',
    tag: 'entry_spot',
  });

  await logTradeEvent({
    strategyId: strategy._id,
    followerId: f._id,
    venue,
    symbol: symbolResolved,
    event: 'entry_submitted_spot',
    side: 'buy',
    qty: pre.qtyRounded,
    price: pre.pxRounded,
    orderId: venueOrderId,
    logPfx,
  });

  console.log(`${C.green}${logPfx}SPOT BUY ${symbolResolved} qty=${f6(pre.qtyRounded)} @ ${f2(pre.pxRounded)}${C.reset}`);

  // 7. Watch for fill and place TP (if strategy has rules)
  // For simplicity, we always attach a TP if possible, or if requested.
  // execWebhook.js assumes TP is always desired (0.2%).
  if (venueOrderId) {
    watchSpotFillAndPlaceTp({
      ex,
      symbol: symbolResolved,
      orderId: venueOrderId,
      entryPrice: pre.pxRounded,
      followerId: f._id,
      strategyId: strategy._id,
      tpOffsetPct: 0.002, // Default 0.2%
      logPfx,
      venue
    });
  }
}

export async function executeSpotSell({
  follower,
  strategy,
  price,
  symbol,
  tvSymbol,
  logPfx
}) {
  const f = follower;
  const exAcc = f.exchangeAccount;
  const venue = (exAcc.venue || '').toLowerCase();

  const wallet = await UserCredit.findOne({ user: f.user }).lean();
  const creditBal = Number(wallet?.balance || 0);
  if (creditBal <= 0) {
    console.log(`${C.yellow}${logPfx}skip (no credits: ${creditBal})${C.reset}`);
    return;
  }

  const ex = getClient(venue, {
    apiKey: exAcc.apiKey,
    apiSecret: exAcc.apiSecret,
    apiPass: exAcc.apiPass,
    accountType: 'spot'
  });
  await loadMarkets(ex);

  const baseSym = f.symbolOverride || strategy.config?.symbol || tvSymbol || 'BTCUSDT';
  let symbolResolved;
  try {
    symbolResolved = await resolveSpotSymbol(ex, venue, baseSym);
  } catch (e) {
    console.log(`${C.red}${logPfx}Symbol resolve failed: ${e.message}${C.reset}`);
    return;
  }
  const mkt = ex.market(symbolResolved);

  // For Sell, we need to know how much Base Asset we have.
  // We want to sell `capitalUSD` worth.
  // qty = capitalUSD / price
  
  const capitalUSD = Number(f.capitalUSD || 0);
  const targetQty = capitalUSD / price;

  // Check available base balance
  let availBase = 0;
  try {
    const bal = await ex.fetchBalance();
    const base = mkt.base;
    availBase = Number(bal[base]?.free || bal[base]?.total || 0);
  } catch (e) {
    console.log(`${C.yellow}${logPfx}fetchBalance failed: ${e.message}${C.reset}`);
  }

  // Cap quantity at available balance
  // If targetQty > availBase, we can only sell availBase.
  // If availBase is very small, we might skip.
  
  let qtyToSell = Math.min(targetQty, availBase);

  const pre = preCheckAndRound(mkt, price, qtyToSell, 1, ex);
  
  // If qty became 0 after rounding/min checks
  if (!pre.ok || pre.qtyRounded <= 0) {
    console.log(`${C.yellow}${logPfx}skip (qty too small or invalid: ${f6(qtyToSell)} -> ${f6(pre.qtyRounded)})${C.reset}`);
    return;
  }

  // Execute Sell
  let ord;
  let retryLimit = 3;

  // Step size for reduction
  let stepSize = 0;
  if (mkt.precision?.amount) {
     stepSize = Number(mkt.precision.amount);
     if (ex.precisionMode === 0) stepSize = Math.pow(10, -stepSize);
  }
  if (!stepSize || stepSize <= 0) stepSize = 0.001;

  while (retryLimit > 0) {
    try {
      const symbolToSend = (venue === 'okx' && mkt?.id) ? mkt.id : symbolResolved;
      ord = await ex.createOrder(
        symbolToSend,
        'limit',
        'sell',
        pre.qtyRounded,
        pre.pxRounded,
        {
          timeInForce: 'GTC',
        }
      );
      break;
    } catch (e) {
      const msg = (e.message || '').toLowerCase();
      const isFundsError =
        msg.includes('insufficient') ||
        msg.includes('balance') ||
        msg.includes('account') ||
        msg.includes('funds') ||
        msg.includes('ab not enough') ||
        msg.includes('code 110007') || // Bybit
        msg.includes('code 51008');    // OKX

      if (isFundsError && retryLimit > 1) {
        console.log(`${C.yellow}${logPfx}Insufficient funds (err: ${e.message}). Reducing qty...${C.reset}`);
        
        // Reduce by stepSize
        let newQty = pre.qtyRounded;
        const targetQty = newQty * 0.95;
        
        while (newQty > targetQty && newQty > 0) {
             newQty -= stepSize;
             try { newQty = Number(ex.amountToPrecision(symbolResolved, newQty)); } catch {}
        }
        
        if (newQty < pre.minQty || newQty <= 0) {
           console.error(`${C.red}${logPfx}Order failed: Cannot reduce further (minQty=${pre.minQty})${C.reset}`);
           return;
        }

        // Re-check minCost (Spot Sell usually doesn't have minCost on Quote, but Min Notional)
        // pre.minCost is in Quote currency (USDT).
        if (pre.minCost && (newQty * pre.pxRounded < pre.minCost)) {
           console.error(`${C.red}${logPfx}Order failed: Cannot reduce further (minCost=${pre.minCost})${C.reset}`);
           return;
        }

        pre.qtyRounded = newQty;
        console.log(`${logPfx}Retrying with qty=${pre.qtyRounded}`);
        retryLimit--;
        await sleep(500);
      } else {
        console.error(`${C.red}${logPfx}Order failed: ${e.message}${C.reset}`);
        return;
      }
    }
  }

  const venueOrderId = String(ord?.id || ord?.orderId || '');

  await Order.create({
    follower: f._id,
    signal: `tv-sell-${Date.now()}`,
    symbol: symbolResolved,
    side: 'sell',
    type: 'limit',
    qty: pre.qtyRounded,
    price: pre.pxRounded,
    reduceOnly: false,
    venueOrderId,
    status: 'submitted',
    tag: 'exit_spot',
  });

  await logTradeEvent({
    strategyId: strategy._id,
    followerId: f._id,
    venue,
    symbol: symbolResolved,
    event: 'exit_submitted_spot',
    side: 'sell',
    qty: pre.qtyRounded,
    price: pre.pxRounded,
    orderId: venueOrderId,
    logPfx,
  });

  console.log(`${C.green}${logPfx}SPOT SELL ${symbolResolved} qty=${f6(pre.qtyRounded)} @ ${f2(pre.pxRounded)}${C.reset}`);
}

async function watchSpotFillAndPlaceTp({
  ex,
  symbol,
  orderId,
  entryPrice,
  followerId,
  strategyId,
  tpOffsetPct,
  logPfx,
  venue
}) {
  try {
    const filled = await awaitFilled(ex, symbol, orderId, { timeoutMs: 300000 }); // 5 min
    const filledQty = Number(filled.filled);
    
    if (filledQty <= 0) {
      console.log(`${C.yellow}${logPfx}Filled qty 0, skipping TP${C.reset}`);
      return;
    }

    // Place Limit Sell TP
    const tpPriceRaw = entryPrice * (1 + tpOffsetPct);
    const tpPrice = Number(ex.priceToPrecision(symbol, tpPriceRaw));
    
    // We sell the filled qty
    const tpQty = Number(ex.amountToPrecision(symbol, filledQty));

    const mkt = ex.markets?.[symbol];
    const symbolToSend = (venue === 'okx' && mkt?.id) ? mkt.id : symbol;

    const tpOrd = await ex.createOrder(
      symbolToSend,
      'limit',
      'sell',
      tpQty,
      tpPrice,
      {
        timeInForce: 'GTC',
      }
    );

    const tpId = String(tpOrd.id || tpOrd.orderId || '');
    console.log(`${C.green}${logPfx}TP Placed: ${tpId} @ ${tpPrice}${C.reset}`);

    const savedTp = await Order.create({
      follower: followerId,
      signal: `tp-${Date.now()}`,
      symbol: symbol,
      side: 'sell',
      type: 'limit',
      qty: tpQty,
      price: tpPrice,
      reduceOnly: false,
      venueOrderId: tpId,
      status: 'submitted',
      tag: 'tp_spot',
    });

    // Link TP to Entry Order
    await Order.updateOne(
      { venueOrderId: String(orderId) }, 
      { linkedTp: savedTp._id }
    );

    // Watch for TP Fill
    watchTpFillAndFinalize({
      ex,
      venue,
      symbol,
      tpOrderId: tpId,
      followerId,
      strategyId,
      side: 'buy', // Entry side was Buy
      entryPrice,
      qty: filledQty,
      logPfx
    });

  } catch (e) {
    console.log(`${C.dim}${logPfx}Spot TP Watcher Error: ${e.message}${C.reset}`);
  }
}
