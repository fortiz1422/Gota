'use client'

import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowRight, Microphone } from '@phosphor-icons/react'
import { InlineError } from '@/components/ui/InlineError'
import { usePaidAICapability } from '@/hooks/usePaidAICapability'
import { useVoiceInput } from '@/hooks/useVoiceInput'
import { trackEvent } from '@/lib/product-analytics/client'
import { applyExpensePreset, type ExpensePreset } from '@/lib/expense-preset'
import type { Account, Card } from '@/types/database'
import type { ParsedExpensePreviewData } from './ParsePreview'
import { DeferredFormLoading } from '@/components/ui/DeferredFormLoading'

const ParsePreview = lazy(() => import('./ParsePreview').then((module) => ({ default: module.ParsePreview })))

type ParsedData = ParsedExpensePreviewData

interface SmartInputProps {
  cards: Card[]
  accounts: Account[]
  onAfterSave?: () => void
  onFocusChange?: (focused: boolean) => void
  variant?: 'default' | 'bottom-zone'
  focusSignal?: number
  previewMode?: 'modal' | 'embedded'
  expensePreset?: ExpensePreset | null
}

type InputMethod = 'text' | 'voice'

function inputLengthBucket(length: number): 'short' | 'medium' | 'long' {
  if (length <= 24) return 'short'
  if (length <= 80) return 'medium'
  return 'long'
}

