import { 
  getClient, 
  loadMarkets, 
  placeLimitUnified,
  placeImmediateReduceOnlyTpUnified,
  placeImmediateReduceOnlySlUnified,
  waitForPosition 
} from '../adapters/ccxtUnified.js';
import { FollowerFill } from '../models.js';
import { StrategyAnalytics, Order } from '../models.js';
import { logTradeEvent } from './tradeLogger.js';
import { calcStrategyAnalytics } from '../analytics/calcStrategyAnalytics.js';
import { awaitFilled } from '../services/awaitFill.js';
import { watchTpFillAndFinalize } from './watchTpFillAndFinalize.js';


const POLL_INTERVAL_MS = 3000; // Slower polling to save resources
const MAX_WAIT_MS = 4 * 60 * 60 * 1000; // 4 hours max wait for entry

function readFiniteNumber(...values) {
  for (const v of values) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return NaN;
}

function resolveTp3VolModeAuto(source, fallback = 'LV') {
  const src = source || {};
  const modeRaw = String(
    src.tp3VolMode ??
      src.tp3_vol_mode ??
      src.volMode ??
      src.vol_mode ??
      src.gtrVolMode ??
      src.gtr_vol_mode ??
      src.volatilityMode ??
      src.regime ??
      '',
  ).toUpperCase();
  if (modeRaw === 'HV' || modeRaw === 'LV') return modeRaw;

  const slFib = readFiniteNumber(
    src.slFibLevel,
    src.slFib,
    src.sl_fib,
    src.stopLossFib,
    src.gtrSlFib,
    src.phaseASlFib,
  );
  if (Number.isFinite(slFib)) {
    const dHv = Math.abs(slFib - 1.2);
    const dLv = Math.abs(slFib - 1.13);
    return dHv <= dLv ? 'HV' : 'LV';
  }

  const tp1Fib = readFiniteNumber(
    src.tp1FibLevel,
    src.tp1Fib,
    src.tp1_fib,
    src.gtrTp1Fib,
    src.phaseATp1Fib,
  );
  if (Number.isFinite(tp1Fib)) {
    const dHv = Math.abs(tp1Fib - 0.294);
    const dLv = Math.abs(tp1Fib - 0.364);
    return dHv <= dLv ? 'HV' : 'LV';
  }

  return String(fallback || 'LV').toUpperCase() === 'HV' ? 'HV' : 'LV';
}

function normalizePercentValue(raw, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  if (n >= 1) return n / 100;
  return n;
}

function normalizePrice(ex, symbol, px) {
  const n = Number(px);
  if (!Number.isFinite(n) || n <= 0) return NaN;
  try {
    return Number(ex.priceToPrecision(symbol, n));
  } catch {
    return n;
  }
}

