import type { Proof } from './model.js';

export function lastExecutedCommitment(proof: Proof | null) {
  if (!proof?.treasury) return;
  const treasury = proof.treasury.address.toLowerCase();
  const events = proof.transactionHistory.filter(
    (tx) =>
      tx.network === 'eip155:84532' && tx.treasury?.toLowerCase() === treasury,
  );
  const swaps = events
    .filter((tx) => tx.kind === 'rebalance' && Number(tx.swapsCount) > 0)
    .sort(
      (a, b) =>
        Number(b.block) - Number(a.block) ||
        (b.logIndex ?? 0) - (a.logIndex ?? 0),
    );
  for (const swap of swaps) {
    const commitment = events.find(
      (tx) =>
        tx.kind === 'weightsCommitted' && tx.epoch && tx.epoch === swap.epoch,
    );
    if (commitment?.thesisHash)
      return { commitment, swap, thesisHash: commitment.thesisHash };
  }
}
