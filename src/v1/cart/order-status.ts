import { TransactionStatus } from '../transactions/transactions.schema';
import { OrderStatus } from './cart.schema';

/** Une transaction qui attend encore une action. */
const OPEN_STATUSES: ReadonlySet<string> = new Set([
  TransactionStatus.PENDING,
  TransactionStatus.AWAITING_CONFIRMATION,
]);
const APPROVED: string = TransactionStatus.APPROVED;
const CANCELLED: string = TransactionStatus.CANCELLED;

/**
 * Statut d'une commande à partir des statuts de ses transactions.
 * Renvoie null quand il n'y a aucune transaction connue : le statut
 * enregistré est alors conservé.
 */
export function computeOrderStatus(
  statuses: readonly string[],
): OrderStatus | null {
  if (statuses.length === 0) return null;
  if (statuses.some((s) => OPEN_STATUSES.has(s))) return OrderStatus.PENDING;

  const approved = statuses.filter((s) => s === APPROVED).length;
  if (approved === statuses.length) return OrderStatus.APPROVED;
  if (approved > 0) return OrderStatus.PARTIALLY_APPROVED;
  if (statuses.every((s) => s === CANCELLED)) {
    return OrderStatus.CANCELLED;
  }
  return OrderStatus.REJECTED;
}
