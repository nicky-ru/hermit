import type { Address, Hex } from 'viem';
import { keccak256 } from 'viem';
import type { SignedFeedback, Store } from './store.js';
import type { createPaymentWallets } from './x402-facilitator.js';

type Wallets = ReturnType<typeof createPaymentWallets>;
type Request = { to: Address; data: Hex; value?: bigint };

export function transactionJournal(
  store: Store,
  wallet: Wallets['base'] | Wallets['unichain'],
  reader: Wallets['basePublic'] | Wallets['unichainPublic'],
) {
  const chain = wallet.chain.id;
  const signer = wallet.account.address.toLowerCase();

  async function recover(signed: SignedFeedback) {
    const receipt = await reader
      .getTransactionReceipt({ hash: signed.hash })
      .catch(() => undefined);
    if (receipt) {
      await store.confirmTransaction(signed.hash);
      return true;
    }
    try {
      await wallet.sendRawTransaction({
        serializedTransaction: signed.serialized,
      });
    } catch {
      const visible = await reader
        .getTransaction({ hash: signed.hash })
        .catch(() => undefined);
      if (!visible)
        throw new Error(
          'Signed transaction is awaiting broadcast confirmation',
        );
    }
    return false;
  }

  async function drain(beforeNonce = Infinity, requireReceipt = false) {
    for (const signed of await store.pendingTransactions(chain, signer)) {
      if (signed.nonce >= beforeNonce) break;
      const confirmed = await recover(signed);
      if (requireReceipt && !confirmed)
        throw new Error('Earlier signer transaction is awaiting its receipt');
    }
  }

  async function broadcast(signed: SignedFeedback) {
    await drain(signed.nonce);
    // The same signed bytes are safe to resubmit after a timeout or a restart.
    await recover(signed);
    return signed.hash;
  }

  return {
    drain,
    flush: () => drain(Infinity, true),
    broadcast,
    async send(operation: string, request: Request) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const saved = await store.signedTransaction(operation);
        if (saved) return broadcast(saved);
        await drain();
        const [networkNonce, previous] = await Promise.all([
          reader.getTransactionCount({
            address: wallet.account.address,
            blockTag: 'pending',
          }),
          store.lastNonce(chain, signer),
        ]);
        const nonce = Math.max(networkNonce, previous + 1);
        const { gas, maxFeePerGas, maxPriorityFeePerGas } =
          await wallet.prepareTransactionRequest({
            ...request,
            nonce,
            type: 'eip1559',
          });
        if (
          gas === undefined ||
          maxFeePerGas === undefined ||
          maxPriorityFeePerGas === undefined
        )
          throw new Error('Could not estimate transaction fees');
        if ((await reader.getChainId()) !== chain)
          throw new Error('RPC chain does not match the signing rail');
        const serialized = await wallet.account.signTransaction({
          ...request,
          type: 'eip1559',
          nonce,
          gas,
          maxFeePerGas,
          maxPriorityFeePerGas,
          chainId: chain,
        });
        await store.saveSignedTransaction(operation, chain, signer, {
          serialized,
          nonce,
          hash: keccak256(serialized),
        });
        const winner = await store.signedTransaction(operation);
        if (winner) return broadcast(winner);
      }
      throw new Error('Signer is busy');
    },
  };
}
