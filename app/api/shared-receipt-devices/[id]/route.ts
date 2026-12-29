import { z } from 'zod'
import { NextResponse } from 'next/server'
import { createDeviceHandlers, createSupabaseShortcutDeviceStore } from '@/lib/shortcut-receipts/device-store'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

const noStoreHeaders = { 'Cache-Control': 'no-store', Pragma: 'no-cache' }

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    const { id } = await params
    const handlers = createDeviceHandlers(createSupabaseShortcutDeviceStore(createAdminClient()))
    const result = await handlers.revoke(user?.id ?? null, id)
    if (result.status === 204) {
      return new NextResponse(null, { status: 204, headers: result.headers })
    }
    return NextResponse.json(result.body, { status: result.status, headers: result.headers })
  } catch {
    return NextResponse.json({ error: 'device_revoke_failed' }, { status: 500, headers: noStoreHeaders })
  }
}

const DefaultAccountSchema = z.object({ default_account_id: z.uuid().nullable() }).strict()

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const reply = (status: number, body: unknown) => NextResponse.json(body, { status, headers: noStoreHeaders })
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return reply(401, { error: 'unauthorized' })
    const parsed = DefaultAccountSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return reply(400, { error: 'invalid_request' })
    const accountId = parsed.data.default_account_id
    if (accountId) {
      const { data: account, error } = await supabase
        .from('accounts')
        .select('id')
        .eq('id', accountId)
        .eq('user_id', user.id)
        .eq('archived', false)
        .neq('type', 'cash')
        .maybeSingle()
      if (error) throw error
      if (!account) return reply(400, { error: 'invalid_account' })
    }
    const { id } = await params
    const { data, error } = await createAdminClient()
      .from('device_access_tokens')
      .update({ default_account_id: accountId })
      .eq('id', id)
      .eq('user_id', user.id)
      .contains('scopes', ['receipt:write'])
      .is('revoked_at', null)
      .select('id')
      .maybeSingle()
    if (error) throw error
    return data ? reply(200, { default_account_id: accountId }) : reply(404, { error: 'not_found' })
  } catch {
    return reply(500, { error: 'device_update_failed' })
  }
}
