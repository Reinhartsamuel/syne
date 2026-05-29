import { ethers } from 'ethers';
import mongoose from 'mongoose';
import { UserDepositAddress, WalletConfiguration } from '../models.js';
import { deriveEvmWallet } from '../lib/deriveWallet.js';

const BSC_CHAIN_ID = 56;

const ERC20_ABI = [
  'function balanceOf(address) view returns (uint256)',
  'function transfer(address to, uint256 amount) returns (bool)'
];

async function sweepNetwork({
  name,
  rpc,
  usdt,
  nativeSymbol,
  config,
}) {
  const provider = new ethers.JsonRpcProvider(rpc, BSC_CHAIN_ID, { staticNetwork: true });
  const usdtContract = new ethers.Contract(usdt, ERC20_ABI, provider);

  // Use config or fallback to env/default
  const minUsdt = config.sweepMinUsdt || Number(process.env.SWEEP_MIN_USDT || 10);
  const gasTopup = config.sweepGasTopupBnb || process.env.SWEEP_GAS_TOPUP_BNB || '0.002';
  const treasuryKey = config.treasuryPrivateKey || process.env.TREASURY_PRIVATE_KEY;
  const treasuryAddr = config.treasuryAddress || process.env.TREASURY_ADDRESS;

  if (!treasuryKey || !treasuryAddr) {
      console.error('[SWEEP] Missing treasury config');
      return;
  }

  const addrs = await UserDepositAddress.find({
    network: name,
    sweeping: { $ne: true }
  });

  for (const a of addrs) {
    try {
      a.sweeping = true;
      await a.save();

      const bal = await usdtContract.balanceOf(a.address);
      const amount = Number(bal) / 1e6;

      if (amount < minUsdt) {
        a.sweeping = false;
        await a.save();
        continue;
      }

      // ensure gas
      const nativeBal = await provider.getBalance(a.address);
      if (nativeBal < ethers.parseEther(gasTopup)) {
        console.log(`[SWEEP] topping gas for ${a.address}`);

        const treasury = new ethers.Wallet(
          treasuryKey,
          provider
        );

        await treasury.sendTransaction({
          to: a.address,
          value: ethers.parseEther(gasTopup),
        });

        await new Promise(r => setTimeout(r, 10_000));
      }

      // sweep
      const wallet = deriveEvmWallet(a.derivationIndex, provider);
      const tx = await usdtContract
        .connect(wallet)
        .transfer(treasuryAddr, bal);

      await tx.wait(1);

      a.lastSweepAt = new Date();
      a.sweeping = false;
      await a.save();

      console.log(
        `[SWEEPED] ${name} ${amount} USDT from ${a.address}`
      );

    } catch (e) {
      console.error(`[SWEEP ERROR] ${name}`, a.address, e.message);
      a.sweeping = false;
      await a.save();
    }
  }
}

async function sweepTreasury({
  rpc,
  usdt,
  config
}) {
    // Check required config
    if (!config.coldWalletAddress || !config.treasuryPrivateKey || !config.treasurySweepThreshold) {
        return;
    }

    try {
        const provider = new ethers.JsonRpcProvider(rpc, BSC_CHAIN_ID, { staticNetwork: true });
        const usdtContract = new ethers.Contract(usdt, ERC20_ABI, provider);
        const treasury = new ethers.Wallet(config.treasuryPrivateKey, provider);

        const bal = await usdtContract.balanceOf(treasury.address);
        const amount = Number(bal) / 1e6;

        if (amount >= config.treasurySweepThreshold) {
             console.log(`[TREASURY SWEEP] Balance ${amount} >= Threshold ${config.treasurySweepThreshold}. Sweeping to Cold Wallet.`);
             
             const tx = await usdtContract
                .connect(treasury)
                .transfer(config.coldWalletAddress, bal);
             
             await tx.wait(1);
             console.log(`[TREASURY SWEEP] Swept ${amount} USDT to ${config.coldWalletAddress}`);
        }

    } catch (e) {
        console.error('[TREASURY SWEEP ERROR]', e.message);
    }
}

export async function runEvmSweeper() {
  const config = await WalletConfiguration.findOne() || {};

  await sweepNetwork({
    name: 'BEP20',
    rpc: process.env.BSC_RPC,
    usdt: process.env.USDT_BEP20,
    nativeSymbol: 'BNB',
    config,
  });
  
  await sweepTreasury({
      rpc: process.env.BSC_RPC,
      usdt: process.env.USDT_BEP20,
      config
  });
}
