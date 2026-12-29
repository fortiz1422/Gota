import { normalizeCounterpartyAlias } from '@/lib/counterparty-aliases/normalize'
import type {
  CounterpartyAliasCandidate,
  CounterpartyAliasMatch,
} from '@/lib/counterparty-aliases/resolve'

function safeNormalize(value: string): string | null {
  try {
    return normalizeCounterpartyAlias(value)
  } catch {
    return null
  }
}

/** A saved profile's own name counts as an exact alias, when only one profile has it. */
export function matchProfileName(
  merchant: string,
  profiles: Array<{ id: string; display_name: string; default_category: string | null }>
): CounterpartyAliasMatch | null {
  const wanted = safeNormalize(merchant)
  if (!wanted) return null
  const found = profiles.filter((profile) => safeNormalize(profile.display_name) === wanted)
  if (found.length !== 1) return null
  return {
    alias_id: '',
    profile_id: found[0].id,
    alias_value: merchant,
    normalized_value: wanted,
    display_name: found[0].display_name,
    default_category: found[0].default_category as CounterpartyAliasCandidate['default_category'],
    match_type: 'exact',
  }
}
