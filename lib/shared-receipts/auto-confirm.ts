import type { CounterpartyAliasMatch } from '@/lib/counterparty-aliases/resolve'
import type { SharedReceiptSummary } from '@/lib/shared-receipts-ui'
import type { Account, Card } from '@/types/database'
import { bulkReviewBlockers, createBulkDraft } from './bulk-review'
import { ConfirmSharedPurchaseSchema, type ConfirmSharedPurchase } from './operations'
import { ReceiptProposalSchema, type ReceiptProposal } from './proposal'

/** Older receipts are probably a misread year or an old screenshot: review them. */
export const AUTO_CONFIRM_MAX_AGE_DAYS = 7

export type AutoConfirmOutcome = 'confirmed' | 'needs_review' | 'parse_failed'

export interface AutoConfirmResult {
  outcome: AutoConfirmOutcome
  reasons: string[]
  expense_id: string | null
  message: string
  /** Set only when the category is the one thing missing: the Shortcut asks it. */
  ask_category?: string
  categories?: string[]
}

const CATEGORY_REASONS = ['Revisá categoría', 'Elegí categoría de compra']

export interface AutoConfirmDeps {
  findReceipt: () => Promise<SharedReceiptSummary | null>
  resolveAlias: (merchant: string) => Promise<CounterpartyAliasMatch | null>
  listAccounts: () => Promise<Account[]>
  listCards: () => Promise<Card[]>
  defaultAccountId: () => Promise<string | null>
  hasSimilarExpense: (payload: ConfirmSharedPurchase) => Promise<boolean>
  /** Other receipts not dismissed, recently received, excluding this one. */
  listRecentProposals: () => Promise<unknown[]>
  /** `is_want` of the latest expense with one of these descriptions, or null. */
  lastIsWant: (descriptions: string[]) => Promise<boolean | null>
  confirm: (payload: ConfirmSharedPurchase) => Promise<{ expenseId: string }>
  today: () => string
}

function normalized(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

const compact = (value: string | null | undefined) => normalized(value).replace(/\bbanco\b|\s/g, '')

/** The one non-cash account named in the text, e.g. "Banco Nación • Cuenta 5964". */
function namedAccount(accounts: Account[], text: string | null) {
  const haystack = compact(text)
  const found = accounts.filter((account) => {
    const name = compact(account.name)
    return !account.archived && account.type !== 'cash' && !!name && haystack.includes(name)
  })
  return found.length === 1 ? found[0] : null
}

/**
 * What the receipt says wins: the source account it names, or an issuer that is an account
 * without a matching card (Mendel). The remembered account is only for receipts that name nothing.
 */
export function resolveSourceAccount(
  payload: ReturnType<typeof createBulkDraft>['payload'],
  evidence: ReceiptProposal,
  accounts: Account[],
  defaultAccountId: string | null
) {
  const rail = evidence.payment_rail
  if (payload.account_id || payload.card_id || rail === 'cash') return payload
  const usesCard = !!(evidence.card_brand || evidence.card_last_four || rail === 'card' || rail === 'credit_card')
  const source = evidence.account_hint ?? evidence.card_issuer
  let account = namedAccount(accounts, source)
  if (!account && !source && !usesCard)
    account = accounts.find(
      (item) => item.id === defaultAccountId && !item.archived && item.type !== 'cash'
    ) ?? null
  // A bank also issues credit cards: only a wallet-like account can absorb an unmatched card.
  if (!account || (usesCard && account.type !== 'digital' && rail !== 'debit_card')) return payload
  return {
    ...payload,
    account_id: account.id,
    payment_method: rail === 'bank_transfer' ? ('TRANSFER' as const) : ('DEBIT' as const),
  }
}

/** Same operation number, or same amount, currency, day and merchant. */
export function isSamePayment(evidence: ReceiptProposal, other: unknown): boolean {
  const parsed = ReceiptProposalSchema.safeParse(other)
  if (!parsed.success) return false
  const candidate = parsed.data
  if (
    evidence.reference &&
    !evidence.reference.includes('[REDACTED]') &&
    normalized(evidence.reference) === normalized(candidate.reference)
  )
    return true
  return (
    evidence.amount === candidate.amount &&
    evidence.currency === candidate.currency &&
    evidence.occurred_at?.slice(0, 10) === candidate.occurred_at?.slice(0, 10) &&
    normalized(evidence.merchant_or_counterparty) ===
      normalized(candidate.merchant_or_counterparty)
  )
}

function formatAmount(amount: number, currency: string | null): string {
  const value = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 }).format(amount)
  return currency === 'USD' ? `US$${value}` : `$${value}`
}

