'use client'

import { FittedAmountInput } from '@/components/ui/FittedAmountInput'

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useQueryClient } from '@tanstack/react-query'
import { Bank } from '@phosphor-icons/react'
import { TaskSurface } from '@/components/ui/TaskSurface'
import { InlineError } from '@/components/ui/InlineError'
import { todayAR } from '@/lib/format'
import {
  buildTransferPayload,
  formatMonetaryInput,
  normalizeMonetaryInput,
} from '@/lib/mobile-income-transfer-surfaces'
import {
  findShortBalance,
  formatBalanceForWarning,
} from '@/lib/transfer-balance-warning'
import {
  editTransferAmounts,
  transferDestination,
  type TransferAmounts,
  type TransferField,
} from '@/lib/transfer-exchange'
import type { Account } from '@/types/database'

interface Props {
  accounts: Account[]
  onClose: () => void
  onSaved?: () => void
}
const labelClass = 'mb-2 block type-meta font-semibold text-text-secondary'
const fieldClass =
  'w-full border-0 border-b border-border-strong bg-transparent px-0 py-3 type-body text-text-primary outline-none focus:border-primary focus:ring-0 focus-visible:!outline-none focus-visible:ring-0'

type Currency = 'ARS' | 'USD'

export function TransferForm({ accounts, onClose, onSaved }: Props) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const amountFromRef = useRef<HTMLInputElement>(null)
  const activeAccounts = accounts.filter((a) => !a.archived)
  const [fromAccountId, setFromAccountId] = useState(
    activeAccounts[0]?.id ?? ''
  )
  const [toAccountId, setToAccountId] = useState(
    activeAccounts[1]?.id ?? activeAccounts[0]?.id ?? ''
  )
  const [currencyFrom, setCurrencyFrom] = useState<Currency>('ARS')
  const [currencyTo, setCurrencyTo] = useState<Currency>('ARS')
  const [amountFrom, setAmountFrom] = useState('')
  const [amountTo, setAmountTo] = useState('')
  const [exchangeRate, setExchangeRate] = useState('')
  const [date, setDate] = useState(todayAR)
  const [note, setNote] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isChecking, setIsChecking] = useState(false)
  const [shortBalance, setShortBalance] = useState<number | null>(null)
  const checkRef = useRef<object | null>(null)
  const savingRef = useRef(false)
  const warnedAtRef = useRef(0)
  const actionRef = useRef<HTMLButtonElement>(null)
  const anchorRef = useRef<number | null>(null)
  const latestAmountRef = useRef('')
  const typedRef = useRef<TransferAmounts['typed']>(null)
  const warningRef = useRef(false)
  const warningId = useId()
  const sameCurrency = currencyFrom === currencyTo

  useEffect(() => {
    if (sameCurrency) return
    let cancelled = false
    fetch('/api/cotizaciones')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data?.venta) return
        // A late quote never goes over a hand-typed rate or destination, nor changes
        // a transfer being checked, warned about or saved: what is seen is what saves.
        if (
          typedRef.current ||
          warningRef.current ||
          checkRef.current ||
          savingRef.current
        )
          return
        const rate = data.venta
        // The amount on screen now, not the one there when the quote was requested.
        const amount = Number(latestAmountRef.current)
        setExchangeRate(String(rate))
        if (amount > 0)
          setAmountTo(transferDestination(amount, rate, currencyFrom))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [sameCurrency, currencyFrom, currencyTo])

  /** A pending check answers for what was on screen at the tap: any edit or close voids it. */
  const cancelCheck = () => {
    checkRef.current = null
    setIsChecking(false)
  }
  /** Amount, origin, currency or date changed: the warning no longer describes this transfer. */
  const discardWarning = () => {
    cancelCheck()
    warningRef.current = false
    setShortBalance(null)
  }
  const close = () => {
    cancelCheck()
    onClose()
  }
  useEffect(
    () => () => {
      checkRef.current = null
    },
    []
  )

  // Keeps the distance to the bottom: on screens that scroll, «Corregir» lands where the save
  // button was. On taller ones the message does. Either way a second tap does not confirm.
  useLayoutEffect(() => {
    if (shortBalance === null) return
    const button = actionRef.current
    const scroller = button?.closest('[data-task-scroll]')
    if (scroller && anchorRef.current !== null)
      scroller.scrollTop = scroller.scrollHeight - anchorRef.current
    button?.focus()
  }, [shortBalance])

  const editAmounts = (field: TransferField, value: string) => {
    const next = editTransferAmounts(
      {
        amountFrom,
        amountTo,
        rate: exchangeRate,
        typed: typedRef.current,
        impliedRate: null,
      },
      field,
      value,
      currencyFrom,
      currencyTo
    )
    typedRef.current = next.typed
    setAmountFrom(next.amountFrom)
    setAmountTo(next.amountTo)
    setExchangeRate(next.rate)
  }
  const updateAmountFrom = (display: string) => {
    const raw = normalizeMonetaryInput(display, amountFrom)
    discardWarning()
    latestAmountRef.current = raw
    editAmounts('amountFrom', raw)
  }
  const updateAmountTo = (display: string) => {
    const raw = normalizeMonetaryInput(display, amountTo)
    cancelCheck()
    editAmounts('amountTo', raw)
  }
  const updateRate = (display: string) => {
    const raw = normalizeMonetaryInput(display, exchangeRate)
    cancelCheck()
    editAmounts('rate', raw)
  }
  const changeCurrency = (side: 'from' | 'to', value: Currency) => {
    discardWarning()
    if (side === 'from') setCurrencyFrom(value)
    else setCurrencyTo(value)
    const other = side === 'from' ? currencyTo : currencyFrom
    setAmountTo(value === other ? amountFrom : '')
    setExchangeRate('')
    typedRef.current = null
  }

  async function handleSave(confirmed = false) {
    if (checkRef.current || savingRef.current) return
    if (!fromAccountId || !toAccountId)
      return setError('Seleccioná las cuentas')
    if (fromAccountId === toAccountId && sameCurrency)
      return setError('Origen y destino no pueden ser la misma cuenta')
    if (!amountFrom || Number(amountFrom) <= 0)
      return setError('Ingresá el monto')
    if (!amountTo || Number(amountTo) <= 0)
      return setError('Ingresá el monto de destino')
    if (!date) return setError('Ingresá la fecha')
    setError(null)
    if (!confirmed) {
      const check = {}
      checkRef.current = check
      setIsChecking(true)
      const balance = await findShortBalance({
        accountId: fromAccountId,
        currency: currencyFrom,
        amount: Number(amountFrom),
        date,
      })
      if (checkRef.current !== check) return
      cancelCheck()
      if (balance !== null) {
        const scroller = actionRef.current?.closest('[data-task-scroll]')
        anchorRef.current = scroller
          ? scroller.scrollHeight - scroller.scrollTop
          : null
        warnedAtRef.current = Date.now()
        warningRef.current = true
        setShortBalance(balance)
        return
      }
    }
    savingRef.current = true
    setIsSaving(true)
    try {
      const res = await fetch('/api/transfers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          buildTransferPayload({
            fromAccountId,
            toAccountId,
            amountFrom,
            amountTo,
            currencyFrom,
            currencyTo,
            exchangeRate,
            date,
            note,
          })
        ),
      })
      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error ?? 'Error al guardar')
      }
      queryClient.invalidateQueries({ queryKey: ['dashboard'] })
      queryClient.invalidateQueries({ queryKey: ['account-breakdown'] })
      router.refresh()
      onSaved?.()
      onClose()
    } catch (err) {
      savingRef.current = false
      setError(err instanceof Error ? err.message : 'Error al guardar')
    } finally {
      setIsSaving(false)
    }
  }

  // The second tap of a double tap never confirms, wherever the layout leaves it.
  const confirmShortTransfer = () => {
    if (Date.now() - warnedAtRef.current < 500) return
    void handleSave(true)
  }
  const correctAmount = () => {
    warningRef.current = false
    setShortBalance(null)
    amountFromRef.current?.focus()
  }

  const currencyToggle = (
    value: Currency,
    onChange: (value: Currency) => void
  ) => (
    <fieldset className="flex rounded-input bg-bg-tertiary p-1">
      <legend className="sr-only">Moneda</legend>
      {(['ARS', 'USD'] as const).map((currency) => (
        <button
          key={currency}
          type="button"
          aria-pressed={value === currency}
          onClick={() => onChange(currency)}
          className={`rounded-button px-3 py-1.5 text-sm font-medium transition-colors ${value === currency ? 'bg-primary text-bg-primary' : 'text-text-secondary'}`}
        >
          {currency}
        </button>
      ))}
    </fieldset>
  )

  return (
    <TaskSurface footerPlacement="after-content" busy={isSaving} variant="blue-hero" hero={(<section><div className="form-amount-line"><span className="type-amount">{currencyFrom === 'ARS' ? '$' : 'US$'}</span><FittedAmountInput
            ref={amountFromRef}
            id="transfer-from-amount"
            type="text"
            inputMode="decimal"
            placeholder="0"
            value={formatMonetaryInput(amountFrom)}
            onChange={(e) => updateAmountFrom(e.target.value)}
            aria-label="Monto de origen"
              size={Math.min(12, Math.max(1, formatMonetaryInput(amountFrom).length))}
              style={{ width: `${Math.max(1, formatMonetaryInput(amountFrom).length)}ch` }}
            className={`${fieldClass} mt-2`}
          /></div>{currencyToggle(currencyFrom, (value) => changeCurrency('from', value))}</section>)}
      open
      onClose={close}
      appearance="compact"
      footerSafeArea="exact"
      viewportHeight="large"
      eyebrow="TRANSFERENCIAS"
      title="Transferencia"
      description="Movimiento entre tus cuentas"
      initialFocusRef={amountFromRef}
      footer={
        <>
          <InlineError message={error} className="mb-3" />
          {shortBalance === null ? (
            <button
              ref={actionRef}
              type="button"
              data-primary-action
              onClick={() => {
                void handleSave()
              }}
              disabled={isSaving || isChecking}
              className="rounded-button bg-primary type-body-lg min-h-12 w-full px-4 text-white disabled:opacity-45"
            >
              {isSaving
                ? 'Guardando…'
                : isChecking
                  ? 'Revisando saldo…'
                  : 'Registrar transferencia'}
            </button>
          ) : (
            <div
              role="alertdialog"
              aria-label="Aviso de saldo"
              aria-describedby={warningId}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return
                e.stopPropagation()
                if (!isSaving) correctAmount()
              }}
            >
              <p
                id={warningId}
                className="rounded-card border-warning/30 bg-warning/10 type-body text-text-primary mb-3 border p-3"
              >
                Según Gota, en{' '}
                {activeAccounts.find((a) => a.id === fromAccountId)?.name} hay{' '}
                {formatBalanceForWarning(shortBalance, currencyFrom)}.
                ¿Registrar igual?
              </p>
              <button
                type="button"
                onClick={confirmShortTransfer}
                disabled={isSaving}
                className="rounded-button bg-primary type-body-lg min-h-12 w-full px-4 text-white disabled:opacity-45"
              >
                {isSaving ? 'Guardando…' : 'Registrar igual'}
              </button>
              <button
                ref={actionRef}
                type="button"
                onClick={correctAmount}
                disabled={isSaving}
                className="rounded-button bg-primary-soft type-body-lg text-primary mt-3 min-h-12 w-full px-4 disabled:opacity-45"
              >
                Corregir
              </button>
            </div>
          )}
        </>
      }
    >
      <div className="form-fields space-y-4 pb-2">
        <section>
          <label htmlFor="transfer-from-account" className={labelClass}>
            Desde
          </label>
          <div className="form-account-row flex items-center gap-3">
            <span aria-hidden="true" className="form-account-avatar"><Bank size={18} weight="duotone" /></span>
            <select
              id="transfer-from-account"
              value={fromAccountId}
              onChange={(e) => {
                discardWarning()
                setFromAccountId(e.target.value)
              }}
              className="type-body text-text-primary min-w-0 flex-1 border-0 bg-transparent py-3 outline-none focus:ring-0 focus-visible:!outline-none focus-visible:ring-0"
            >
              {activeAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>

          </div>

        </section>
        <section>
          <label htmlFor="transfer-to-account" className={labelClass}>
            Hasta
          </label>
          <div className="form-account-row flex items-center gap-3">
            <span aria-hidden="true" className="form-account-avatar"><Bank size={18} weight="duotone" /></span>
            <select
              id="transfer-to-account"
              value={toAccountId}
              onChange={(e) => {
                cancelCheck()
                setToAccountId(e.target.value)
              }}
              className="type-body text-text-primary min-w-0 flex-1 border-0 bg-transparent py-3 outline-none focus:ring-0 focus-visible:!outline-none focus-visible:ring-0"
            >
              {activeAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            {currencyToggle(currencyTo, (value) => changeCurrency('to', value))}
          </div>
          <input
            id="transfer-to-amount"
            type="text"
            inputMode="decimal"
            placeholder={currencyTo === 'ARS' ? '$ 0' : 'USD 0'}
            value={formatMonetaryInput(amountTo)}
            onChange={(e) => updateAmountTo(e.target.value)}
            disabled={sameCurrency}
            aria-label="Monto de destino"
            className={`${fieldClass} mt-2 ${sameCurrency ? 'cursor-not-allowed opacity-50' : ''}`}
          />
        </section>
        {!sameCurrency && (
          <section>
            <label htmlFor="transfer-rate" className={labelClass}>
              Tipo de cambio · 1 USD = $ ____
            </label>
            <input
              id="transfer-rate"
              type="text"
              inputMode="decimal"
              placeholder="Ej: 1.050"
              value={formatMonetaryInput(exchangeRate)}
              onChange={(e) => updateRate(e.target.value)}
              className={fieldClass}
            />
            <p className="type-meta text-text-tertiary mt-2">
              TC oficial BNA · podés modificarlo
            </p>
          </section>
        )}
        <div>
          <label htmlFor="transfer-date" className={labelClass}>
            Fecha
          </label>
          <input
            id="transfer-date"
            type="date"
            value={date}
            onChange={(e) => {
              discardWarning()
              setDate(e.target.value)
            }}
            className={fieldClass}
          />
        </div>
        <div>
          <label htmlFor="transfer-note" className={labelClass}>
            Nota{' '}
            <span className="text-text-muted font-normal normal-case">
              (opcional)
            </span>
          </label>
          <input
            id="transfer-note"
            type="text"
            value={note}
            onChange={(e) => {
              cancelCheck()
              setNote(e.target.value)
            }}
            maxLength={100}
            placeholder="Para qué fue…"
            className={fieldClass}
          />
        </div>
      </div>
    </TaskSurface>
  )
}
