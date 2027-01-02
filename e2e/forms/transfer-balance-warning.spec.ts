import { expect, test, type Page } from '@playwright/test'
import { mockAPI } from './api-fixture'

type Fixture = {
  saldo?: number
  saldos?: Record<string, number>
  missing?: boolean
  status?: number
  offline?: boolean
  delayMs?: number
  postDelayMs?: number
  postStatus?: number
  balanceHeld?: Promise<void>
  quoteHeld?: Promise<void>
  postHeld?: Promise<void>
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A response the test keeps back until it decides the moment it arrives. */
function gate() {
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  return { held, release }
}

async function open(page: Page, fixture: Fixture = {}, amount = '120.000') {
  await mockAPI(page)
  const reads: string[] = []
  const writes: Record<string, unknown>[] = []
  await page.route('**/api/dashboard/account-breakdown**', async (route) => {
    reads.push(
      new URL(route.request().url()).searchParams.get('currency') ?? ''
    )
    if (fixture.delayMs) await wait(fixture.delayMs)
    await fixture.balanceHeld
    if (fixture.offline) return route.abort()
    const ids = ['fixture-bank', 'fixture-wallet']
    const breakdown = (fixture.missing ? ids.slice(1) : ids).map((id) => ({
      id,
      saldo: fixture.saldos?.[id] ?? fixture.saldo ?? 80000,
    }))
    // A request the form already gave up on can no longer be answered.
    await route
      .fulfill({ status: fixture.status ?? 200, json: { breakdown } })
      .catch(() => {})
  })
  await page.route('**/api/transfers', async (route) => {
    writes.push(route.request().postDataJSON())
    if (fixture.postDelayMs) await wait(fixture.postDelayMs)
    await fixture.postHeld
    const status = fixture.postStatus ?? 200
    await route.fulfill({
      status,
      json:
        status < 400 ? { id: 'fixture-saved' } : { error: 'Error de prueba' },
    })
  })
  if (fixture.quoteHeld)
    await page.route('**/api/cotizaciones', async (route) => {
      await fixture.quoteHeld
      await route.fulfill({ json: { venta: 1200 } }).catch(() => {})
    })
  await page.goto('/ui-exploration/forms-baseline/transfer')
  await amountInput(page).fill(amount)
  return { reads, writes }
}

const amountInput = (page: Page) =>
  page.getByRole('textbox', { name: 'Monto de origen', exact: true })
const register = (page: Page) =>
  page.getByRole('button', { name: 'Registrar transferencia', exact: true })
const warning = (page: Page) =>
  page.getByRole('alertdialog', { name: 'Aviso de saldo' })
const anyway = (page: Page) =>
  warning(page).getByRole('button', { name: 'Registrar igual', exact: true })
const correct = (page: Page) =>
  warning(page).getByRole('button', { name: 'Corregir', exact: true })
const originUSD = (page: Page) =>
  page.locator('[data-form-hero]').getByRole('button', { name: 'USD' })
const targetUSD = (page: Page) =>
  page.locator('[data-task-scroll]').getByRole('button', { name: 'USD' })
const targetARS = (page: Page) =>
  page.locator('[data-task-scroll]').getByRole('button', { name: 'ARS' })
const rate = (page: Page) => page.locator('#transfer-rate')
const amountTo = (page: Page) => page.locator('#transfer-to-amount')
const checking = (page: Page) =>
  page.getByRole('button', { name: 'Revisando saldo…' })
const closes = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __fixtureCloses?: number }).__fixtureCloses
  )

/** Lets the held quote answer and gives the form the chance to react to it. */
async function deliver(page: Page, quote: ReturnType<typeof gate>) {
  const response = page.waitForResponse('**/api/cotizaciones')
  quote.release()
  await (await response).finished()
  await page.waitForTimeout(200)
}

test('1. alcanza: guarda como hoy, sin aviso', async ({ page }) => {
  const { reads, writes } = await open(page, {}, '80.000')
  await register(page).click()
  await expect.poll(() => writes.length).toBe(1)
  await expect(warning(page)).toHaveCount(0)
  expect(reads).toEqual(['ARS'])
  expect(writes[0]).toMatchObject({
    from_account_id: 'fixture-bank',
    amount_from: 80000,
    currency_from: 'ARS',
  })
})

