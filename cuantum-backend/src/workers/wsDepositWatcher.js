import { ethers } from 'ethers';
import { UserDepositAddress, Deposit, User, UserCredit } from '../models.js';
import mongoose from 'mongoose';

const ABI = [
  'event Transfer(address indexed from, address indexed to, uint256 value)'
];

const DECIMALS = 6; // match existing watcher

export class WsDepositWatcher {
  constructor({ network, rpcWss, rpcHttp, usdtAddress, lookbackBlocks = 1000, addressRepollMs = 45000, maxFilterAddresses = 1000 }) {
    this.network = network;
    this.rpcWss = rpcWss;
    this.rpcHttp = rpcHttp;
    this.usdtAddress = usdtAddress;
    this.lookbackBlocks = lookbackBlocks;
    this.addressRepollMs = addressRepollMs;
    this.maxFilterAddresses = maxFilterAddresses;

    this.httpProvider = new ethers.JsonRpcProvider(this.rpcHttp);
    this.wsProvider = null;
    this.contract = null;
    this.lastSeenBlock = 0;
    this.depositAddresses = new Set();
    this.activeFilters = [];
    this.addressPollTimer = null;
    this._stopped = false;
    this._reconnecting = false;
    this._reconnectAttempts = 0;
    this._maxReconnectAttempts = 20;
  }

  async start() {
    console.log(`[wsWatcher] Starting ${this.network} watcher...`);
    await this.refreshAddresses();
    await this.connect();
    this.startAddressPoll();
  }

  async stop() {
    this._stopped = true;
    clearInterval(this.addressPollTimer);
    this.removeListeners();
    if (this.wsProvider) {
      try { this.wsProvider.destroy(); } catch {}
      this.wsProvider = null;
    }
  }

  // ---- Address loading ----

  async refreshAddresses() {
    const docs = await UserDepositAddress.find({ network: this.network }).lean();
    this.depositAddresses = new Set(docs.map(d => d.address.toLowerCase()));
    return this.depositAddresses;
  }

  // ---- Connection lifecycle ----

  async connect() {
    if (this._stopped) return;
    this.removeListeners();
    if (this.wsProvider) {
      try { this.wsProvider.destroy(); } catch {}
      this.wsProvider = null;
    }

    const ws = new WebSocket(this.rpcWss);

    ws.addEventListener('open', async () => {
      console.log(`[wsWatcher] WebSocket connected (${this.network})`);
      this._reconnectAttempts = 0;
      this.wsProvider = new ethers.WebSocketProvider(ws);
      this.contract = new ethers.Contract(this.usdtAddress, ABI, this.wsProvider);
      try {
        await this.catchUp();
      } catch (err) {
        console.error(`[wsWatcher] Catch-up failed:`, err.message);
      }
      try {
        await this.subscribeLive();
      } catch (err) {
        console.error(`[wsWatcher] Subscribe live failed:`, err.message);
      }
    });

    ws.addEventListener('close', (event) => {
      console.warn(`[wsWatcher] WebSocket closed code=${event.code} (${this.network})`);
      this.scheduleReconnect();
    });

    ws.addEventListener('error', () => {
      // close event follows
    });
  }

  scheduleReconnect() {
    if (this._stopped || this._reconnecting) return;
    this._reconnecting = true;
    this._reconnectAttempts++;
    if (this._reconnectAttempts > this._maxReconnectAttempts) {
      console.error(`[wsWatcher] Max reconnect attempts (${this._maxReconnectAttempts}) reached`);
      return;
    }
    const delay = Math.min(
      2000 * Math.pow(2, this._reconnectAttempts - 1) + Math.random() * 1000,
      60000
    );
    console.log(`[wsWatcher] Reconnecting in ${Math.round(delay)}ms (attempt ${this._reconnectAttempts})`);
    setTimeout(() => {
      this._reconnecting = false;
      this.connect();
    }, delay);
  }

  // ---- Catch-up scan (via HTTP) ----

