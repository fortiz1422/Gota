import { describe, expect, it } from 'vitest'
import { matchExpenseHistory } from './history-match'

const expense = (description: string, category = 'Kiosco y Varios') => ({ description, category })

describe('matchExpenseHistory', () => {
  it('takes the category a merchant always had', () => {
    const history = [expense('Miguel Cantonio Orlando'), expense('Tabaco · Miguel Cantonio Orlando')]
    expect(matchExpenseHistory('MIGUEL CANTONIO ORLANDO', history)).toMatchObject({
      default_category: 'Kiosco y Varios',
      match_type: 'exact',
    })
  })

  it.each<[string, ReturnType<typeof expense>[]]>([
    ['only one expense', [expense('Kiosco Sol')]],
    ['mixed categories', [expense('Kiosco Sol'), expense('Kiosco Sol', 'Alimentos')]],
    ['another merchant', [expense('Kiosco Sol 2'), expense('Gran Kiosco Sol')]],
  ])('does not guess with %s', (_name, history) => {
    expect(matchExpenseHistory('Kiosco Sol', history)).toBeNull()
  })
})
