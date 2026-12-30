import { resolveSavedCounterparty } from '@/lib/counterparty-aliases/server'
import { createAdminClient } from '@/lib/supabase/admin'
import type { SharedReceiptSummary } from '@/lib/shared-receipts-ui'
import type { Json } from '@/types/database'
import { autoConfirmReceipt, type AutoConfirmResult } from './auto-confirm'
import { receiptDuplicateAmounts } from './bulk-review'
import { matchProfileName } from './profile-name-match'
import { confirmSharedPurchase } from './operations'
import { matchExpenseHistory } from './history-match'
import { categoriesByUse } from './categories-by-use'
import type { Category } from '@/lib/validation/schemas'

const BUCKET = 'shared-receipts-private'

/** On by default; set SHORTCUT_AUTO_CONFIRM_ENABLED=false to send everything to the inbox. */
export function isShortcutAutoConfirmEnabled(value: string | undefined): boolean {
  return value?.trim().toLowerCase() !== 'false'
}

function todayInArgentina(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(
    new Date()
  )
}

/** Service-role queries: every one of them is scoped to the token owner. */
export async function autoConfirmShortcutReceipt(
  userId: string,
  deviceId: string,
  receiptId: string,
  category?: Category
): Promise<AutoConfirmResult> {
  const admin = createAdminClient()
  const result = await autoConfirmReceipt(
    {
      today: todayInArgentina,
      async findReceipt() {
        const { data, error } = await admin
          .from('shared_receipts')
          .select('id,status,parsed_payload,created_at')
          .eq('id', receiptId)
          .eq('user_id', userId)
          .maybeSingle()
        if (error) throw error
        return data as SharedReceiptSummary | null
      },
      async resolveAlias(merchant) {
        const match = await resolveSavedCounterparty(admin, userId, merchant)
        if (match?.match_type === 'exact') return match
        const { data, error } = await admin
          .from('counterparty_profiles')
          .select('id,display_name,default_category')
          .eq('user_id', userId)
          .limit(500)
        if (error) throw error
        const profile = matchProfileName(merchant, data ?? [])
        if (profile) return profile
        const { data: history, error: historyError } = await admin
          .from('expenses')
          .select('description,category')
          .eq('user_id', userId)
          .ilike('description', `%${merchant.replace(/[\\%_]/g, '\\$&')}%`)
          .order('date', { ascending: false })
          .limit(100)
        if (historyError) throw historyError
        return matchExpenseHistory(merchant, history ?? []) ?? match
      },
      async listAccounts() {
        const { data, error } = await admin.from('accounts').select('*').eq('user_id', userId)
        if (error) throw error
        return data ?? []
      },
      async listCards() {
        const { data, error } = await admin.from('cards').select('*').eq('user_id', userId)
        if (error) throw error
        return data ?? []
      },
      async defaultAccountId() {
        const { data, error } = await admin
          .from('device_access_tokens')
          .select('default_account_id')
          .eq('id', deviceId)
          .eq('user_id', userId)
          .maybeSingle()
        if (error) throw error
        return data?.default_account_id ?? null
      },
      async hasSimilarExpense(payload) {
        const start = new Date(`${payload.date}T00:00:00.000Z`)
        const end = new Date(start)
        end.setUTCDate(end.getUTCDate() + 1)
        const { data, error } = await admin
          .from('expenses')
          .select('id')
          .eq('user_id', userId)
          .in('amount', receiptDuplicateAmounts(payload))
          .eq('currency', payload.currency)
          .gte('date', start.toISOString())
          .lt('date', end.toISOString())
          .limit(1)
        if (error) throw error
        return !!data?.length
      },
      async listRecentProposals() {
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
        const { data, error } = await admin
          .from('shared_receipts')
          .select('parsed_payload')
          .eq('user_id', userId)
          .neq('id', receiptId)
          .in('status', ['needs_review', 'confirmed'])
          .gte('created_at', since)
          .limit(100)
        if (error) throw error
        return (data ?? []).map((row) => row.parsed_payload)
      },
      async lastIsWant(descriptions) {
        const { data, error } = await admin
          .from('expenses')
          .select('is_want')
          .eq('user_id', userId)
          .in('description', descriptions)
          .not('is_want', 'is', null)
          .order('date', { ascending: false })
          .limit(1)
        if (error) throw error
        return data?.[0]?.is_want ?? null
      },
      async confirm(payload) {
        // Mark first: if the column is missing, nothing is written and the receipt stays in the inbox.
        const { error: markError } = await admin
          .from('shared_receipts')
          .update({ auto_confirmed: true })
          .eq('id', receiptId)
          .eq('user_id', userId)
          .eq('status', 'needs_review')
        if (markError) throw markError
        try {
          const confirmed = await confirmSharedPurchase(userId, receiptId, payload, {
            confirmAtomic: async (ownerId, id, purchase, hash) => {
              const { data, error } = await admin.rpc('confirm_shared_receipt_purchase', {
                p_user_id: ownerId,
                p_receipt_id: id,
                p_payload: JSON.parse(JSON.stringify(purchase)) as Json,
                p_payload_hash: hash,
              })
              if (error || !data?.[0]) throw error ?? new Error('Empty confirmation')
              return data[0] as { outcome: 'confirmed' | 'replay'; expense_id: string }
            },
          })
          const body = confirmed.body as { expense_id?: string }
          if (!body.expense_id) throw new Error('Invalid confirmation result')
          await removeStoredImage(userId, receiptId)
          return { expenseId: body.expense_id }
        } catch (error) {
          await admin
            .from('shared_receipts')
            .update({ auto_confirmed: false })
            .eq('id', receiptId)
            .eq('user_id', userId)
            .eq('status', 'needs_review')
          throw error
        }
      },
    },
    {
      enabled: isShortcutAutoConfirmEnabled(process.env.SHORTCUT_AUTO_CONFIRM_ENABLED),
      category,
    }
  )
  if (!result.ask_category) return result
  // Best effort: without the past expenses the list still works, in its default order.
  const { data } = await admin
    .from('expenses')
    .select('category')
    .eq('user_id', userId)
    .order('date', { ascending: false })
    .limit(500)
  return { ...result, categories: categoriesByUse(data ?? []) }
}

/** Best effort: a committed expense must not become an error because of cleanup. */
async function removeStoredImage(userId: string, receiptId: string): Promise<void> {
  try {
    const admin = createAdminClient()
    const { data } = await admin
      .from('shared_receipts')
      .select('storage_path')
      .eq('id', receiptId)
      .eq('user_id', userId)
      .eq('status', 'confirmed')
      .maybeSingle()
    if (!data?.storage_path) return
    const { data: cleared } = await admin
      .from('shared_receipts')
      .update({ storage_path: null, updated_at: new Date().toISOString() })
      .eq('id', receiptId)
      .eq('user_id', userId)
      .eq('storage_path', data.storage_path)
      .select('id')
      .maybeSingle()
    if (cleared) await admin.storage.from(BUCKET).remove([data.storage_path])
  } catch {
    /* lifecycle cleanup can retry */
  }
}