  async catchUp() {
    const latest = await this.httpProvider.getBlockNumber();
    const fromBlock = this.lastSeenBlock > 0 ? this.lastSeenBlock + 1 : latest - this.lookbackBlocks;
    if (fromBlock >= latest) return;

    console.log(`[wsWatcher] Catch-up blocks ${fromBlock} → ${latest}`);
    const addrs = Array.from(this.depositAddresses);
    const batches = this.chunk(addrs);

    for (const batch of batches) {
      const contract = new ethers.Contract(this.usdtAddress, ABI, this.httpProvider);
      const filter = contract.filters.Transfer(null, batch);
      const logs = await contract.queryFilter(filter, fromBlock, latest);
      for (const log of logs) {
        await this.creditDeposit(log);
      }
    }

    this.lastSeenBlock = latest;
    console.log(`[wsWatcher] Catch-up complete, lastSeenBlock=${latest}`);
  }

  // ---- Live subscription (via WS) ----

  chunk(arr) {
    const result = [];
    for (let i = 0; i < arr.length; i += this.maxFilterAddresses) {
      result.push(arr.slice(i, i + this.maxFilterAddresses));
    }
    return result;
  }

  removeListeners() {
    for (const f of this.activeFilters) {
      try { this.contract?.off(f); } catch {}
    }
    this.activeFilters = [];
  }

  async subscribeLive() {
    this.removeListeners();
    const addrs = Array.from(this.depositAddresses);
    if (addrs.length === 0) {
      console.log(`[wsWatcher] No deposit addresses to subscribe`);
      return;
    }

    const batches = this.chunk(addrs);
    this.activeFilters = [];

    for (const batch of batches) {
      const filter = this.contract.filters.Transfer(null, batch);
      this.contract.on(filter, (...args) => {
        const event = args[args.length - 1];
        this.lastSeenBlock = event.blockNumber;
        this.creditDeposit(event).catch(err => {
          console.error(`[wsWatcher] Handler error:`, err.message);
        });
      });
      this.activeFilters.push(filter);
    }

    console.log(`[wsWatcher] Live: ${batches.length} filter(s), ${addrs.length} addresses`);
  }

  // ---- Address refresh (poll DB) ----

  startAddressPoll() {
    clearInterval(this.addressPollTimer);
    this.addressPollTimer = setInterval(async () => {
      if (this._stopped) return;
      const oldSize = this.depositAddresses.size;
      await this.refreshAddresses();
      if (this.depositAddresses.size !== oldSize) {
        console.log(`[wsWatcher] Addresses changed (${oldSize} → ${this.depositAddresses.size}) — resubscribing`);
        await this.subscribeLive();
      }
    }, this.addressRepollMs);
  }

  // ---- Credit logic (identical semantics to evmDepositWatcher.js) ----

  async creditDeposit(log) {
    const to = log.args.to.toLowerCase();
    const amount = Number(log.args.value) / 10 ** DECIMALS;
    const txHash = log.transactionHash;

    if (!this.depositAddresses.has(to)) return;

    const exists = await Deposit.findOne({ txHash });
    if (exists) return;

    const addr = await UserDepositAddress.findOne({
      address: { $regex: new RegExp(`^${to}$`, 'i') },
      network: this.network,
    });
    if (!addr) return;

    const session = await mongoose.startSession();
    session.startTransaction();
    try {
      await Deposit.create([{
        user: addr.user,
        method: 'USDT',
        amount,
        currency: 'USD',
        status: 'approved',
        network: this.network,
        txHash,
        auto: true,
      }], { session });

      await User.updateOne(
        { _id: addr.user },
        { $inc: { credits: amount } },
        { session }
      );

      await UserCredit.updateOne(
        { user: addr.user },
        { $inc: { balance: amount } },
        { upsert: true, session }
      );

      await session.commitTransaction();
      console.log(`[AUTO CREDIT] ${this.network} ${amount} (tx: ${txHash})`);
    } catch (e) {
      await session.abortTransaction();
      console.error(`[wsWatcher] Credit error: ${e.message}`);
    } finally {
      session.endSession();
    }
  }
}
