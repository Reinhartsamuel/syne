// lib/deriveWallet.js
import { ethers } from "ethers";

const MNEMONIC = process.env.DEPOSIT_MNEMONIC;

export function deriveEvmWallet(index, provider) {
  const root = ethers.HDNodeWallet.fromPhrase(MNEMONIC);

  // ❗ NO "m/" prefix
  const wallet = root
    .derivePath(`44'/60'/0'/0/${index}`)
    .connect(provider);

  return wallet;
}
