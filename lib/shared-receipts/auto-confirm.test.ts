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
      message: 'Cargado: $4.100 en Kiosco\nKiosco y Varios · Galicia · Hoy',
    })
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ account_id: ACCOUNT, payment_method: 'TRANSFER', is_want: false })
    )
  })

  it('uses today when a completed receipt shows no date', async () => {
    const { run, confirm } = setup({}, { occurred_at: null })
    await expect(run()).resolves.toMatchObject({
      message: 'Cargado: $4.100 en Kiosco\nKiosco y Varios · Galicia · Hoy',
    })
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ date: '2026-12-29' }))
  })

  it('matches a card saved without digits by brand and bank', async () => {
    const card = { id: '22222222-2222-4222-8222-222222222222', name: 'BNA MASTER', account_id: ACCOUNT, last_four: null, archived: false }
    const { run, confirm } = setup(
      { listCards: async () => [card as never] },
      { payment_rail: 'credit_card', card_brand: 'Mastercard', card_issuer: 'Banco Nación', card_last_four: '3245' }
    )
    await run()
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ card_id: card.id }))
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
    ['an unknown bank on the receipt', {}, { account_hint: 'Banco Macro • Cuenta 1' }],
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

  const accounts = [
    { id: ACCOUNT, name: 'Banco Nación', type: 'bank', archived: false },
    { id: '22222222-2222-4222-8222-222222222222', name: 'BBVA', type: 'bank', archived: false },
    { id: '33333333-3333-4333-8333-333333333333', name: 'Mendel', type: 'digital', archived: false },
    { id: '44444444-4444-4444-8444-444444444444', name: 'MercadoPago', type: 'digital', archived: false },
  ] as never

  it.each<[string, object, string]>([
    ['Nación', { account_hint: 'Banco Nación • Cuenta 5964' }, ACCOUNT],
    ['BBVA, not the default', { account_hint: 'BBVA • Cuenta 1234' }, '22222222-2222-4222-8222-222222222222'],
    ['Mercado Pago', { account_hint: 'Mercado Pago • CA 4801' }, '44444444-4444-4444-8444-444444444444'],
    ['a Mendel card', { payment_rail: 'credit_card', card_brand: 'Visa', card_issuer: 'MENDEL' }, '33333333-3333-4333-8333-333333333333'],
  ])('takes the account named on the receipt: %s', async (_name, evidence, id) => {
    const { run, confirm } = setup({ listAccounts: async () => accounts }, evidence)
    await expect(run()).resolves.toMatchObject({ outcome: 'confirmed' })
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ account_id: id }))
  })

  it('does not turn an unmatched bank credit card into a debit', async () => {
    const { run, confirm } = setup(
      { listAccounts: async () => accounts },
      { payment_rail: 'credit_card', card_brand: 'Visa', card_issuer: 'BBVA' }
    )
    await expect(run()).resolves.toMatchObject({ outcome: 'needs_review' })
    expect(confirm).not.toHaveBeenCalled()
  })

  it('asks for the category when it is the only thing missing', async () => {
    const { run, confirm } = setup({ resolveAlias: async () => null })
    await expect(run()).resolves.toMatchObject({
      outcome: 'needs_review',
      ask_category: '$4.100 en Kiosco Sol. ¿Qué categoría?',
    })
    expect(confirm).not.toHaveBeenCalled()
  })

  it('does not ask when something else also needs review', async () => {
    const { run } = setup({ resolveAlias: async () => null, hasSimilarExpense: async () => true })
    const result = await run()
    expect(result.ask_category).toBeUndefined()
    expect(result.reasons).toEqual(['Posible duplicado'])
  })

  it('does nothing when switched off', async () => {
    const { run, confirm } = setup()
    await expect(run(false)).resolves.toMatchObject({ outcome: 'needs_review' })
    expect(confirm).not.toHaveBeenCalled()
  })
})
