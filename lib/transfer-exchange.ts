// Amounts of a transfer between pesos and dollars. The rate is always pesos per dollar.

export type TransferCurrency = 'ARS' | 'USD'
export type TransferField = 'amountFrom' | 'amountTo' | 'rate'

export interface TransferAmounts {
  /** Canonical decimal strings, as the inputs hold them. */
  amountFrom: string
  amountTo: string
  rate: string
  /** Which of rate or destination the person wrote last: the other follows it. */
  typed: 'rate' | 'amountTo' | null
  /** Exact rate of a saved transfer stored without one, until either is written. */
  impliedRate: number | null
}

/** Two decimals, or nothing when that does not leave a positive number. */
function twoDecimals(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return ''
  const fixed = value.toFixed(2)
  return Number(fixed) > 0 ? fixed : ''
}

function exactRate(
  amountFrom: string | number,
  amountTo: string | number,
  currencyFrom: TransferCurrency
): number | null {
  const from = Number(amountFrom)
  const to = Number(amountTo)
  if (!(from > 0 && to > 0)) return null
  return currencyFrom === 'ARS' ? from / to : to / from
}

export function transferDestination(
  amountFrom: string | number,
  rate: string | number,
  currencyFrom: TransferCurrency
): string {
  const amount = Number(amountFrom)
  const perDollar = Number(rate)
  if (!(amount > 0 && perDollar > 0)) return ''
  return twoDecimals(
    currencyFrom === 'ARS' ? amount / perDollar : amount * perDollar
  )
}

/** The rate a saved transfer between currencies implies when it has none stored. */
export function impliedTransferRate(transfer: {
  amount_from: number
  amount_to: number
  currency_from: TransferCurrency
  currency_to: TransferCurrency
  exchange_rate: number | null
}): number | null {
  if (transfer.currency_from === transfer.currency_to || transfer.exchange_rate)
    return null
  return exactRate(
    transfer.amount_from,
    transfer.amount_to,
    transfer.currency_from
  )
}

/** A stray letter, a thousands dot or a trailing zero does not change the number. */
const sameNumber = (before: string, after: string) =>
  before === after ||
  (before !== '' && after !== '' && Number(before) === Number(after))

/** One hand edit: the field as written, plus whatever follows from it. */
export function editTransferAmounts(
  current: TransferAmounts,
  field: TransferField,
  value: string,
  currencyFrom: TransferCurrency,
  currencyTo: TransferCurrency
): TransferAmounts {
  const next = { ...current, [field]: value }
  if (currencyFrom === currencyTo) {
    if (field === 'amountFrom') next.amountTo = value
    return next
  }
  if (sameNumber(current[field], value)) return next

  if (field === 'amountFrom') {
    if (current.typed === 'amountTo') {
      // A written destination stays exact; only the rate is calculated.
      next.rate = twoDecimals(
        exactRate(value, current.amountTo, currencyFrom) ?? 0
      )
    } else if (current.impliedRate) {
      // Calculate with the exact rate, show it rounded.
      next.amountTo = transferDestination(
        value,
        current.impliedRate,
        currencyFrom
      )
      if (next.amountTo) next.rate = twoDecimals(current.impliedRate)
    } else {
      next.amountTo = transferDestination(value, current.rate, currencyFrom)
    }
  } else if (field === 'rate') {
    // Erasing a rate that came from the destination keeps what was written.
    if (!value && current.typed === 'amountTo') return next
    next.typed = value ? 'rate' : null
    next.impliedRate = null
    if (Number(current.amountFrom) > 0)
      next.amountTo = transferDestination(
        current.amountFrom,
        value,
        currencyFrom
      )
  } else if (value) {
    next.typed = 'amountTo'
    next.impliedRate = null
    next.rate = twoDecimals(
      exactRate(current.amountFrom, value, currencyFrom) ?? 0
    )
  } else if (current.typed === 'amountTo') {
    // Erasing the written destination also erases the rate it gave.
    next.typed = null
    next.rate = ''
  }
  return next
}
