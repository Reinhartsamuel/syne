// lib/deriveAddress.js
import { ethers } from "ethers";

const MNEMONIC = process.env.DEPOSIT_MNEMONIC;

export function deriveEvmAddress(index) {
  const root = ethers.HDNodeWallet.fromPhrase(MNEMONIC);

  // ❗ NO "m/" prefix in ethers v6
  const child = root.derivePath(`44'/60'/0'/0/${index}`);

  return {
    address: child.address,
    privateKey: child.privateKey
  };
}
