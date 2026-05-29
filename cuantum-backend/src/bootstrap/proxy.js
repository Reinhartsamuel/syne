/**
 * bootstrap/proxy.js
 *
 * Installs a global forward proxy for ALL outbound HTTP(S) traffic from this
 * process, covering both runtime paths used in this codebase:
 *
 *   1. Node native fetch (undici) — used by ccxt v4 and ethers v6.
 *      Requires setGlobalDispatcher(); the legacy `agent` property is silently
 *      ignored by undici.
 *
 *   2. Node http/https core agents (axios) — used by @binance/futures-connector
 *      (UMFutures). Patched by global-agent bootstrap().
 *
 * Gated by EXCHANGE_PROXY_URL. If unset → no-op (direct egress preserved).
 * The password embedded in the URL is never logged; only host:port is printed.
 *
 * MongoDB (mongoose raw TCP) is unaffected by either mechanism.
 */

const url = process.env.EXCHANGE_PROXY_URL;

if (!url) {
  console.log('[proxy] disabled (direct egress)');
} else {
  // Mask credentials from logs
  let displayHost;
  try {
    displayHost = new URL(url).host;
  } catch {
    displayHost = '<invalid-url>';
  }

  // ── 1. undici global dispatcher (covers ccxt v4 native fetch + ethers v6) ──
  const { setGlobalDispatcher, ProxyAgent } = await import('undici');
  setGlobalDispatcher(new ProxyAgent(url));

  // ── 2. global-agent bootstrap (covers axios / http+https core agents) ──
  process.env.GLOBAL_AGENT_HTTP_PROXY = url;
  process.env.GLOBAL_AGENT_HTTPS_PROXY = url;

  let bootstrapped = false;
  try {
    const mod = await import('global-agent');
    // Handle both named export and default export shapes
    const bootstrapFn = mod.bootstrap ?? mod.default?.bootstrap ?? mod.default;
    if (typeof bootstrapFn !== 'function') throw new Error('bootstrap export not found');
    bootstrapFn();
    bootstrapped = true;
  } catch (err) {
    console.warn('[proxy] global-agent bootstrap failed:', err.message);
  }

  console.log(
    `[proxy] enabled → ${displayHost}` +
      (bootstrapped ? ' (undici + global-agent)' : ' (undici only — global-agent skipped)')
  );
}