export function SmartInput({
  cards,
  accounts,
  onAfterSave,
  onFocusChange,
  variant = 'default',
  focusSignal = 0,
  previewMode = 'modal',
  expensePreset = null,
}: SmartInputProps) {
  const router = useRouter()
  const { allowed: paidAIAllowed } = usePaidAICapability()
  const [input, setInput] = useState('')
  const [isParsing, setIsParsing] = useState(false)
  const [parseError, setParseError] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [parsed, setParsed] = useState<ParsedData | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const blurTimeoutRef = useRef<number | null>(null)
  const statusTimeoutRef = useRef<number | null>(null)
  const lastVoiceErrorRef = useRef<string | null>(null)

  const clearPendingBlur = () => {
    if (blurTimeoutRef.current !== null) {
      window.clearTimeout(blurTimeoutRef.current)
      blurTimeoutRef.current = null
    }
  }

  const handleParseResult = (data: ParsedData, inputMethod: InputMethod) => {
    trackEvent('smartinput_parse_succeeded', {
      currency: data.currency,
      has_card: Boolean(data.card_id),
      has_installments: Boolean(data.installments && data.installments > 1),
      input_method: inputMethod,
      payment_method: data.payment_method,
      variant,
    })
    setParsed(data)
  }

  const parseExpense = async ({
    inputMethod,
    textInput,
    voiceFile,
  }: {
    inputMethod: InputMethod
    textInput?: string
    voiceFile?: File
  }) => {
    const trimmed = textInput?.trim() ?? ''

    setIsParsing(true)
    setParseError(null)
    trackEvent('smartinput_parse_started', {
      input_length: trimmed ? inputLengthBucket(trimmed.length) : 'short',
      input_method: inputMethod,
      variant,
    })

    try {
      const requestInit: RequestInit =
        inputMethod === 'voice' && voiceFile
          ? (() => {
              const formData = new FormData()
              if (trimmed) formData.set('input', trimmed)
              formData.set('voice', voiceFile)
              return {
                method: 'POST',
                body: formData,
              }
            })()
          : {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ input: trimmed }),
            }

      const res = await fetch('/api/parse-expense', requestInit)
      const data = await res.json()

      if (data.is_valid) {
        if (inputMethod === 'voice') {
          trackEvent('smartinput_voice_succeeded', { variant })
        }
        handleParseResult(applyExpensePreset(data, expensePreset), inputMethod)
        return
      }

      trackEvent('smartinput_parse_failed', {
        failure_type: 'invalid_input',
        input_method: inputMethod,
        variant,
      })
      setParseError(data.reason ?? data.error ?? 'No pudimos entenderlo. Probá con algo como "café 2500".')
    } catch {
      trackEvent('smartinput_parse_failed', {
        failure_type: 'network_or_server',
        input_method: inputMethod,
        variant,
      })
      setParseError('No pudimos entenderlo. Probá con algo como "café 2500".')
    } finally {
      setIsParsing(false)
      setStatusMessage(null)
    }
  }

  const {
    clearError: clearVoiceError,
    error: voiceError,
    isListening,
    isProcessing: isVoiceProcessing,
    isSupported: isVoiceSupported,
    start: startVoiceInput,
    state: voiceState,
    stop: stopVoiceInput,
  } = useVoiceInput({
    onAudioCaptured: async (audioFile) => {
      trackEvent('smartinput_voice_record_succeeded', { variant })
      await parseExpense({
        inputMethod: 'voice',
        textInput: input,
        voiceFile: audioFile,
      })
    },
  })

  useEffect(() => {
    if (focusSignal <= 0) return
    clearPendingBlur()
    inputRef.current?.focus()
    onFocusChange?.(true)
  }, [focusSignal, onFocusChange])

  useEffect(() => {
    return () => {
      if (statusTimeoutRef.current !== null) {
        window.clearTimeout(statusTimeoutRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (!voiceError || lastVoiceErrorRef.current === voiceError) return
    lastVoiceErrorRef.current = voiceError
    trackEvent('smartinput_voice_failed', {
      failure_type: voiceState === 'unsupported' ? 'unsupported' : 'recording_error',
      variant,
    })
    trackEvent('smartinput_voice_record_failed', {
      failure_type: voiceState === 'unsupported' ? 'unsupported' : 'recording_error',
      variant,
    })
  }, [variant, voiceError, voiceState])

  const handleSubmit = async () => {
    const trimmed = input.trim()
    if (!trimmed || isParsing || isListening || isVoiceProcessing) return

    await parseExpense({
      inputMethod: 'text',
      textInput: trimmed,
    })
  }

  const handleSave = (outcome?: { aliasSaved: boolean | null }) => {
    setParsed(null)
    setInput('')
    setParseError(null)
    setStatusMessage(outcome?.aliasSaved === false
      ? 'Guardado. No pudimos recordar el comercio.'
      : 'Guardado')
    if (statusTimeoutRef.current !== null) {
      window.clearTimeout(statusTimeoutRef.current)
    }
    statusTimeoutRef.current = window.setTimeout(() => {
      setStatusMessage(null)
      statusTimeoutRef.current = null
    }, 1200)
    inputRef.current?.focus()
    if (onAfterSave) {
      onAfterSave()
    } else {
      router.refresh()
    }
  }

  const handleCancel = () => {
    setParsed(null)
    inputRef.current?.focus()
  }

  const handleVoiceToggle = async () => {
    clearPendingBlur()
    if (isListening) {
      await stopVoiceInput()
      return
    }

    clearVoiceError()
    const started = await startVoiceInput()
    if (started) {
      lastVoiceErrorRef.current = null
      trackEvent('smartinput_voice_started', { variant })
      trackEvent('smartinput_voice_record_started', { variant })
    }
  }

  const hasInput = Boolean(input.trim())
  const isBottomZone = variant === 'bottom-zone'
  const isBusy = isParsing || isVoiceProcessing
  const activeError = parseError ?? voiceError
  const helperMessage = isListening
    ? 'Grabando... toca de nuevo para cortar.'
    : isVoiceProcessing
      ? 'Procesando audio...'
      : statusMessage

  return (
    <>
      <div
        className={`surface-glass flex items-center gap-2.5 transition-colors duration-200 ${
          isBottomZone ? 'rounded-[14px] px-3 py-[9px]' : 'rounded-card px-4 py-3'
        } ${hasInput ? 'border-primary/35' : ''}`}
      >
        <input
          ref={inputRef}
          id="smart-input"
          name="movimiento"
          type="text"
          value={input}
          onChange={(e) => {
            setInput(e.target.value)
            setParseError(null)
            clearVoiceError()
            lastVoiceErrorRef.current = null
          }}
          onFocus={() => {
            clearPendingBlur()
            onFocusChange?.(true)
          }}
          onBlur={() => {
            clearPendingBlur()
            blurTimeoutRef.current = window.setTimeout(() => {
              onFocusChange?.(false)
              blurTimeoutRef.current = null
            }, 120)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void handleSubmit()
          }}
          placeholder="cafe 2500"
          disabled={isBusy}
          className={`type-body flex-1 border-none bg-transparent text-text-primary caret-primary outline-none placeholder:text-text-dim transition-opacity duration-200 ${
            isBusy ? 'opacity-50' : 'opacity-100'
          }`}
        />
        {paidAIAllowed && isVoiceSupported && (
          <button
            type="button"
            onPointerDown={clearPendingBlur}
            onClick={() => void handleVoiceToggle()}
            disabled={isBusy}
            aria-label={isListening ? 'Detener grabacion' : 'Grabar gasto'}
            className={`flex shrink-0 cursor-pointer items-center justify-center rounded-full border transition-all duration-200 ${
              isBottomZone ? 'h-8 w-8' : 'h-9 w-9'
            } ${
              isListening || isVoiceProcessing
                ? 'border-primary bg-primary/12 text-primary'
                : 'border-[color:var(--color-border-ocean)] bg-white/55 text-text-secondary'
            }`}
          >
            <Microphone size={15} weight={isListening ? 'fill' : 'bold'} />
          </button>
        )}
        <button
          type="button"
          onPointerDown={clearPendingBlur}
          onClick={() => void handleSubmit()}
          disabled={!hasInput || isBusy || isListening}
          aria-label="Agregar gasto"
          className={`flex shrink-0 cursor-pointer items-center justify-center rounded-full transition-all duration-200 ${
            isBottomZone ? 'h-8 w-8' : 'h-9 w-9'
          } ${hasInput ? 'bg-primary' : 'bg-[color:var(--color-border-subtle)]'}`}
        >
          {isBusy ? (
            <span className="spinner" style={{ width: 16, height: 16 }} />
          ) : (
            <ArrowRight
              size={15}
              weight="bold"
              className={`transition-colors duration-200 ${
                hasInput ? 'text-white' : 'text-text-label'
              }`}
            />
          )}
        </button>
      </div>
      {helperMessage && !activeError && (
        <div className="mt-2 rounded-card bg-primary/8 px-3 py-2 text-xs font-medium text-primary">
          {helperMessage}
        </div>
      )}
      <InlineError message={activeError} className={isBottomZone ? 'mt-2' : 'mt-3'} />

      {parsed && (
        <Suspense fallback={<DeferredFormLoading onCancel={handleCancel} embedded={previewMode === 'embedded'} />}>
          <ParsePreview
          data={parsed}
          cards={cards}
          accounts={accounts}
          onSave={handleSave}
          onCancel={handleCancel}
          embedded={previewMode === 'embedded'}
          />
        </Suspense>
      )}
    </>
  )
}