function normalizeTpRule(value, fallback = 'per_entry') {
  const raw = String(value || fallback || 'per_entry')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (raw === '3_level_tp' || raw === '3level_tp') return '3level_tp';
  if (raw === '5_level_tp' || raw === '5level_tp') return '5level_tp';
  if (raw === 'tp_ob') return 'tp_ob';
  if (raw === 'aggregated') return 'aggregated';
  if (raw === 'per_entry') return 'per_entry';
  return String(fallback || 'per_entry')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

function resolveTpObPlan({
  side,
  fillEntryPrice,
  fillQty,
  tpOffsetPct,
  slOffsetPct,
  orderMeta,
  ex,
  symbol,
}) {
  const m = orderMeta || {};
  const sideL = String(side || '').toLowerCase() === 'sell' ? 'sell' : 'buy';
  const entryRefRaw = readFiniteNumber(
    m.entryRef,
    m.entryPriceRef,
    m.entryPrice,
    m.obEntry,
    fillEntryPrice,
  );
  const obTop = readFiniteNumber(m.obTop, m.ob_top);
  const obBot = readFiniteNumber(m.obBot, m.ob_bot);
  const atr = readFiniteNumber(m.atr, m.atrValue, m.atr_val);
  const slBuffer = readFiniteNumber(m.slBuffer, m.sl_buffer, 0.5);
  const rrMin = readFiniteNumber(m.rr, m.i_rr, 1.0);
  const fallbackTpOffset = normalizePercentValue(
    readFiniteNumber(m.tpOffsetPct, m.tp_offset_pct, tpOffsetPct, 0.002),
    0.002,
  );
  const fallbackSlOffset = normalizePercentValue(
    readFiniteNumber(m.slOffsetPct, m.sl_offset_pct, slOffsetPct, 0.002),
    0.002,
  );
  let entryRef = Number(entryRefRaw);
  if (!(entryRef > 0)) entryRef = Number(fillEntryPrice);

  let slRaw = NaN;
  if (sideL === 'buy' && Number.isFinite(obBot) && Number.isFinite(atr)) {
    slRaw = obBot - atr * slBuffer;
  } else if (sideL === 'sell' && Number.isFinite(obTop) && Number.isFinite(atr)) {
    slRaw = obTop + atr * slBuffer;
  }
  if (!(slRaw > 0)) {
    slRaw =
      sideL === 'buy'
        ? entryRef * (1 - fallbackSlOffset)
        : entryRef * (1 + fallbackSlOffset);
  }

  let risk = sideL === 'buy' ? entryRef - slRaw : slRaw - entryRef;
  if (!(risk > 0)) {
    risk = entryRef * fallbackSlOffset;
    slRaw = sideL === 'buy' ? entryRef - risk : entryRef + risk;
  }

  let structTp = readFiniteNumber(
    m.structureTp,
    m.structureTP,
    sideL === 'buy' ? m.lastHigh : m.lastLow,
  );
  if (sideL === 'buy' && !(structTp > entryRef)) structTp = NaN;
  if (sideL === 'sell' && !(structTp < entryRef)) structTp = NaN;

  const structRr =
    Number.isFinite(structTp) && risk > 0
      ? sideL === 'buy'
        ? (structTp - entryRef) / risk
        : (entryRef - structTp) / risk
      : 0;

  const finalTpRaw =
    Number.isFinite(structTp) && structRr >= rrMin
      ? structTp
      : sideL === 'buy'
        ? entryRef + risk * rrMin
        : entryRef - risk * rrMin;

  const usePartialRaw = m.usePartial ?? m.partialTp ?? true;
  const usePartial =
    usePartialRaw === false ||
    String(usePartialRaw).toLowerCase() === 'false' ||
    Number(usePartialRaw) === 0
      ? false
      : true;
  const partialPctRaw = readFiniteNumber(m.partialPct, m.partial_pct, 50);
  const partialPct =
    partialPctRaw > 0 && partialPctRaw <= 1 ? partialPctRaw * 100 : partialPctRaw;
  const normalizedPartialPct = Math.max(1, Math.min(99, partialPct || 50));

  const totalQty = Number(fillQty);
  const tpLegs = [];
  if (usePartial) {
    const qty1 = Number((totalQty * normalizedPartialPct) / 100);
    const qty2 = totalQty - qty1;
    if (qty1 > 0) {
      const tp1Raw = sideL === 'buy' ? entryRef + risk : entryRef - risk;
      tpLegs.push({
        qty: qty1,
        price: normalizePrice(ex, symbol, tp1Raw),
        phase: 1,
        phaseCount: 2,
      });
    }
    if (qty2 > 0) {
      tpLegs.push({
        qty: qty2,
        price: normalizePrice(ex, symbol, finalTpRaw),
        phase: 2,
        phaseCount: 2,
      });
    }
  } else {
    tpLegs.push({
      qty: totalQty,
      price: normalizePrice(ex, symbol, finalTpRaw),
      phase: 1,
      phaseCount: 1,
    });
  }

  const finalSl = normalizePrice(ex, symbol, slRaw);
  const slOffsetDerived =
    Number(fillEntryPrice) > 0
      ? Math.abs(Number(fillEntryPrice) - Number(finalSl)) / Number(fillEntryPrice)
      : fallbackSlOffset;

  return {
    tpLegs: tpLegs.filter((x) => x.qty > 0 && Number.isFinite(x.price)),
    slPrice: finalSl,
    slOffsetPct: slOffsetDerived,
    entryRef,
    risk,
    rrMin,
    usePartial,
    fallbackTpOffset,
  };
}


export async function watchFillAndPlaceTp({
  venue,
  credentials,
  symbol,
  side,              // 'buy' | 'sell'
  orderId,
  entryPrice,
  qty,
  hedgeMode,
  marginMode,
  logPfx,
  followerId,
  strategyId,
  tpRules,           // 'per_entry' | 'aggregated'
  tpOffsetPct = 0.002,
  slOffsetPct = null,
}) {
  const ex = getClient(venue, credentials);
  await loadMarkets(ex);
  const normalizedTpRules = normalizeTpRule(tpRules || 'per_entry');
  const effectiveTpRules =
    normalizedTpRules === 'aggregated' ? 'per_entry' : normalizedTpRules;

  const startTs = Date.now();
  console.log(`${logPfx}Starting TP watcher for order ${orderId} on ${venue} ${symbol} (wait max ${MAX_WAIT_MS/1000}s)`);

  let filledQty = 0;
  let avgPrice = entryPrice;

  // -----------------------------------------------------------------------
  // 1. Wait for Order Fill (API confirmation)
  // -----------------------------------------------------------------------
  while (Date.now() - startTs < MAX_WAIT_MS) {
    let ord;
    try {
      ord = await ex.fetchOrder(orderId, symbol);
    } catch (e) {
      // Fallback: If fetchOrder failed, try history (especially for Bybit/OKX)
      let foundInHistory = false;
      if (venue === 'bybit' || venue === 'okx') {
          try {
             const closed = await ex.fetchClosedOrders(symbol, undefined, 5, { orderId: orderId });
             if (closed && closed.length) {
                 ord = closed.find(o => String(o.id) === String(orderId));
                 if (ord) foundInHistory = true;
             }
             
             if (!ord) {
                 const canceled = await ex.fetchCanceledOrders(symbol, undefined, 5, { orderId: orderId });
                 if (canceled && canceled.length) {
                     ord = canceled.find(o => String(o.id) === String(orderId));
                     if (ord) foundInHistory = true;
                 }
             }
          } catch (_) { /* ignore */ }
      }

      if (!foundInHistory) {
          console.log(`${logPfx}Fetch order error: ${e.message}`);
          await sleep(POLL_INTERVAL_MS);
          continue;
      }
    }

    filledQty = Number(ord.filled || 0);
    avgPrice = Number(ord.average || ord.price || entryPrice);

    // OKX Specific: Normalize contract size to base currency
    if (venue === 'okx' && filledQty > 0) {
        try {
             const market = ex.market(symbol);
             const ctVal = Number(market.contractSize || market.info?.ctVal || 0);
             if (ctVal > 0 && (market.swap || market.future)) {
                 filledQty = filledQty * ctVal;
             }
        } catch (_) {}
    }

    if (ord.status === 'canceled' || ord.status === 'cancelled' || ord.status === 'rejected') {
        console.log(`${logPfx}Order ${orderId} was CANCELED/REJECTED on exchange. Stopping watcher.`);
        await Order.updateOne(
          { venueOrderId: String(orderId) },
          { status: 'canceled', filledQty: filledQty }
        );
        return;
    }

    if (filledQty > 0 && (ord.status === 'closed' || ord.status === 'filled' || filledQty >= qty * 0.99)) {
        console.log(`${logPfx}Order ${orderId} filled: ${filledQty} @ ${avgPrice}`);
        break;
    }

    await sleep(POLL_INTERVAL_MS);
  }

  if (filledQty <= 0) {
    console.log(`${logPfx}TP watcher exit: entry not filled after timeout`);
    return;
  }

  // Record fill event
  await Order.updateOne(
    { venueOrderId: String(orderId) },
    { status: 'filled', filledQty, filledPrice: avgPrice },
  );
  await logTradeEvent({
    strategyId,
    followerId,
    venue,
    symbol,
    event: 'entry_filled',
    side,
    qty: filledQty,
    price: avgPrice,
    orderId,
    logPfx,
  });


  // -----------------------------------------------------------------------
  // 2. [NEW] Verify Position Exists (Price-Driven Source of Truth)
  // -----------------------------------------------------------------------
  // We prioritize the ACTUAL position price/qty over the order fill data
  // This handles partial fills, fees, and exchange lag (Bitget).
  
  let usePrice = avgPrice;
  let useQty = filledQty;

  try {
    const ordDoc = await Order.findOne({ venueOrderId: String(orderId) })
      .select('filledPrice price')
      .lean();
    const dbPx = Number(ordDoc?.filledPrice || ordDoc?.price || 0);
    if (dbPx > 0) usePrice = dbPx;
  } catch (_) {}

  // Wait up to 30s for position to appear/update
  const posData = await waitForPosition(ex, symbol, side, filledQty, 30000);

  if (posData) {
    console.log(`${logPfx}Position verified: size=${posData.contracts} entry=${posData.entryPrice} amount=${posData.amount} mode=${posData.marginMode} posSide=${posData.posSide}`);
    
    // QUANTITY CORRECTION (OKX etc)
    // If exchange returns contracts (e.g. 1) but amount is base (e.g. 0.01),
    // we must use the base amount to ensure consistent PnL/Size tracking.
    // filledQty from fetchOrder might be in contracts. posData.amount is in coins.
    if (posData.amount && posData.amount > 0) {
        const upperBound = filledQty * 1.05;
        if (posData.amount <= upperBound && Math.abs(posData.amount - filledQty) > 0.0001) {
            console.log(`${logPfx}Quantity correction: ${filledQty} (contracts/raw) -> ${posData.amount} (coins/base)`);
            useQty = posData.amount;
            
            // Update the Order doc with the corrected quantity
            await Order.updateOne(
              { venueOrderId: String(orderId) },
              { filledQty: useQty }
            );
        }
    }
    
    // Update TP params to match reality
    // [MetaTrader Style Fix]: For 'per_entry', we MUST use the specific order's fill price (avgPrice),
    // NOT the position average. This ensures each TP is targeted correctly for its entry.
    // We only use posData to verify the position *exists* and has enough quantity.
    
  } else {
    console.log(`${logPfx}Warning: Position not visible after 10s. Using order fill data.`);
  }


  // ------------------------------------------------------
  // RECORD ENTRY LEG (SOURCE OF TRUTH)
  // ------------------------------------------------------
  // Use atomic upsert to avoid duplicate key errors and ensure symbol is set
  const ff = await FollowerFill.findOneAndUpdate(
    { follower: followerId, symbol },
    { 
      $setOnInsert: { 
        buyLegs: [], 
        sellLegs: [],
        lastSingleTPIds: [],
        lastMassTPId: '' 
      } 
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  const leg = {
    orderId,
    price: usePrice, // Use verified position price if available
    qty: useQty,
    filledAt: new Date(),
  };

  if (side === 'buy') ff.buyLegs.push(leg);
  else ff.sellLegs.push(leg);

  await ff.save();

  if (normalizedTpRules === '5level_tp' || normalizedTpRules === '3level_tp') {
    const lockedEntry = await Order.findOneAndUpdate(
      { venueOrderId: String(orderId), 'meta.tpLock': { $ne: true } },
      { $set: { 'meta.tpLock': true } },
    );

    if (!lockedEntry) {
      console.log(`${logPfx}TP already locked, skipping ${tpRules}`);
      return;
    }

    const engineRule =
      normalizedTpRules === '3level_tp' ? '3level_tp' : '5level_tp';
    let volMode = String(
      lockedEntry?.meta?.tp3VolMode ||
        lockedEntry?.meta?.tp3_vol_mode ||
        'LV',
    ).toUpperCase();
    if (volMode !== 'HV' && volMode !== 'LV') {
      volMode = resolveTp3VolModeAuto(lockedEntry?.meta || {}, 'LV');
    }
    const isHvMode = volMode === 'HV';
    const fibLevels =
      engineRule === '3level_tp'
        ? [isHvMode ? 0.294 : 0.364, 0, -0.15]
        : [0, 0.364, -0.15, -0.53, -0.747];
    const sizePercents =
      engineRule === '3level_tp'
        ? [0.5, 0.25, 0.25]
        : [0.25, 0.25, 0.2, 0.15, 0.15];
    const direction = side === 'buy' ? 1 : -1;
    const tpSide = side === 'buy' ? 'sell' : 'buy';
    let remainingQty = Number(useQty);
    let placedCount = 0;

    for (let i = 0; i < fibLevels.length; i += 1) {
      const pct = sizePercents[i] || 0;
      const tpQty =
        i === fibLevels.length - 1
          ? remainingQty
          : Number(useQty) * pct;
      remainingQty -= tpQty;
      if (!(tpQty > 0)) continue;

      const rawPx =
        Number(usePrice) * (1 + direction * tpOffsetPct * fibLevels[i]);
      const tpPx = (() => {
        try {
          return Number(ex.priceToPrecision(symbol, rawPx));
        } catch {
          return Number(rawPx);
        }
      })();

      try {
        const tpOrder = await placeLimitUnified(
          ex,
          venue,
          symbol,
          tpSide,
          tpQty,
          tpPx,
          {
            postOnly: false,
            reduceOnly: true,
            marginMode: posData?.marginMode || marginMode,
            hedgeMode,
          },
        );
        const venueOrderId = String(tpOrder?.id || tpOrder?.orderId || tpOrder?.order_id || '');
        if (venueOrderId) {
          placedCount += 1;
          await Order.create({
            follower: followerId,
            signal: `tp-${Date.now()}`,
            symbol,
            side: tpSide,
            type: 'limit',
            qty: tpQty,
            price: tpPx,
            reduceOnly: true,
            venueOrderId,
            status: 'submitted',
            tag: 'tp',
            meta: {
              entryPrice: usePrice,
              tpOffsetPct,
              fibLevel: fibLevels[i],
              sizePct: pct,
              phase: i + 1,
              phaseCount: fibLevels.length,
              tpRules: engineRule,
              tp3VolMode: volMode,
            },
          });
          await logTradeEvent({
            strategyId,
            followerId,
            venue,
            symbol,
            event: 'tp_submitted',
            side: tpSide,
            qty: tpQty,
            price: tpPx,
            orderId: venueOrderId,
            logPfx,
          });
          try {
            watchTpFillAndFinalize({
              ex,
              venue,
              symbol,
              tpOrderId: venueOrderId,
              followerId,
              strategyId,
              side,
              entryPrice: usePrice,
              qty: tpQty,
              logPfx,
            });
          } catch (_) {}
        }
      } catch (e) {
        console.log(`${logPfx}TP ${engineRule} failed: ${e.message}`);
      }
    }

    if (engineRule === '3level_tp' && placedCount > 0) {
      const slFib = isHvMode ? 1.2 : 1.13;
      const baseSlPx =
        Number(usePrice) * (1 + direction * tpOffsetPct * (-slFib));
      const safetySlPx =
        side === 'buy' ? baseSlPx * (1 - 0.001) : baseSlPx * (1 + 0.001);
      const normalDistPct = Math.abs(Number(usePrice) - baseSlPx) / Number(usePrice);
      const maxCapDistPct = normalDistPct * 1.5;
      const capSlPx =
        side === 'buy'
          ? Number(usePrice) * (1 - maxCapDistPct)
          : Number(usePrice) * (1 + maxCapDistPct);
      const finalSlPx =
        side === 'buy'
          ? Math.max(safetySlPx, capSlPx)
          : Math.min(safetySlPx, capSlPx);
      const slOffsetPct =
        Math.abs(Number(usePrice) - Number(finalSlPx)) / Number(usePrice);

      if (Number.isFinite(slOffsetPct) && slOffsetPct > 0) {
        try {
          const slOrd = await placeImmediateReduceOnlySlUnified(
            ex,
            venue,
            symbol,
            side,
            usePrice,
            useQty,
            slOffsetPct,
            {
              hedgeMode,
              marginMode: posData?.marginMode || marginMode,
              posSide: posData?.posSide,
            },
          );
          const slOrderId = String(
            slOrd?.id || slOrd?.orderId || slOrd?.order_id || '',
          );
          if (slOrderId) {
            await Order.create({
              follower: followerId,
              signal: `sl-${Date.now()}`,
              symbol,
              side: side === 'buy' ? 'sell' : 'buy',
              type: 'stop_market',
              qty: useQty,
              price: finalSlPx,
              reduceOnly: true,
              venueOrderId: slOrderId,
              status: 'submitted',
              tag: 'sl',
              meta: {
                entryPrice: usePrice,
                slOffsetPct,
                slFibLevel: -slFib,
                tpRules: engineRule,
                tp3VolMode: volMode,
                entryOrderId: String(orderId),
              },
            });
            await logTradeEvent({
              strategyId,
              followerId,
              venue,
              symbol,
              event: 'sl_submitted',
              side: side === 'buy' ? 'sell' : 'buy',
              qty: useQty,
              price: finalSlPx,
              orderId: slOrderId,
              logPfx,
            });
            await Order.updateOne(
              { venueOrderId: String(orderId) },
              { $set: { 'meta.slOrderId': slOrderId } },
            );
          }
        } catch (e) {
          console.error(`${logPfx}SL ${engineRule} failed: ${e.message}`);
        }
      }
    }

    if (placedCount === 0) {
      await Order.updateOne(
        { venueOrderId: String(orderId) },
        { $unset: { 'meta.tpLock': 1 } },
      );
    } else {
      await Order.updateOne(
        { venueOrderId: String(orderId) },
        { $unset: { 'meta.tpLock': 1 } },
      );
    }

    console.log(`${logPfx}TP placed ${engineRule} qty=${useQty} entry=${usePrice}`);
    return;
  }

  if (normalizedTpRules === 'tp_ob') {
    const lock = await Order.findOneAndUpdate(
      { venueOrderId: String(orderId), 'meta.tpLock': { $ne: true } },
      { $set: { 'meta.tpLock': true } },
    );
    if (!lock) {
      console.log(`${logPfx}TP already locked, skipping tp_ob`);
      return;
    }

    const plan = resolveTpObPlan({
      side,
      fillEntryPrice: usePrice,
      fillQty: useQty,
      tpOffsetPct,
      slOffsetPct,
      orderMeta: lock?.meta || {},
      ex,
      symbol,
    });
    const tpSide = side === 'buy' ? 'sell' : 'buy';
    let placedCount = 0;

    for (const leg of plan.tpLegs) {
      try {
        const tpOrder = await placeLimitUnified(
          ex,
          venue,
          symbol,
          tpSide,
          leg.qty,
          leg.price,
          {
            postOnly: false,
            reduceOnly: true,
            marginMode: posData?.marginMode || marginMode,
            hedgeMode,
          },
        );
        const venueOrderId = String(
          tpOrder?.id || tpOrder?.orderId || tpOrder?.order_id || '',
        );
        if (!venueOrderId) continue;
        placedCount += 1;
        await Order.create({
          follower: followerId,
          signal: `tp-${Date.now()}`,
          symbol,
          side: tpSide,
          type: 'limit',
          qty: leg.qty,
          price: leg.price,
          reduceOnly: true,
          venueOrderId,
          status: 'submitted',
          tag: 'tp',
          meta: {
            tpRules: 'tp_ob',
            entryPrice: plan.entryRef,
            risk: plan.risk,
            rrMin: plan.rrMin,
            usePartial: plan.usePartial,
            phase: leg.phase,
            phaseCount: leg.phaseCount,
          },
        });
        await logTradeEvent({
          strategyId,
          followerId,
          venue,
          symbol,
          event: 'tp_submitted',
          side: tpSide,
          qty: leg.qty,
          price: leg.price,
          orderId: venueOrderId,
          logPfx,
        });
        try {
          watchTpFillAndFinalize({
            ex,
            venue,
            symbol,
            tpOrderId: venueOrderId,
            followerId,
            strategyId,
            side,
            entryPrice: plan.entryRef,
            qty: leg.qty,
            logPfx,
          });
        } catch (_) {}
      } catch (e) {
        console.log(`${logPfx}TP tp_ob failed: ${e.message}`);
      }
    }

    if (Number.isFinite(plan.slOffsetPct) && plan.slOffsetPct > 0) {
      try {
        const slOrd = await placeImmediateReduceOnlySlUnified(
          ex,
          venue,
          symbol,
          side,
          usePrice,
          useQty,
          plan.slOffsetPct,
          {
            hedgeMode,
            marginMode: posData?.marginMode || marginMode,
            posSide: posData?.posSide,
          },
        );
        const slOrderId = String(
          slOrd?.id || slOrd?.orderId || slOrd?.order_id || '',
        );
        if (slOrderId) {
          await Order.create({
            follower: followerId,
            signal: `sl-${Date.now()}`,
            symbol,
            side: side === 'buy' ? 'sell' : 'buy',
            type: 'stop_market',
            qty: useQty,
            price: plan.slPrice,
            reduceOnly: true,
            venueOrderId: slOrderId,
            status: 'submitted',
            tag: 'sl',
            meta: {
              tpRules: 'tp_ob',
              entryPrice: plan.entryRef,
              slOffsetPct: plan.slOffsetPct,
              entryOrderId: String(orderId),
            },
          });
          await logTradeEvent({
            strategyId,
            followerId,
            venue,
            symbol,
            event: 'sl_submitted',
            side: side === 'buy' ? 'sell' : 'buy',
            qty: useQty,
            price: plan.slPrice,
            orderId: slOrderId,
            logPfx,
          });
          await Order.updateOne(
            { venueOrderId: String(orderId) },
            { $set: { 'meta.slOrderId': slOrderId } },
          );
        }
      } catch (e) {
        console.error(`${logPfx}SL tp_ob failed: ${e.message}`);
      }
    }

    await Order.updateOne(
      { venueOrderId: String(orderId) },
      { $unset: { 'meta.tpLock': 1 } },
    );
    console.log(`${logPfx}TP placed tp_ob legs=${placedCount} qty=${useQty}`);
    return;
  }

  // ------------------------------------------------------
  // PER-ENTRY TP
  // ------------------------------------------------------
  if (effectiveTpRules === 'per_entry') {
    // [Idempotency & Locking] Atomic check to prevent duplicate TPs
    // We attempt to set 'meta.tpLock' = true.
    const lockedEntry = await Order.findOneAndUpdate(
      { venueOrderId: String(orderId), 'meta.tpLock': { $ne: true } },
      { $set: { 'meta.tpLock': true } }
    );

    if (!lockedEntry) {
         // Check if it was locked or just already has TP
         const check = await Order.findOne({ venueOrderId: String(orderId) });
         if (check?.linkedTp) {
             const prevTp = await Order.findById(check.linkedTp);
             if (prevTp && !['canceled', 'failed', 'rejected', 'filled'].includes(prevTp.status)) {
                 console.log(`${logPfx}TP already exists (idempotency). Skipping.`);
                 return;
             }
         } else if (check?.meta?.tpLock) {
             console.log(`${logPfx}TP locked by concurrent process. Skipping.`);
             return;
         }
    } else {
         // We acquired lock, but check if linkedTp existed before
         if (lockedEntry.linkedTp) {
             const prevTp = await Order.findById(lockedEntry.linkedTp);
             if (prevTp && !['canceled', 'failed', 'rejected', 'filled'].includes(prevTp.status)) {
                 console.log(`${logPfx}TP already exists (post-lock). Release lock.`);
                 await Order.updateOne({ venueOrderId: String(orderId) }, { $unset: { 'meta.tpLock': 1 } });
                 return;
             }
         }
    }

    const tpPx =
      side === 'buy'
        ? usePrice * (1 + tpOffsetPct)
        : usePrice * (1 - tpOffsetPct);

    console.log(`${logPfx}Placing TP for order ${orderId}: qty=${useQty} price=${tpPx} offset=${tpOffsetPct}`);

    try {
        // Use the unified reduce-only helper
        const tpOrder = await placeImmediateReduceOnlyTpUnified(
          ex,
          venue,
          symbol,
          side,
          usePrice,   // Base for calculation (avgPrice or DB price)
          useQty,
          tpOffsetPct,
          { 
            hedgeMode, 
            marginMode: posData?.marginMode || marginMode,
            posSide: posData?.posSide 
          },
        );

        if (tpOrder?.id) {
          console.log(`${logPfx}TP Placed successfully: ID=${tpOrder.id}`);
          let savedTp;
          try {
            savedTp = await Order.create({
              follower: followerId,
              signal: `tp-${Date.now()}`,
              symbol,
              side: side === 'buy' ? 'sell' : 'buy',
              type: 'limit',
              qty: useQty,
              price: tpPx, // Approximate, helper might have rounded
              reduceOnly: true,
              venueOrderId: String(tpOrder.id),
              status: 'submitted',
              tag: 'tp',
              meta: { entryPrice: usePrice, tpOffsetPct },
            });
            // Link TP to Entry Order AND Unlock
            if (savedTp) {
              await Order.updateOne(
                  { venueOrderId: String(orderId) }, 
                  { linkedTp: savedTp._id, $unset: { 'meta.tpLock': 1 } }
              );
            }
          } catch (createErr) {
             console.error(`${logPfx}Error saving TP to DB: ${createErr.message}`);
             // Unlock if saving failed (unlikely but safe)
             await Order.updateOne({ venueOrderId: String(orderId) }, { $unset: { 'meta.tpLock': 1 } });
          }
          
          if (savedTp) {
              await logTradeEvent({
                strategyId,
                followerId,
                venue,
                symbol,
                event: 'tp_submitted',
                side: side === 'buy' ? 'sell' : 'buy',
                qty: useQty,
                price: tpPx,
                orderId: String(tpOrder.id),
                logPfx,
              });

              // Watch for TP fill
              watchTpFillAndFinalize({
                ex,
                venue,
                symbol,
                tpOrderId: tpOrder.id,
                followerId,
                strategyId,
                side,
                entryPrice: usePrice,
                qty: useQty,
                logPfx,
              });
          }
        } else {
             // No TP order returned (shouldn't happen if no error thrown)
             await Order.updateOne({ venueOrderId: String(orderId) }, { $unset: { 'meta.tpLock': 1 } });
        }
    } catch (e) {
        console.error(`${logPfx}TP Placement Error: ${e.message}`);
        // Release lock on error
        await Order.updateOne({ venueOrderId: String(orderId) }, { $unset: { 'meta.tpLock': 1 } });
        throw e; // Rethrow to maintain original behavior (or swallow if preferred)
    }


    console.log(
        `${logPfx} [TP_PLACEMENT] SUCCESS: Placed TP for order ${orderId} @ ${tpPx.toFixed(4)}`
    );

    const slOffset = Number(slOffsetPct);
    if (Number.isFinite(slOffset) && slOffset > 0) {
      const slPx =
        side === 'buy'
          ? usePrice * (1 - slOffset)
          : usePrice * (1 + slOffset);
      try {
        const slOrder = await placeImmediateReduceOnlySlUnified(
          ex,
          venue,
          symbol,
          side,
          usePrice,
          useQty,
          slOffset,
          {
            hedgeMode,
            marginMode: posData?.marginMode || marginMode,
            posSide: posData?.posSide,
          },
        );
        if (slOrder?.id) {
          const slOrderId = String(slOrder.id || slOrder.orderId || '');
          await Order.create({
            follower: followerId,
            signal: `sl-${Date.now()}`,
            symbol,
            side: side === 'buy' ? 'sell' : 'buy',
            type: 'stop_market',
            qty: useQty,
            price: slPx,
            reduceOnly: true,
            venueOrderId: slOrderId,
            status: 'submitted',
            tag: 'sl',
            meta: { entryPrice: usePrice, slOffsetPct: slOffset, entryOrderId: String(orderId) },
          });
          await logTradeEvent({
            strategyId,
            followerId,
            venue,
            symbol,
            event: 'sl_submitted',
            side: side === 'buy' ? 'sell' : 'buy',
            qty: useQty,
            price: slPx,
            orderId: slOrderId,
            logPfx,
          });
          await Order.updateOne(
            { venueOrderId: String(orderId) },
            { $set: { 'meta.slOrderId': slOrderId } },
          );
        }
      } catch (e) {
        console.error(`${logPfx}SL Placement Error: ${e.message}`);
      }
    }
    return;
  }

  // ------------------------------------------------------
  // AGGREGATED TP (>= 5 LEGS)
  // ------------------------------------------------------
  const legs = side === 'buy' ? ff.buyLegs : ff.sellLegs;

  if (effectiveTpRules === 'aggregated' && legs.length >= 5) {
    const totalQty = legs.reduce((s, l) => s + l.qty, 0);
    
    // NEW: Wait for position to confirm VWAP from exchange
    // This ensures we use the true exchange average price for TP
    const verifiedPos = await waitForPosition(ex, symbol, side, totalQty);
    
    // Default to manual VWAP if verifiedPos fails/times out
    let usePrice = legs.reduce((s, l) => s + l.price * l.qty, 0) / totalQty;
    
    if (verifiedPos) {
        console.log(`${logPfx}Aggregated TP: Found verifyPos entry=${verifiedPos.entryPrice} size=${verifiedPos.contracts}`);
        usePrice = verifiedPos.entryPrice;
    } else {
        console.log(`${logPfx}Aggregated TP: VerifyPos timeout, using manual VWAP=${usePrice}`);
    }

    const tpPx =
      side === 'buy'
        ? usePrice * (1 + tpOffsetPct)
        : usePrice * (1 - tpOffsetPct);

    const tpOrder = await placeImmediateReduceOnlyTpUnified(
      ex,
      venue,
      symbol,
      side,
      usePrice, // Use verified entry price
      totalQty,
      tpOffsetPct,
      { hedgeMode, marginMode },
    );

    if (tpOrder?.id) {
      let savedTp;
      try {
        savedTp = await Order.create({
          follower: followerId,
          signal: `tp-${Date.now()}`,
          symbol,
          side: side === 'buy' ? 'sell' : 'buy',
          type: 'limit',
          qty: totalQty,
          price: tpPx,
          reduceOnly: true,
          venueOrderId: String(tpOrder.id),
          status: 'submitted',
          tag: 'tp',
          meta: { entryPrice: usePrice, tpOffsetPct },
        });
        if (savedTp) {
            const legOrderIds = legs.map(l => String(l.orderId));
            await Order.updateMany(
                { venueOrderId: { $in: legOrderIds } },
                { linkedTp: savedTp._id }
            );
        }
      } catch (_) {}
      
      await logTradeEvent({
        venue,
        symbol,
        event: 'tp_submitted',
        side: side === 'buy' ? 'sell' : 'buy',
        qty: totalQty,
        price: tpPx,
        orderId: String(tpOrder.id),
        followerId,
        logPfx,
      });

      // TODO: We probably need a specialized watcher for aggregated TPs
      // reuse existing for now
      watchTpFillAndFinalize({
        ex,
        venue,
        symbol,
        tpOrderId: tpOrder.id,
        followerId,
        strategyId: ff.strategy || ff.strategyId,
        side,
        entryPrice: usePrice,
        qty: totalQty,
        logPfx,
      });
    }

    // Reset legs
    ff.buyLegs = [];
    ff.sellLegs = [];
    await ff.save();

    console.log(
      `${logPfx}TP placed (aggregated) qty=${totalQty} tp=${tpPx}`,
    );
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
