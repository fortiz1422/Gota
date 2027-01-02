// Client-safe: forms import these rules, so this module must not pull in server code.
import type { LiveBreakdownRow } from '@/lib/live-balance'

export function getBalanceForAccount(
  breakdown: LiveBreakdownRow[],
  accountId: string
): number | null {
  return breakdown.find((account) => account.id === accountId)?.saldo ?? null
}

export function hasSufficientFunds(
  availableBalance: number,
  requestedAmount: number,
  epsilon = 0.01
): boolean {
  return requestedAmount <= availableBalance + epsilon
}
