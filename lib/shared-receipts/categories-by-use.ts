import { CATEGORIES, type Category } from '@/lib/validation/schemas'

/** Purchase categories, the most used first. */
export function categoriesByUse(expenses: Array<{ category: string }>): Category[] {
  const uses = new Map<string, number>()
  for (const { category } of expenses) uses.set(category, (uses.get(category) ?? 0) + 1)
  return CATEGORIES.filter((category) => category !== 'Pago de Tarjetas').sort(
    (a, b) => (uses.get(b) ?? 0) - (uses.get(a) ?? 0)
  )
}
