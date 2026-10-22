import mongoose from 'mongoose';
import fetch from 'node-fetch';
import { TradeEvent } from '../models.js';

const TG_MAX_TEXT_LENGTH = 4000;
const TG_TIMEOUT_MS = Math.max(1000, Number(process.env.TELEGRAM_TIMEOUT_MS || 10000));
const TG_MAX_RETRIES = Math.min(6, Math.max(1, Number(process.env.TELEGRAM_MAX_RETRIES || 3)));
const TG_BASE_RETRY_MS = Math.max(250, Number(process.env.TELEGRAM_BASE_RETRY_MS || 1200));
let telegramQueue = Promise.resolve();

function fmt(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return String(n);
  return x.toFixed(6);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function trimTelegramText(text) {
  const value = String(text || '');
  if (value.length <= TG_MAX_TEXT_LENGTH) return value;
  return `${value.slice(0, TG_MAX_TEXT_LENGTH - 1)}…`;
}

function parseRetryAfterMs(body) {
  if (!body) return null;
  try {
    const parsed = JSON.parse(body);
    const sec = Number(parsed?.parameters?.retry_after);
    if (Number.isFinite(sec) && sec > 0) return sec * 1000;
  } catch {}
  return null;
}

async function sendTelegramNow(text, token, chatId) {
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  for (let attempt = 1; attempt <= TG_MAX_RETRIES; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), TG_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }),
        signal: controller.signal,
      });
      const body = await res.text().catch(() => '');
      if (res.ok) return true;
      const retryAfterMs = parseRetryAfterMs(body);
      const retriable = res.status === 429 || res.status >= 500;
      if (retriable && attempt < TG_MAX_RETRIES) {
        const delayMs = retryAfterMs || TG_BASE_RETRY_MS * attempt;
        console.log(
          `[Telegram] transient failure ${res.status}${body ? ` body=${body}` : ''}; retry ${attempt + 1}/${TG_MAX_RETRIES} in ${delayMs}ms`,
        );
        await sleep(delayMs);
        continue;
      }
      console.log(
        `[Telegram] send failed: ${res.status} ${res.statusText}${body ? ` body=${body}` : ''}`,
      );
      return false;
    } catch (e) {
      const code = e?.cause?.code || e?.code || '';
      const msg = e?.cause?.message || e?.message || String(e);
      const retriable =
        code === 'ETIMEDOUT' ||
        code === 'ECONNRESET' ||
        code === 'EAI_AGAIN' ||
        code === 'ENOTFOUND' ||
        /timed out|timeout|network|fetch failed|socket hang up/i.test(msg);
      if (retriable && attempt < TG_MAX_RETRIES) {
        const delayMs = TG_BASE_RETRY_MS * attempt;
        console.log(
          `[Telegram] transient error: ${code || msg}; retry ${attempt + 1}/${TG_MAX_RETRIES} in ${delayMs}ms`,
        );
        await sleep(delayMs);
        continue;
      }
      console.log(`[Telegram] send failed: ${code || msg}`);
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }
  return false;
}

export async function sendTelegram(text) {
  const enabled = String(process.env.TELEGRAM_ENABLED || '').toLowerCase() === 'true';
  const token = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = String(process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!enabled || !token || !chatId) return;
  const safeText = trimTelegramText(text);
  telegramQueue = telegramQueue
    .catch(() => {})
    .then(() => sendTelegramNow(safeText, token, chatId));
  return telegramQueue;
}

export async function logTradeEvent({
  strategyId,
  followerId,
  venue,
  symbol,
  event,
  side,
  qty,
  price,
  orderId,
  pnl = null,
  meta = {},
  logPfx = '',
}) {
  const v = venue || 'unknown';
  const sym = symbol || '';
  const sideU = side != null ? String(side).toUpperCase() : '';
  const msg =
    `${logPfx}[${v}] ${event.toUpperCase()} ${sym} side=${sideU} qty=${fmt(qty)} px=${fmt(price)} ` +
    `order=${String(orderId || '')}` +
    (pnl != null ? ` pnl=${fmt(pnl)}` : '');
  console.log(msg);

  try {
    await TradeEvent.create({
      strategy: strategyId || undefined,
      follower: followerId || undefined,
      venue: v,
      symbol: sym,
      event,
      side,
      qty: Number(qty),
      price: Number(price),
      orderId: String(orderId || ''),
      pnl: pnl != null ? Number(pnl) : null,
      meta,
    });
  } catch (e) {}

  const tgText =
    `[${v}] ${event.toUpperCase()} ${sym} side=${sideU} qty=${fmt(qty)} px=${fmt(price)} ` +
    `order=${String(orderId || '')}` +
    (pnl != null ? ` pnl=${fmt(pnl)}` : '');
  sendTelegram(tgText);
}
