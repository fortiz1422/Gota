import { todayAR } from '@/lib/format'
import type { LiveBreakdownRow } from '@/lib/live-balance'
import { getBalanceForAccount, hasSufficientFunds } from '@/lib/sufficient-funds'
import type { Currency } from '@/types/database'

export const BALANCE_CHECK_TIMEOUT_MS = 3000

/**
 * The origin balance when it does not cover the transfer. `null` means "save as usual":
 * enough funds, a future date, or a balance that could not be read. Never blocks.
 */
export async function findShortBalance({
  accountId,
  currency,
  amount,
  date,
}: {
  accountId: string
  currency: Currency
  amount: number
  date: string
}): Promise<number | null> {
  if (date > todayAR()) return null
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), BALANCE_CHECK_TIMEOUT_MS)
  try {
    const res = await fetch(
      `/api/dashboard/account-breakdown?currency=${currency}`,
      { cache: 'no-store', signal: timeout.signal }
    )
    if (!res.ok) return null
    const data = (await res.json()) as { breakdown: LiveBreakdownRow[] }
    const balance = getBalanceForAccount(data.breakdown, accountId)
    // An account missing from the response is unreadable, not empty.
    if (balance === null || !Number.isFinite(balance)) return null
    return hasSufficientFunds(balance, amount) ? null : balance
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** `$80.000`, `US$1.264,02`, `-$1.500`. ARS shows cents only when there are any. */
export function formatBalanceForWarning(
  balance: number,
  currency: Currency
): string {
  const cents = Math.round(balance * 100)
  const digits = currency === 'USD' || cents % 100 !== 0 ? 2 : 0
  const amount = new Intl.NumberFormat('es-AR', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Math.abs(cents) / 100)
  return `${cents < 0 ? '-' : ''}${currency === 'USD' ? 'US$' : '$'}${amount}`
}
