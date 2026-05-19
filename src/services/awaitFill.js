// src/utils/awaitFilled.js

export async function awaitFilled(
  ex,
  symbol,
  orderRef,
  {
    timeoutMs = 120000,
    pollMs = 1500,
  } = {},
) {
  const idLower = String(ex.id || '').toLowerCase();
  const isBybit = idLower === 'bybit';

  let targetId = null;
  let targetCid = null;

  if (typeof orderRef === 'string') {
    targetId = orderRef;
  } else if (orderRef && typeof orderRef === 'object') {
    targetId = String(orderRef.id || orderRef.orderId || '') || null;
    targetCid = String(orderRef.clientOrderId || orderRef.clOrdId || '') || null;
  }

  if (!targetId && !targetCid) {
    throw new Error('awaitFilled: missing order id/clientOrderId');
  }

  const matchOrder = (o = {}) => {
    const oid = String(o.id || o.orderId || '');
    const cid = String(o.clientOrderId || o.clOrdId || '');
    if (targetId && oid && oid === targetId) return true;
    if (targetCid && cid && cid === targetCid) return true;
    return false;
  };

  const isClosed = (st) => String(st || '').toLowerCase() === 'closed';
  const isDead = (st) =>
    /(canceled|cancelled|rejected|expired)/i.test(String(st || ''));
  const isFilled = (o = {}) => {
    const filled = Number(o.filled ?? o.info?.cumExecQty ?? 0);
    const remaining = Number(o.remaining ?? o.info?.leavesQty ?? 0);
    const amount = Number(o.amount ?? o.info?.qty ?? 0);
    if (filled > 0) return true;
    if (amount > 0 && remaining === 0) return true;
    return false;
  };

  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    // 1) open orders
    try {
      const open = await ex.fetchOpenOrders(symbol);
      const hit = open?.find(matchOrder);
      if (hit) {
        const st = String(hit.status || '').toLowerCase();
        if (isClosed(st)) {
          if (isFilled(hit)) return hit;
          throw new Error(`Order ended: closed-no-fill`);
        }
        if (isDead(st)) throw new Error(`Order ended: ${st}`);
      }
    } catch {}

    // 2) closed orders
    try {
      const closed = await ex.fetchClosedOrders(symbol, undefined, 200);
      const fin = closed?.find(matchOrder);
      if (fin) {
        const st = String(fin.status || '').toLowerCase();
        if (isClosed(st)) {
          if (isFilled(fin)) return fin;
          throw new Error(`Order ended: closed-no-fill`);
        }
        if (isDead(st)) throw new Error(`Order ended: ${st}`);
      }
    } catch {}

    // 3) direct fetch
    try {
      const params = isBybit ? { acknowledged: true } : {};
      const direct = await ex.fetchOrder(
        targetId || targetCid,
        symbol,
        params,
      );
      if (direct) {
        const st = String(direct.status || '').toLowerCase();
        if (isClosed(st)) {
          if (isFilled(direct)) return direct;
          throw new Error(`Order ended: closed-no-fill`);
        }
        if (isDead(st)) throw new Error(`Order ended: ${st}`);
      }
    } catch {}

    await new Promise((r) => setTimeout(r, pollMs));
  }

  throw new Error(
    `Order ${targetId || targetCid} not filled within ${timeoutMs}ms`,
  );
}