test('2. no alcanza: no guarda y muestra cuenta y saldo en formato argentino', async ({
  page,
}) => {
  const fixture: Fixture = {}
  const { reads, writes } = await open(page, fixture)
  await register(page).click()
  await expect(warning(page).locator('p')).toHaveText(
    'Según Gota, en Banco de prueba hay $80.000. ¿Registrar igual?'
  )
  await correct(page).click()
  fixture.saldo = -1500
  await register(page).click()
  await expect(warning(page)).toContainText('hay -$1.500.')
  await originUSD(page).click()
  await targetUSD(page).click()
  fixture.saldo = 1264.02
  await register(page).click()
  await expect(warning(page)).toContainText('hay US$1.264,02.')
  expect(reads).toEqual(['ARS', 'ARS', 'USD'])
  expect(writes).toHaveLength(0)
})

test('3. «Corregir» conserva lo cargado y vuelve al monto', async ({
  page,
}) => {
  const { writes } = await open(page)
  await page.locator('#transfer-note').fill('Alquiler')
  await register(page).click()
  await correct(page).click()
  await expect(warning(page)).toHaveCount(0)
  await expect(amountInput(page)).toBeFocused()
  await expect(amountInput(page)).toHaveValue('120.000')
  await expect(page.locator('#transfer-note')).toHaveValue('Alquiler')
  await expect(page.locator('#transfer-to-account')).toHaveValue(
    'fixture-wallet'
  )
  expect(writes).toHaveLength(0)
})

test('3. «Registrar igual» guarda una sola vez aunque se toque dos veces', async ({
  page,
}) => {
  const { reads, writes } = await open(page, { postDelayMs: 1000 })
  await register(page).click()
  await expect(warning(page)).toBeVisible()
  await page.waitForTimeout(600)
  await anyway(page).evaluate((button: HTMLButtonElement) => {
    button.click()
    button.click()
  })
  await expect(
    warning(page).getByRole('button', { name: 'Guardando…' })
  ).toBeDisabled()
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __fixtureCloses?: number }).__fixtureCloses
      )
    )
    .toBe(1)
  expect(writes).toHaveLength(1)
  expect(writes[0]).toMatchObject({ amount_from: 120000, amount_to: 120000 })
  expect(reads).toHaveLength(1)
})

test('4. cambiar monto, cuenta, moneda o fecha quita el aviso y vuelve a comprobar', async ({
  page,
}) => {
  const { reads, writes } = await open(page)
  const changes = [
    () => amountInput(page).fill('130.000'),
    () => page.locator('#transfer-from-account').selectOption('fixture-wallet'),
    async () => {
      await originUSD(page).click()
      await expect(warning(page)).toHaveCount(0)
      await targetUSD(page).click()
    },
    () => page.locator('#transfer-date').fill('2026-01-15'),
  ]
  await page.locator('#transfer-to-account').selectOption('fixture-cash')
  await register(page).click()
  await expect(warning(page)).toBeVisible()
  for (const [index, change] of changes.entries()) {
    await change()
    await expect(warning(page)).toHaveCount(0)
    await register(page).click()
    await expect(warning(page)).toBeVisible()
    expect(reads).toHaveLength(index + 2)
  }
  await expect(warning(page)).toContainText('en Billetera hay US$80.000,00.')
  expect(writes).toHaveLength(0)
})

test('5. con fecha futura guarda sin consultar ni avisar', async ({ page }) => {
  const { reads, writes } = await open(page)
  await page.locator('#transfer-date').fill('2099-01-01')
  await register(page).click()
  await expect.poll(() => writes.length).toBe(1)
  expect(reads).toHaveLength(0)
  await expect(warning(page)).toHaveCount(0)
})

const unreadable: [string, Fixture][] = [
  ['error del servidor', { status: 500 }],
  ['sin conexión', { offline: true }],
  ['cuenta ausente en la respuesta', { missing: true }],
]
for (const [name, fixture] of unreadable)
  test(`6. saldo ilegible (${name}): guarda como hoy`, async ({ page }) => {
    const { writes } = await open(page, fixture)
    await register(page).click()
    await expect.poll(() => writes.length).toBe(1)
    await expect(warning(page)).toHaveCount(0)
  })

test('6. si tarda más de 3 segundos guarda igual', async ({ page }) => {
  const { writes } = await open(page, { delayMs: 8000 })
  const started = Date.now()
  await register(page).click()
  await expect(
    page.getByRole('button', { name: 'Revisando saldo…' })
  ).toBeDisabled()
  await expect.poll(() => writes.length, { timeout: 6000 }).toBe(1)
  expect(Date.now() - started).toBeGreaterThanOrEqual(2900)
  expect(Date.now() - started).toBeLessThan(6000)
})

