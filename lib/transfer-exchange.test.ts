import { describe, expect, it } from 'vitest'
import { normalizeMonetaryInput } from '@/lib/mobile-income-transfer-surfaces'
import {
  editTransferAmounts,
  impliedTransferRate,
  transferDestination,
  type TransferAmounts,
  type TransferCurrency,
  type TransferField,
} from '@/lib/transfer-exchange'

const empty: TransferAmounts = {
  amountFrom: '',
  amountTo: '',
  rate: '',
  typed: null,
  impliedRate: null,
}

const directions: [string, TransferCurrency, TransferCurrency][] = [
  ['dólares a pesos', 'USD', 'ARS'],
  ['pesos a dólares', 'ARS', 'USD'],
]

/** Applies hand edits in order, as the forms do. */
function edit(
  from: TransferCurrency,
  to: TransferCurrency,
  edits: [TransferField, string][],
  start: TransferAmounts = empty
) {
  return edits.reduce(
    (state, [field, value]) =>
      editTransferAmounts(state, field, value, from, to),
    start
  )
}

for (const [name, from, to] of directions) {
  // US$100 and $130.000 at 1.300, whichever side each one is on.
  const [origin, destination] =
    from === 'USD' ? ['100', '130000'] : ['130000', '100']
  const run = (edits: [TransferField, string][], start?: TransferAmounts) =>
    edit(from, to, edits, start)

  describe(`transfer amounts, ${name}`, () => {
    it('1. a new rate recalculates the destination', () => {
      expect(
        run([
          ['amountFrom', origin],
          ['rate', '1300'],
        ]).amountTo
      ).toBe(`${destination}.00`)
    })

    it('2. a new destination recalculates the rate', () => {
      const state = run([
        ['amountFrom', origin],
        ['amountTo', destination],
      ])
      expect(state.rate).toBe('1300.00')
      expect(state.amountTo).toBe(destination)
    })

    it('3. a new origin follows the rate, or keeps a written destination', () => {
      const byRate = run([
        ['amountTo', destination],
        ['rate', '1300'],
        ['amountFrom', origin],
      ])
      expect(byRate.amountTo).toBe(`${destination}.00`)

      // Destination first, then the origin key by key.
      let state = run([
        ['rate', '1000'],
        ['amountTo', destination],
      ])
      for (let keys = 1; keys <= origin.length; keys++) {
        state = run([['amountFrom', origin.slice(0, keys)]], state)
        expect(state.amountTo).toBe(destination)
      }
      expect(state.rate).toBe('1300.00')
    })

    it('4. an empty or zero field leaves no rate 0,00, infinity or old result', () => {
      const full = run([
        ['amountFrom', origin],
        ['rate', '1300'],
      ])
      for (const nothing of ['', '0']) {
        expect(run([['rate', nothing]], full).amountTo).toBe('')
        expect(run([['amountFrom', nothing]], full).amountTo).toBe('')

        const written = run([['amountTo', '95']], full)
        expect(run([['amountTo', nothing]], written).rate).toBe('')
        const noOrigin = run([['amountFrom', nothing]], written)
        expect(noOrigin.rate).toBe('')
        expect(noOrigin.amountTo).toBe('95')
      }
      // A rate that would round to zero is left empty.
      const [big, small] = from === 'USD' ? ['5000', '7'] : ['1', '5000']
      expect(
        run([
          ['amountFrom', big],
          ['amountTo', small],
        ]).rate
      ).toBe('')
    })

    it('5. erasing what was written frees the field for the quote', () => {
      const start: [TransferField, string][] = [['amountFrom', origin]]
      expect(run([...start, ['rate', '1000'], ['rate', '']]).typed).toBeNull()
      expect(
        run([...start, ['amountTo', '90'], ['amountTo', '']]).typed
      ).toBeNull()
      // Erasing a calculated field keeps the written one.
      const rateKept = run([...start, ['rate', '1000'], ['amountTo', '']])
      expect(rateKept).toMatchObject({ rate: '1000', typed: 'rate' })
      const destinationKept = run([
        ...start,
        ['amountTo', destination],
        ['rate', ''],
      ])
      expect(destinationKept).toMatchObject({
        amountTo: destination,
        typed: 'amountTo',
      })
    })

    it('6. a saved transfer without rate uses the one its amounts imply', () => {
      const saved = {
        amount_from: from === 'USD' ? 3 : 4000,
        amount_to: from === 'USD' ? 4000 : 3,
        currency_from: from,
        currency_to: to,
        exchange_rate: null,
      }
      const impliedRate = impliedTransferRate(saved)
      expect(impliedRate).toBeCloseTo(1333.3333, 3)
      expect(impliedTransferRate({ ...saved, exchange_rate: 1400 })).toBeNull()
      const loaded: TransferAmounts = {
        ...empty,
        amountFrom: String(saved.amount_from),
        amountTo: String(saved.amount_to),
        impliedRate,
      }
      // Twenty times the saved amounts, exactly, although the rate is shown rounded.
      const state = run(
        [['amountFrom', String(saved.amount_from * 20)]],
        loaded
      )
      expect(state.amountTo).toBe(`${saved.amount_to * 20}.00`)
      expect(state.rate).toBe('1333.33')
      // A rate written by hand replaces the implied one.
      const own = run(
        [
          ['rate', '1000'],
          ['amountFrom', '10'],
        ],
        loaded
      )
      expect(own.amountTo).toBe(transferDestination('10', '1000', from))
    })

    it('8. a written destination stays exact; only the rate is rounded', () => {
      const [odd, exact] = from === 'USD' ? ['97', '130000'] : ['130000', '97']
      const state = run([
        ['amountTo', exact],
        ['amountFrom', odd],
      ])
      expect(state.amountTo).toBe(exact)
      expect(state.rate).toBe('1340.21')
    })

    it('touching a field without changing its number recalculates nothing', () => {
      // A saved rate that does not match its amounts.
      const saved: TransferAmounts = {
        ...empty,
        amountFrom: origin,
        amountTo: destination,
        rate: '1400',
        impliedRate: null,
      }
      for (const field of ['amountFrom', 'amountTo', 'rate'] as const) {
        const touched = run(
          [
            [field, `${saved[field]}.`],
            [field, `${saved[field]}.0`],
            [field, saved[field]],
          ],
          saved
        )
        expect(touched).toEqual(saved)
      }
      // The same through the real input parser: a stray letter.
      expect(normalizeMonetaryInput('1.400a', '1400')).toBe('1400')
    })
  })
}

it('7. same currency: the destination copies the origin and nothing else moves', () => {
  for (const currency of ['ARS', 'USD'] as const) {
    const state = edit(currency, currency, [['amountFrom', '1500']])
    expect(state).toEqual({ ...empty, amountFrom: '1500', amountTo: '1500' })
  }
})

it('the automatic quote uses the same calculation in both directions', () => {
  expect(transferDestination(100, 1300, 'USD')).toBe('130000.00')
  expect(transferDestination(130000, 1300, 'ARS')).toBe('100.00')
  expect(transferDestination('', 1300, 'ARS')).toBe('')
  expect(transferDestination(1, 1300, 'ARS')).toBe('')
})
