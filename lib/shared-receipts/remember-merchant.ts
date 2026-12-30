import { AliasCreateSchema } from '@/lib/counterparty-aliases/schemas'
import { resolveSavedCounterparty } from '@/lib/counterparty-aliases/server'
import { createAdminClient } from '@/lib/supabase/admin'
import type { Category } from '@/lib/validation/schemas'
import { matchExpenseHistory } from './history-match'

/**
 * Saves the merchant with the category just picked, so the next payment loads by itself.
 * A merchant already filed under other categories is not saved: it keeps being asked.
 */
export async function rememberMerchant(
  userId: string,
  receiptId: string,
  category: Category
): Promise<void> {
  const admin = createAdminClient()
  const { data: receipt } = await admin
    .from('shared_receipts')
    .select('parsed_payload')
    .eq('id', receiptId)
    .eq('user_id', userId)
    .maybeSingle()
  const merchant = (receipt?.parsed_payload as { merchant_or_counterparty?: unknown } | null)
    ?.merchant_or_counterparty
  if (typeof merchant !== 'string') return
  const alias = AliasCreateSchema.safeParse({ alias_value: merchant, source: 'receipt' })
  if (!alias.success) return

  const { data: history, error } = await admin
    .from('expenses')
    .select('description,category')
    .eq('user_id', userId)
    .ilike('description', `%${merchant.replace(/[\\%_]/g, '\\$&')}%`)
    .limit(100)
  if (error) return
  const past = history ?? []
  // Repeated so that a single expense is enough to compare categories.
  if (past.length && matchExpenseHistory(merchant, [...past, ...past])?.default_category !== category)
    return

  const saved = await resolveSavedCounterparty(admin, userId, merchant)
  if (saved?.match_type === 'exact') return
  const { data: profile } = await admin
    .from('counterparty_profiles')
    .insert({ user_id: userId, display_name: merchant.slice(0, 100), default_category: category })
    .select('id')
    .single()
  if (!profile) return
  const { error: aliasError } = await admin
    .from('counterparty_aliases')
    .insert({ ...alias.data, source: 'receipt', user_id: userId, profile_id: profile.id })
  if (aliasError)
    await admin.from('counterparty_profiles').delete().eq('id', profile.id).eq('user_id', userId)
}