test('7. se lee y se opera con teclado, con botones de 44 px o más', async ({
  page,
}) => {
  const { writes } = await open(page)
  await register(page).focus()
  await page.keyboard.press('Enter')
  await expect(correct(page)).toBeFocused()
  await expect(warning(page)).toHaveAccessibleDescription(
    'Según Gota, en Banco de prueba hay $80.000. ¿Registrar igual?'
  )
  for (const button of [anyway(page), correct(page)])
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await page.keyboard.press('Escape')
  await expect(warning(page)).toHaveCount(0)
  await expect(amountInput(page)).toBeFocused()
  await expect(amountInput(page)).toHaveValue('120.000')
  await register(page).focus()
  await page.keyboard.press('Enter')
  await expect(correct(page)).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(anyway(page)).toBeFocused()
  await page.waitForTimeout(600)
  await page.keyboard.press('Enter')
  await expect.poll(() => writes.length).toBe(1)
})

test('dos toques seguidos sobre «Registrar transferencia» no guardan', async ({
  page,
}) => {
  const { writes } = await open(page)
  await register(page).scrollIntoViewIfNeeded()
  const box = (await register(page).boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.click(x, y)
  await expect(warning(page)).toBeVisible()
  // The second tap lands after the warning is already on screen: the worst case.
  await page.mouse.click(x, y)
  await page.waitForTimeout(500)
  expect(writes).toHaveLength(0)
})

test('con la pantalla desplazada al final, «Corregir» queda donde estaba el botón', async ({
  page,
}) => {
  await open(page)
  await page.locator('[data-task-scroll]').evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  const overflows = await page
    .locator('[data-task-scroll]')
    .evaluate((el) => el.scrollHeight > el.clientHeight)
  const before = (await register(page).boundingBox())!
  await register(page).click()
  await expect(correct(page)).toBeFocused()
  const after = (await correct(page).boundingBox())!
  test.info().annotations.push({
    type: 'geometry',
    description: `overflows=${overflows} before=${before.y} after=${after.y}`,
  })
  console.log(
    `geometry overflows=${overflows} before=${before.y} after=${after.y}`
  )
  if (overflows) expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1)
})

test('editar mientras se consulta anula esa consulta: no guarda ni avisa', async ({
  page,
}) => {
  const fixture: Fixture = { delayMs: 1500, saldo: 125000 }
  const { writes } = await open(page, fixture)
  await register(page).click()
  await expect(
    page.getByRole('button', { name: 'Revisando saldo…' })
  ).toBeVisible()
  // Sufficient for 120.000, so a stale answer would save it.
  await amountInput(page).fill('900.000')
  await expect(register(page)).toBeEnabled()
  await page.waitForTimeout(2500)
  expect(writes).toHaveLength(0)
  await expect(warning(page)).toHaveCount(0)
  // Insufficient for 900.000: a stale answer would warn about an amount no longer there.
  await register(page).click()
  await amountInput(page).fill('1.000')
  await page.waitForTimeout(2500)
  await expect(warning(page)).toHaveCount(0)
  expect(writes).toHaveLength(0)
})

for (const how of ['botón', 'Escape'])
  test(`cerrar (${how}) mientras se consulta no guarda después`, async ({
    page,
  }) => {
    const { writes } = await open(page, { delayMs: 1500, saldo: 1000000 })
    await register(page).click()
    await expect(
      page.getByRole('button', { name: 'Revisando saldo…' })
    ).toBeVisible()
    if (how === 'Escape') await page.keyboard.press('Escape')
    else await page.locator('.form-close').click()
    await expect(amountInput(page)).toHaveCount(0)
    await page.waitForTimeout(2500)
    expect(writes).toHaveLength(0)
  })

test('1 y 2. mira el saldo de la cuenta de origen, no el de otra', async ({
  page,
}) => {
  const { writes } = await open(page, {
    saldos: { 'fixture-bank': 500000, 'fixture-wallet': 80000 },
  })
  const from = page.locator('#transfer-from-account')
  const to = page.locator('#transfer-to-account')
  // Short at the origin although the destination could cover it.
  await from.selectOption('fixture-wallet')
  await to.selectOption('fixture-bank')
  await register(page).click()
  await expect(warning(page)).toContainText('en Billetera hay $80.000.')
  expect(writes).toHaveLength(0)
  // Covered at the origin although the destination could not.
  await from.selectOption('fixture-bank')
  await to.selectOption('fixture-wallet')
  await register(page).click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0]).toMatchObject({
    from_account_id: 'fixture-bank',
    to_account_id: 'fixture-wallet',
  })
})

