import { NextResponse } from 'next/server'
import { z } from 'zod'
import { authorizeDeviceToken } from '@/lib/device-auth/device-token'
import { autoConfirmShortcutReceipt } from '@/lib/shared-receipts/auto-confirm-server'
import { rememberMerchant } from '@/lib/shared-receipts/remember-merchant'
import { isShortcutReceiptsEnabled } from '@/lib/shortcut-receipts/feature'
import { withShortcutReceiptMessage } from '@/lib/shortcut-receipts/response'
import { createAdminClient } from '@/lib/supabase/admin'
import { CATEGORIES } from '@/lib/validation/schemas'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** The answer to the Shortcut's question is only accepted right after the upload. */
const ANSWER_WINDOW_MS = 60 * 60 * 1000
const headers = { 'Cache-Control': 'no-store', Pragma: 'no-cache' }

const BodySchema = z.object({
  receipt_id: z.uuid(),
  category: z.enum(CATEGORIES).exclude(['Pago de Tarjetas']),
})

function reply(status: number, body: object) {
  return NextResponse.json(withShortcutReceiptMessage(body), { status, headers })
}

/** Says what arrived, so a wrong variable in the Shortcut can be spotted on the phone. */
function received(input: unknown): string {
  if (!input || typeof input !== 'object') return 'No llegaron campos. Revisá que el cuerpo sea JSON.'
  const fields = Object.entries(input).map(([key, value]) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    // A token picked by mistake must never show up in a notification.
    const shown = text.includes('gota_') ? '(el token)' : text.slice(0, 40)
    return `${key.slice(0, 20)}=«${shown}»`
  })
  return `Llegó: ${fields.slice(0, 4).join(', ') || 'nada'}`
}

export async function POST(request: Request) {
  if (!isShortcutReceiptsEnabled(process.env.SHORTCUT_RECEIPTS_ENABLED))
    return reply(404, { error: 'not_found' })

  try {
    const admin = createAdminClient()
    const authorization = await authorizeDeviceToken(
      request.headers.get('authorization'),
      'receipt:write',
      async (prefix, hash) => {
        const { data, error } = await admin
          .from('device_access_tokens')
          .select('id, user_id, label, token_hash, token_prefix, scopes, revoked_at, expires_at')
          .eq('token_prefix', prefix)
          .eq('token_hash', hash)
          .is('revoked_at', null)
          .maybeSingle()
        if (error) throw error
        if (!data) return null
        return {
          id: data.id,
          userId: data.user_id,
          label: data.label,
          tokenHash: data.token_hash,
          tokenPrefix: data.token_prefix,
          scopes: data.scopes,
          revokedAt: data.revoked_at,
          expiresAt: data.expires_at,
        }
      }
    )
    if (authorization.kind !== 'authorized') return reply(401, { error: 'unauthorized' })
    const { id: deviceId, userId } = authorization.device

    const input: unknown = await request.json().catch(() => null)
    const body = BodySchema.safeParse(input)
    if (!body.success)
      return reply(400, { message: `No entendí la categoría. ${received(input)}` })
    const { receipt_id: receiptId, category } = body.data

    // Only the device that sent the receipt, and only while it is fresh.
    const { data: receipt, error } = await admin
      .from('shared_receipts')
      .select('status')
      .eq('id', receiptId)
      .eq('user_id', userId)
      .eq('ingest_device_id', deviceId)
      .gte('created_at', new Date(Date.now() - ANSWER_WINDOW_MS).toISOString())
      .maybeSingle()
    if (error) throw error
    if (receipt?.status !== 'needs_review')
      return reply(409, { message: 'Este comprobante ya no está pendiente. Revisá en Gota.' })

    const result = await autoConfirmShortcutReceipt(userId, deviceId, receiptId, category)
    if (result.outcome === 'confirmed') {
      try {
        await rememberMerchant(userId, receiptId, category)
      } catch {
        // The expense is already loaded; remembering the merchant is extra.
      }
    }
    return reply(200, result)
  } catch {
    return reply(500, { error: 'ingest_failed' })
  }
}
