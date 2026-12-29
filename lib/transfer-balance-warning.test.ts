import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  findShortBalance,
  formatBalanceForWarning,
} from '@/lib/transfer-balance-warning'

const request = {
  accountId: 'bank',
  currency: 'ARS' as const,
  amount: 100000,
  date: '2020-01-01',
}
const answer = (saldo: number, ok = true) =>
  vi.fn().mockResolvedValue({
    ok,
    json: async () => ({ breakdown: [{ id: 'bank', saldo }] }),
  })

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('findShortBalance', () => {
  it('returns the balance only when it does not cover the amount', async () => {
    vi.stubGlobal('fetch', answer(80000))
    await expect(findShortBalance(request)).resolves.toBe(80000)
    vi.stubGlobal('fetch', answer(100000))
    await expect(findShortBalance(request)).resolves.toBeNull()
  })

  it('does not ask about a future date', async () => {
    const fetch = answer(0)
    vi.stubGlobal('fetch', fetch)
    await expect(
      findShortBalance({ ...request, date: '2999-01-01' })
    ).resolves.toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('never blocks on an unreadable balance', async () => {
    vi.stubGlobal('fetch', answer(0, false))
    await expect(findShortBalance(request)).resolves.toBeNull()
    vi.stubGlobal('fetch', answer(0))
    await expect(
      findShortBalance({ ...request, accountId: 'missing' })
    ).resolves.toBeNull()
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    await expect(findShortBalance(request)).resolves.toBeNull()
  })

  it('gives up after three seconds', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_, reject) =>
            init.signal!.addEventListener('abort', () => reject(new Error()))
          )
      )
    )
    const pending = findShortBalance(request)
    await vi.advanceTimersByTimeAsync(3000)
    await expect(pending).resolves.toBeNull()
  })
})

describe('formatBalanceForWarning', () => {
  it('writes balances the Argentine way, with their sign', () => {
    expect(formatBalanceForWarning(80000, 'ARS')).toBe('$80.000')
    expect(formatBalanceForWarning(79999.6, 'ARS')).toBe('$79.999,60')
    expect(formatBalanceForWarning(1264.02, 'USD')).toBe('US$1.264,02')
    expect(formatBalanceForWarning(-1500, 'ARS')).toBe('-$1.500')
    expect(formatBalanceForWarning(-0.001, 'ARS')).toBe('$0')
  })
})