function describe(evidence: ReceiptProposal | null, name?: string): string {
  if (!evidence?.amount) return ''
  const merchant = name || evidence.merchant_or_counterparty
  return `${formatAmount(evidence.amount, evidence.currency)}${merchant ? ` en ${merchant}` : ''}`
}

/** Second line of the notification: where and when the expense landed. */
function details(
  expense: ConfirmSharedPurchase,
  accounts: Account[],
  cards: Card[],
  today: string
): string {
  const source = expense.card_id
    ? cards.find((card) => card.id === expense.card_id)?.name
    : accounts.find((account) => account.id === expense.account_id)?.name
  const [, month, day] = expense.date.split('-')
  const date = expense.date === today ? 'Hoy' : `${day}/${month}`
  return [expense.category, source, date].filter(Boolean).join(' · ')
}

function review(evidence: ReceiptProposal | null, reasons: string[]): AutoConfirmResult {
  const summary = describe(evidence)
  return {
    outcome: 'needs_review',
    reasons,
    expense_id: null,
    message: `Quedó para revisar${summary ? `: ${summary}` : ''}.${reasons[0] ? ` ${reasons[0]}.` : ''}`,
  }
}

function ageInDays(date: string, today: string): number {
  return Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${date}T12:00:00Z`)) / 86_400_000)
}

/** Creates the expense only when every check passes; any doubt or failure leaves it in the inbox. */
export async function autoConfirmReceipt(
  deps: AutoConfirmDeps,
  options: { enabled: boolean; category?: ConfirmSharedPurchase['category'] }
): Promise<AutoConfirmResult> {
  let evidence: ReceiptProposal | null = null
  try {
    const receipt = await deps.findReceipt()
    if (receipt?.status === 'parse_failed')
      return {
        outcome: 'parse_failed',
        reasons: ['No pudimos leer el comprobante'],
        expense_id: null,
        message: 'No pude leer el comprobante. Quedó en la bandeja de Gota.',
      }
    const parsed = ReceiptProposalSchema.safeParse(receipt?.parsed_payload)
    if (!receipt || receipt.status !== 'needs_review' || !parsed.success)
      return review(null, ['Todavía no se analizó'])
    evidence = parsed.data
    // MODO's success screen shows no date: the capture is taken right after paying.
    if (!evidence.occurred_at && evidence.operation_status === 'completed')
      evidence = { ...evidence, occurred_at: `${deps.today()}T12:00:00-03:00` }
    if (!options.enabled) return review(evidence, [])

    const match = evidence.merchant_or_counterparty
      ? await deps.resolveAlias(evidence.merchant_or_counterparty)
      : null
    const [accounts, cards, defaultAccountId] = await Promise.all([
      deps.listAccounts(),
      deps.listCards(),
      deps.defaultAccountId(),
    ])
    const draft = createBulkDraft(
      { ...receipt, parsed_payload: evidence, alias_match: match },
      accounts,
      cards
    )
    let payload = resolveSourceAccount(draft.payload, evidence, accounts, defaultAccountId)
    // A category picked by the person counts as reviewed.
    if (options.category) payload = { ...payload, category: options.category }
    const decisions = { ...draft.decisions, categoryReviewed: !!options.category }
    const reasons = bulkReviewBlockers(evidence, payload, decisions, match)
    const missingCategory = reasons.length === 1 && CATEGORY_REASONS.includes(reasons[0])
    if (reasons.length && !missingCategory) return review(evidence, reasons)
    // Keep checking with a placeholder: only ask when picking a category would be enough.
    if (missingCategory) payload = { ...payload, category: 'Otros' }

    const age = ageInDays(payload.date, deps.today())
    if (age < 0 || age > AUTO_CONFIRM_MAX_AGE_DAYS) return review(evidence, ['Revisá la fecha'])

    const ready = ConfirmSharedPurchaseSchema.safeParse(payload)
    if (!ready.success) return review(evidence, ['Faltan datos'])

    const others = await deps.listRecentProposals()
    if (
      others.some((other) => isSamePayment(evidence!, other)) ||
      (await deps.hasSimilarExpense(ready.data))
    )
      return review(evidence, ['Posible duplicado'])
    if (missingCategory)
      return {
        ...review(evidence, reasons),
        ask_category: `${describe(evidence)}. ¿Qué categoría?`,
      }

    const descriptions = [ready.data.description, match?.display_name].filter(
      (value): value is string => !!value
    )
    const isWant = (await deps.lastIsWant(descriptions)) ?? false
    const { expenseId } = await deps.confirm({ ...ready.data, is_want: isWant })
    return {
      outcome: 'confirmed',
      reasons: [],
      expense_id: expenseId,
      message: `Cargado: ${describe(evidence, match?.display_name)}\n${details(ready.data, accounts, cards, deps.today())}`,
    }
  } catch {
    return review(evidence, ['No pudimos completar la carga'])
  }
}
