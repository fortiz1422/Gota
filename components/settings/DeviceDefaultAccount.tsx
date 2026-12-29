'use client'

import { useEffect, useState } from 'react'
import { SHARED_RECEIPT_ROUTES } from '@/lib/shared-receipts-ui'
import type { Account } from '@/types/database'

export function DeviceDefaultAccount({ deviceId, initialAccountId }: { deviceId: string; initialAccountId: string | null }) {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [accountId, setAccountId] = useState(initialAccountId ?? '')
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let active = true
    fetch('/api/accounts', { cache: 'no-store' })
      .then(async (response) => (response.ok ? (await response.json() as Account[]) : []))
      .then((list) => { if (active) setAccounts(list.filter((account) => account.type !== 'cash')) })
      .catch(() => undefined)
    return () => { active = false }
  }, [])

  const save = async (next: string) => {
    const previous = accountId
    setAccountId(next)
    setSaving(true)
    setFailed(false)
    try {
      const response = await fetch(SHARED_RECEIPT_ROUTES.device(deviceId), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ default_account_id: next || null }),
      })
      if (!response.ok) throw new Error()
    } catch {
      setAccountId(previous)
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }

  if (accounts.length === 0) return null

  return (
    <label className="w-full text-xs text-text-secondary">
      Cuenta por defecto para los comprobantes
      <select value={accountId} disabled={saving} onChange={(event) => void save(event.target.value)} className="mt-1 min-h-11 w-full rounded-input bg-bg-tertiary px-3 text-sm text-text-primary">
        <option value="">Ninguna</option>
        {accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
      </select>
      {failed ? <span role="alert" className="text-danger">No pudimos guardar la cuenta.</span> : null}
    </label>
  )
}
