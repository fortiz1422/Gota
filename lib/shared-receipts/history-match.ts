import { normalizeCounterpartyAlias } from '@/lib/counterparty-aliases/normalize'
import type {
  CounterpartyAliasCandidate,
  CounterpartyAliasMatch,
} from '@/lib/counterparty-aliases/resolve'

/** Times a merchant must have been loaded, always the same way, to be trusted. */
export const HISTORY_MIN_EXPENSES = 2

function safeNormalize(value: string): string | null {
  try {
    return normalizeCounterpartyAlias(value)
  } catch {
    return null
  }
}

/**
 * A merchant always filed under one category counts as known, with no saved profile.
 * Descriptions match whole, or by their last part ("Tabaco · Miguel Orlando").
 */
export function matchExpenseHistory(
  merchant: string,
  expenses: Array<{ description: string | null; category: string }>
): CounterpartyAliasMatch | null {
  const wanted = safeNormalize(merchant)
  if (!wanted) return null
  const found = expenses.filter((expense) => {
    const description = expense.description ?? ''
    return [description, description.split(' · ').at(-1) ?? ''].some(
      (part) => safeNormalize(part) === wanted
    )
  })
  if (found.length < HISTORY_MIN_EXPENSES) return null
  const { category } = found[0]
  if (found.some((expense) => expense.category !== category)) return null
  return {
    alias_id: '',
    profile_id: '',
    alias_value: merchant,
    normalized_value: wanted,
    display_name: merchant,
    default_category: category as CounterpartyAliasCandidate['default_category'],
    match_type: 'exact',
  }
}
