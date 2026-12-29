import { randomUUID } from 'node:crypto'
import { after, NextResponse } from 'next/server'
import { autoConfirmShortcutReceipt } from '@/lib/shared-receipts/auto-confirm-server'
import { preanalyzeReceivedReceipt } from '@/lib/shared-receipts/preanalyze'
import { createAdminClient } from '@/lib/supabase/admin'
import { createReceiptIngestHandler, type ReceiptUpload } from '@/lib/shortcut-receipts/ingest'
import { authorizeDeviceToken, type DeviceTokenRecord } from '@/lib/device-auth/device-token'
import { isShortcutReceiptsEnabled } from '@/lib/shortcut-receipts/feature'
import { parseShortcutReceiptRequest } from '@/lib/shortcut-receipts/request'
import { withShortcutReceiptMessage } from '@/lib/shortcut-receipts/response'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

const BUCKET = 'shared-receipts-private'
// Below maxDuration, so the Shortcut always gets an answer.
const SUMMARY_TIMEOUT_MS = 45_000
const noStoreHeaders = { 'Cache-Control': 'no-store', Pragma: 'no-cache' }

export async function POST(request: Request) {
  if (!isShortcutReceiptsEnabled(process.env.SHORTCUT_RECEIPTS_ENABLED)) {
    return NextResponse.json(withShortcutReceiptMessage({ error: 'not_found' }), { status: 404, headers: noStoreHeaders })
  }

  try {
    const admin = createAdminClient()
    let resolvedToken: DeviceTokenRecord | null = null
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
        resolvedToken = {
          id: data.id,
          userId: data.user_id,
          label: data.label,
          tokenHash: data.token_hash,
          tokenPrefix: data.token_prefix,
          scopes: data.scopes,
          revokedAt: data.revoked_at,
          expiresAt: data.expires_at,
        }
        return resolvedToken
      },
    )
    if (authorization.kind !== 'authorized' || !resolvedToken) {
      return NextResponse.json(withShortcutReceiptMessage({ error: 'unauthorized' }), { status: 401, headers: noStoreHeaders })
    }

    const { data: rateLimitAllowed, error: rateLimitError } = await admin.rpc(
      'consume_shared_receipt_rate_limit',
      { p_device_id: authorization.device.id, p_limit: 20, p_window_seconds: 600 },
    )
    if (rateLimitError) throw rateLimitError
    if (rateLimitAllowed !== true) {
      return NextResponse.json(
        withShortcutReceiptMessage({ error: 'rate_limited' }),
        { status: 429, headers: { ...noStoreHeaders, 'Retry-After': '600' } },
      )
    }

    const parsedRequest = await parseShortcutReceiptRequest(request)
    if (!parsedRequest.ok) {
      return NextResponse.json(
        withShortcutReceiptMessage({ error: parsedRequest.error }),
        { status: parsedRequest.status, headers: noStoreHeaders },
      )
    }

    const handler = createReceiptIngestHandler({
      findDeviceToken: async () => resolvedToken,
      async findDuplicate(userId, contentSha256) {
        const { data, error } = await admin
          .from('shared_receipts')
          .select('id,status')
          .eq('user_id', userId)
          .eq('content_sha256', contentSha256)
          .maybeSingle()
        if (error) throw error
        return data ? { id: data.id, status: data.status } : null
      },
      async upload(path, bytes, mimeType) {
        const { error } = await admin.storage.from(BUCKET).upload(path, bytes, {
          contentType: mimeType,
          upsert: false,
        })
        if (error) throw error
      },
      async remove(path) {
        const { error } = await admin.storage.from(BUCKET).remove([path])
        if (error) throw error
      },
      async insert(input) {
        const { data, error } = await admin
          .from('shared_receipts')
          .insert(input as never)
          .select('id')
          .single()
        if (error) throw error
        return { id: data.id, status: 'received' as const }
      },
      newId: randomUUID,
    })

    const result = await handler({
      authorization: request.headers.get('authorization'),
      file: parsedRequest.file as ReceiptUpload,
      sourceAppHint: parsedRequest.sourceAppHint,
    })
    const body = result.body as { receipt_id?: unknown }
    if (result.status === 201 && typeof body.receipt_id === 'string') {
      const receiptId = body.receipt_id
      const ownerId = authorization.device.userId
      const deviceId = authorization.device.id
      const analyze = async () => {
        try { await preanalyzeReceivedReceipt(ownerId, receiptId) }
        catch { /* Ingest remains durable; the inbox exposes preparation failures. */ }
      }
      // Only the caller that asks to see the outcome can create an expense.
      if (new URL(request.url).searchParams.get('respond') === 'summary') {
        const summary = analyze().then(() => autoConfirmShortcutReceipt(ownerId, deviceId, receiptId))
        after(async () => { await summary.catch(() => undefined) })
        let timer: ReturnType<typeof setTimeout> | undefined
        const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), SUMMARY_TIMEOUT_MS) })
        const outcome = await Promise.race([summary.catch(() => null), timeout])
        clearTimeout(timer)
        return NextResponse.json(
          {
            ...(result.body as object),
            ...(outcome ?? { message: 'Comprobante recibido. Revisá en Gota si quedó cargado.' }),
          },
          { status: result.status, headers: result.headers },
        )
      }
      after(analyze)
    }
    return NextResponse.json(result.body, {
      status: result.status,
      headers: result.headers,
    })
  } catch {
    return NextResponse.json(withShortcutReceiptMessage({ error: 'ingest_failed' }), { status: 500, headers: noStoreHeaders })
  }
}
