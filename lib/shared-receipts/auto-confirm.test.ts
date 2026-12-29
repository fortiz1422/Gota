import { describe, expect, it, vi } from 'vitest'
import { autoConfirmReceipt, type AutoConfirmDeps } from './auto-confirm'

const ACCOUNT = '11111111-1111-4111-8111-111111111111'

const proposal = {
  transaction_type: 'purchase',
  amount: 4100,
  currency: 'ARS',
  occurred_at: '2026-12-29T09:00:00-03:00',
  merchant_or_counterparty: 'Kiosco Sol',
  payment_rail: 'bank_transfer',
  operation_status: 'completed',
}

const match = {
  alias_id: 'a',
  profile_id: 'p',
  alias_value: 'Kiosco Sol',
  normalized_value: 'kiosco sol',
  display_name: 'Kiosco',
  default_category: 'Kiosco y Varios' as const,
  match_type: 'exact' as const,
}

function setup(overrides: Partial<AutoConfirmDeps> = {}, evidence: object = {}) {
  const confirm = vi.fn(async () => ({ expenseId: 'expense-1' }))
  const deps: AutoConfirmDeps = {
    today: () => '2026-12-29',
    findReceipt: async () => ({
      id: 'r1',
      status: 'needs_review',
      created_at: '2026-12-29T12:00:00Z',
      parsed_payload: { ...proposal, ...evidence },
    }),
    resolveAlias: async () => match,
    listAccounts: async () => [{ id: ACCOUNT, name: 'Galicia', type: 'bank', archived: false } as never],
    listCards: async () => [],
    defaultAccountId: async () => ACCOUNT,
    hasSimilarExpense: async () => false,
    listRecentProposals: async () => [],
    lastIsWant: async () => null,
    confirm,
    ...overrides,
  }
  return { confirm, run: (enabled = true) => autoConfirmReceipt(deps, { enabled }) }
}

describe('autoConfirmReceipt', () => {
  it('creates the expense when there is no doubt', async () => {
    const { run, confirm } = setup()
    await expect(run()).resolves.toMatchObject({
      outcome: 'confirmed',
      expense_id: 'expense-1',
      message: 'Cargado: $4.100 en Kiosco',
    })
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ account_id: ACCOUNT, payment_method: 'TRANSFER', is_want: false })
    )
  })

  it('copies the last want/need mark for the merchant', async () => {
    const { run, confirm } = setup({ lastIsWant: async () => true })
    await run()
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ is_want: true }))
  })

  it.each<[string, Partial<AutoConfirmDeps>, object]>([
    ['unknown merchant', { resolveAlias: async () => null }, {}],
    ['similar alias only', { resolveAlias: async () => ({ ...match, match_type: 'suggestion' }) }, {}],
    ['no account', { defaultAccountId: async () => null }, {}],
    ['another bank on the receipt', {}, { account_hint: 'Banco Nación' }],
    ['unidentified card', {}, { payment_rail: 'unknown', card_brand: 'Visa' }],
    ['pending operation', {}, { operation_status: 'pending' }],
    ['unknown status', {}, { operation_status: 'unknown' }],
    ['warnings', {}, { warnings: ['monto borroso'] }],
    ['no amount', {}, { amount: null }],
    ['no currency', {}, { currency: null }],
    ['old date', {}, { occurred_at: '2025-12-29T09:00:00-03:00' }],
    ['future date', {}, { occurred_at: '2027-01-02T09:00:00-03:00' }],
    ['not a purchase', {}, { transaction_type: 'card_payment' }],
    ['similar expense', { hasSimilarExpense: async () => true }, {}],
    ['same payment in another capture', { listRecentProposals: async () => [proposal] }, {}],
    ['a failing query', { hasSimilarExpense: async () => { throw new Error('db') } }, {}],
  ])('leaves it in the inbox: %s', async (_name, overrides, evidence) => {
    const { run, confirm } = setup(overrides, evidence)
    await expect(run()).resolves.toMatchObject({ outcome: 'needs_review', expense_id: null })
    expect(confirm).not.toHaveBeenCalled()
  })

  it('does nothing when switched off', async () => {
    const { run, confirm } = setup()
    await expect(run(false)).resolves.toMatchObject({ outcome: 'needs_review' })
    expect(confirm).not.toHaveBeenCalled()
  })
})