test('3. error del servidor tras «Registrar igual»: lo muestra, conserva todo y deja reintentar', async ({
  page,
}) => {
  const fixture: Fixture = { postStatus: 500 }
  const { writes } = await open(page, fixture)
  await page.locator('#transfer-note').fill('Alquiler')
  await register(page).click()
  await expect(warning(page)).toBeVisible()
  await page.waitForTimeout(600)
  await anyway(page).click()
  await expect(
    page.getByRole('alert').filter({ hasText: 'Error de prueba' })
  ).toBeInViewport()
  await expect(amountInput(page)).toHaveValue('120.000')
  await expect(page.locator('#transfer-note')).toHaveValue('Alquiler')
  await expect(page.locator('#transfer-from-account')).toHaveValue(
    'fixture-bank'
  )
  await expect(page.locator('#transfer-to-account')).toHaveValue(
    'fixture-wallet'
  )
  await expect(anyway(page)).toBeEnabled()
  expect(await closes(page)).toBeUndefined()
  fixture.postStatus = 200
  await anyway(page).click()
  await expect.poll(() => closes(page)).toBe(1)
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual(writes[0])
})

// $120.000 to USD with the rate typed by hand, and the BNA quote answering late.
for (const moment of [
  'se consulta el saldo',
  'se muestra el aviso',
  'se guarda',
])
  test(`cotización tardía mientras ${moment}: no pisa lo cargado a mano y guarda lo que se ve`, async ({
    page,
  }) => {
    const quote = gate()
    const balance = gate()
    const post = gate()
    const { writes } = await open(page, {
      quoteHeld: quote.held,
      balanceHeld: moment === 'se consulta el saldo' ? balance.held : undefined,
      postHeld: moment === 'se guarda' ? post.held : undefined,
      saldo: moment === 'se muestra el aviso' ? 80000 : 500000,
    })
    await targetUSD(page).click()
    await rate(page).fill('1.000')
    await register(page).click()
    if (moment === 'se consulta el saldo')
      await expect(checking(page)).toBeVisible()
    if (moment === 'se muestra el aviso')
      await expect(warning(page)).toBeVisible()
    if (moment === 'se guarda') await expect.poll(() => writes.length).toBe(1)
    await deliver(page, quote)
    // Soft: when the screen drifts, the payload below still shows what was saved.
    await expect.soft(rate(page)).toHaveValue('1.000', { timeout: 1000 })
    await expect.soft(amountTo(page)).toHaveValue('120,00', { timeout: 1000 })
    balance.release()
    if (moment === 'se muestra el aviso') {
      await page.waitForTimeout(600)
      await anyway(page).click()
    }
    await expect.poll(() => writes.length).toBe(1)
    post.release()
    expect(writes[0]).toMatchObject({
      amount_from: 120000,
      amount_to: 120,
      exchange_rate: 1000,
    })
  })

test('cotización tardía: no pisa el monto de destino cargado a mano', async ({
  page,
}) => {
  const quote = gate()
  const { writes } = await open(page, { quoteHeld: quote.held, saldo: 500000 })
  await targetUSD(page).click()
  await amountTo(page).fill('90')
  await deliver(page, quote)
  await expect(amountTo(page)).toHaveValue('90')
  await expect(rate(page)).toHaveValue('1.333,33')
  await register(page).click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0]).toMatchObject({ amount_to: 90, exchange_rate: 1333.33 })
})

test('cotización tardía sin nada cargado a mano: completa con el monto en pantalla', async ({
  page,
}) => {
  const quote = gate()
  const { writes } = await open(page, { quoteHeld: quote.held, saldo: 500000 })
  await targetUSD(page).click()
  await amountInput(page).fill('150.000')
  // A tap before the quote is here only asks for the destination; it claims nothing.
  await register(page).click()
  await expect(
    page.getByRole('alert').filter({ hasText: 'Ingresá el monto de destino' })
  ).toBeVisible()
  await deliver(page, quote)
  await expect(rate(page)).toHaveValue('1.200')
  await expect(amountTo(page)).toHaveValue('125,00')
  await register(page).click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0]).toMatchObject({
    amount_from: 150000,
    amount_to: 125,
    exchange_rate: 1200,
  })
})

test('cambiar de moneda descarta lo cargado a mano y vuelve a cotizar', async ({
  page,
}) => {
  await open(page)
  await targetUSD(page).click()
  await expect(rate(page)).toHaveValue('1.200')
  await rate(page).fill('1.000')
  await targetARS(page).click()
  await targetUSD(page).click()
  await expect(rate(page)).toHaveValue('1.200')
  await expect(amountTo(page)).toHaveValue('100,00')
})
