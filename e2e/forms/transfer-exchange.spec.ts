import { expect, test, type Page } from '@playwright/test'
import { mockAPI } from './api-fixture'

// Pesos ↔ dollars in a transfer, typed by hand. The rate is always pesos per dollar.

type Currency = 'ARS' | 'USD'
type Saved = {
  currency_from: Currency
  currency_to: Currency
  amount_from: number
  amount_to: number
  exchange_rate: number | null
}

const originInput = (page: Page) =>
  page.getByRole('textbox', { name: 'Monto de origen', exact: true })
const destInput = (page: Page) =>
  page.getByRole('textbox', { name: 'Monto de destino', exact: true })
const rateInput = (page: Page) => page.locator('[id$="-rate"]')
const originUSD = (page: Page) =>
  page.locator('[data-form-hero]').getByRole('button', { name: 'USD' })
const targetUSD = (page: Page) =>
  page.locator('[data-task-scroll]').getByRole('button', { name: 'USD' })

/** Opens the real create form in the given direction, with the automatic quote already in. */
async function openNew(page: Page, from: Currency, to: Currency) {
  const writes = await mockAPI(page)
  await page.goto('/ui-exploration/forms-baseline/transfer')
  if (from === 'USD') await originUSD(page).click()
  if (to === 'USD') await targetUSD(page).click()
  if (from !== to) await expect(rateInput(page)).toHaveValue('1.200')
  return writes
}

/** Opens the real edit sheet over a saved transfer. */
async function openEdit(page: Page, saved: Saved) {
  const writes = await mockAPI(page)
  await page.addInitScript((transfer) => {
    ;(window as unknown as { __fixtureTransfer: unknown }).__fixtureTransfer =
      transfer
  }, saved)
  await page.goto('/ui-exploration/forms-baseline/transfer-edit')
  await expect(originInput(page)).toBeVisible()
  return writes
}

/** Selects the whole field and types key by key, as a person would. */
async function typeOver(
  field: ReturnType<typeof rateInput>,
  keys: string,
  afterEach?: (typed: string) => Promise<void>
) {
  await field.selectText()
  let typed = ''
  for (const key of keys) {
    await field.press(key)
    typed += key
    await afterEach?.(typed)
  }
}

async function expectAmounts(
  page: Page,
  origin: string,
  dest: string,
  rate: string
) {
  await expect(originInput(page)).toHaveValue(origin)
  await expect(destInput(page)).toHaveValue(dest)
  await expect(rateInput(page)).toHaveValue(rate)
}

const directions = [
  {
    name: 'dólares a pesos',
    from: 'USD' as const,
    to: 'ARS' as const,
    origin: '100',
    originShown: '100',
    dest: '130000',
    destShown: '130.000',
    /** A destination the form would not have calculated itself. */
    other: '150000',
    otherShown: '150.000',
    /** A saved transfer in this direction, at 1.400. */
    saved: { amount_from: 200, amount_to: 280000 },
    /** Destination shown after each key of the origin, at 1.300. */
    byRate: ['1.300,00', '13.000,00', '130.000,00'],
    /** Rate shown after each key of the origin, keeping the destination. */
    byDest: ['130.000,00', '13.000,00', '1.300,00'],
    /** A destination so small for its origin that the rate rounds to zero. */
    tiny: { origin: '5000', dest: '7' },
    /** Saved without a rate: the implied one is 1.495. */
    unrated: { amount_from: 5000, amount_to: 7475000 },
    unratedShown: ['5.000', '7.475.000'],
    unratedNew: { origin: '6000', dest: '8.970.000,00' },
    /** Saved without a rate, implied 1.333,333…: proportions must survive the rounding. */
    thirds: { amount_from: 3, amount_to: 4000 },
    thirdsNew: { origin: '60', dest: '80.000,00' },
    /** Typed destination over an origin that leaves a repeating rate. */
    odd: { origin: '97', dest: '130000', rateShown: '1.340,21', rate: 1340.21 },
  },
  {
    name: 'pesos a dólares',
    from: 'ARS' as const,
    to: 'USD' as const,
    origin: '130000',
    originShown: '130.000',
    dest: '100',
    destShown: '100',
    other: '90',
    otherShown: '90',
    saved: { amount_from: 280000, amount_to: 200 },
    byRate: ['', '0,01', '0,10', '1,00', '10,00', '100,00'],
    byDest: ['0,01', '0,13', '1,30', '13,00', '130,00', '1.300,00'],
    tiny: { origin: '1', dest: '5000' },
    unrated: { amount_from: 7475000, amount_to: 5000 },
    unratedShown: ['7.475.000', '5.000'],
    unratedNew: { origin: '1495000', dest: '1.000,00' },
    thirds: { amount_from: 4000, amount_to: 3 },
    thirdsNew: { origin: '80000', dest: '60,00' },
    odd: { origin: '130000', dest: '97', rateShown: '1.340,21', rate: 1340.21 },
  },
]

for (const d of directions) {
  const pair = { currency_from: d.from, currency_to: d.to }
  const screens = [
    {
      screen: 'alta',
      save: 'Registrar transferencia',
      open: (page: Page) => openNew(page, d.from, d.to),
    },
    {
      screen: 'edición',
      save: 'Guardar cambios',
      open: (page: Page) =>
        openEdit(page, { ...pair, ...d.saved, exchange_rate: 1400 }),
    },
  ]

  for (const s of screens) {
    test.describe(`${s.screen}, ${d.name}`, () => {
      test('1. cambiar la tasa recalcula el destino', async ({ page }) => {
        await s.open(page)
        await originInput(page).fill(d.origin)
        await rateInput(page).fill('1300')
        await expectAmounts(page, d.originShown, `${d.destShown},00`, '1.300')
      })

      test('2. cambiar el destino recalcula la tasa', async ({ page }) => {
        await s.open(page)
        await originInput(page).fill(d.origin)
        await destInput(page).fill(d.dest)
        await expectAmounts(page, d.originShown, d.destShown, '1.300,00')
      })

      test('3. origen tecla por tecla con la tasa escrita', async ({ page }) => {
        await s.open(page)
        await rateInput(page).fill('1300')
        await typeOver(originInput(page), d.origin, async (typed) => {
          await expect(destInput(page)).toHaveValue(d.byRate[typed.length - 1])
          await expect(rateInput(page)).toHaveValue('1.300')
        })
      })

      test('3. destino antes que el origen: conserva el destino', async ({
        page,
      }) => {
        await s.open(page)
        await originInput(page).fill('')
        await destInput(page).fill(d.dest)
        await expect(rateInput(page)).toHaveValue('')
        await typeOver(originInput(page), d.origin, async (typed) => {
          await expect(destInput(page)).toHaveValue(d.destShown)
          await expect(rateInput(page)).toHaveValue(d.byDest[typed.length - 1])
        })
      })

      test('4. vacío o cero nunca deja un cálculo viejo', async ({ page }) => {
        await s.open(page)
        await originInput(page).fill(d.origin)
        // Rate erased or zero: nothing calculated from the old one stays.
        await rateInput(page).fill('1300')
        await rateInput(page).fill('')
        await expect(destInput(page)).toHaveValue('')
        await rateInput(page).fill('1300')
        await rateInput(page).fill('0')
        await expect(destInput(page)).toHaveValue('')
        // Origin erased or zero, with the rate written.
        await rateInput(page).fill('1300')
        for (const empty of ['', '0']) {
          await originInput(page).fill(d.origin)
          await originInput(page).fill(empty)
          await expect(destInput(page)).toHaveValue('')
          await expect(rateInput(page)).toHaveValue('1.300')
        }
        // Destination written, then erased or zero.
        await originInput(page).fill(d.origin)
        for (const empty of ['', '0']) {
          await destInput(page).fill(d.other)
          await destInput(page).fill(empty)
          await expect(rateInput(page)).toHaveValue('')
        }
        // Destination written, origin erased or zero: it stays, with no rate.
        for (const empty of ['', '0']) {
          await originInput(page).fill(d.origin)
          await destInput(page).fill(d.other)
          await originInput(page).fill(empty)
          await expect(destInput(page)).toHaveValue(d.otherShown)
          await expect(rateInput(page)).toHaveValue('')
        }
        // A rate that rounds to zero is not shown as 0,00.
        await originInput(page).fill(d.tiny.origin)
        await destInput(page).fill(d.tiny.dest)
        await expect(rateInput(page)).toHaveValue('')
      })

      test('8. se guarda lo que se ve; el destino escrito queda exacto', async ({
        page,
      }) => {
        const writes = await s.open(page)
        await originInput(page).fill(d.origin)
        await destInput(page).fill(d.odd.dest)
        await originInput(page).fill(d.odd.origin)
        await expect(rateInput(page)).toHaveValue(d.odd.rateShown)
        await page.getByRole('button', { name: s.save }).click()
        await expect.poll(() => writes.length).toBe(1)
        expect(writes[0].body).toMatchObject({
          amount_from: Number(d.odd.origin),
          amount_to: Number(d.odd.dest),
          exchange_rate: d.odd.rate,
          ...pair,
        })
      })
    })
  }

  test.describe(`edición guardada, ${d.name}`, () => {
    test('6. abrirla no cambia nada, con tasa o sin tasa', async ({ page }) => {
      const writes = await openEdit(page, {
        ...pair,
        ...d.unrated,
        exchange_rate: null,
      })
      await expectAmounts(page, d.unratedShown[0], d.unratedShown[1], '')
      await page.getByRole('button', { name: 'Guardar cambios' }).click()
      await expect.poll(() => writes.length).toBe(1)
      expect(writes[0].body).toMatchObject({
        ...d.unrated,
        exchange_rate: null,
      })
    })

    test('6. sin tasa guardada, cambiar el origen usa la de los importes', async ({
      page,
    }) => {
      const writes = await openEdit(page, {
        ...pair,
        ...d.unrated,
        exchange_rate: null,
      })
      await typeOver(originInput(page), d.unratedNew.origin)
      await expect(destInput(page)).toHaveValue(d.unratedNew.dest)
      await expect(rateInput(page)).toHaveValue('1.495,00')
      await page.getByRole('button', { name: 'Guardar cambios' }).click()
      await expect.poll(() => writes.length).toBe(1)
      expect(writes[0].body).toMatchObject({
        amount_from: Number(d.unratedNew.origin),
        exchange_rate: 1495,
      })
    })

    test('6. sin tasa guardada, el redondeo de la tasa no corre el destino', async ({
      page,
    }) => {
      await openEdit(page, { ...pair, ...d.thirds, exchange_rate: null })
      await typeOver(originInput(page), d.thirdsNew.origin)
      await expect(destInput(page)).toHaveValue(d.thirdsNew.dest)
      await expect(rateInput(page)).toHaveValue('1.333,33')
    })

    test('tocar un campo sin cambiarlo no recalcula los otros', async ({
      page,
    }) => {
      // A saved rate that does not match its amounts must survive untouched.
      await openEdit(page, { ...pair, ...d.saved, exchange_rate: 1300 })
      const before = await Promise.all(
        [originInput(page), destInput(page), rateInput(page)].map((field) =>
          field.inputValue()
        )
      )
      for (const field of [originInput, destInput, rateInput]) {
        await field(page).press('End')
        await field(page).press('a')
        await expectAmounts(page, before[0], before[1], before[2])
      }
      // Dropping the thousands dot leaves the same number.
      await rateInput(page).fill('1300')
      await expectAmounts(page, before[0], before[1], before[2])
    })
  })
}

test('7. misma moneda en el alta: el destino copia al origen', async ({
  page,
}) => {
  const writes = await openNew(page, 'ARS', 'ARS')
  await typeOver(originInput(page), '1500')
  await expect(destInput(page)).toHaveValue('1.500')
  await expect(destInput(page)).toBeDisabled()
  await expect(rateInput(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Registrar transferencia' }).click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0].body).toMatchObject({
    amount_from: 1500,
    amount_to: 1500,
    exchange_rate: null,
  })
})

test('7. misma moneda en la edición: el destino copia al origen', async ({
  page,
}) => {
  const writes = await openEdit(page, {
    currency_from: 'USD',
    currency_to: 'USD',
    amount_from: 50,
    amount_to: 50,
    exchange_rate: null,
  })
  await typeOver(originInput(page), '75')
  await expect(destInput(page)).toHaveValue('75')
  await expect(destInput(page)).toBeDisabled()
  await expect(rateInput(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Guardar cambios' }).click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0].body).toMatchObject({
    amount_from: 75,
    amount_to: 75,
    exchange_rate: null,
  })
})

/** The create form with the quote held back until the test releases it. */
async function openHeldQuote(
  page: Page,
  from: Currency,
  to: Currency,
  saldo?: number
) {
  const writes = await mockAPI(page)
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/cotizaciones', async (route) => {
    await held
    await route.fulfill({ json: { venta: 1200 } }).catch(() => {})
  })
  if (saldo !== undefined)
    await page.route('**/api/dashboard/account-breakdown**', (route) =>
      route.fulfill({ json: { breakdown: [{ id: 'fixture-bank', saldo }] } })
    )
  await page.goto('/ui-exploration/forms-baseline/transfer')
  if (from === 'USD') await originUSD(page).click()
  if (to === 'USD') await targetUSD(page).click()
  const deliver = async () => {
    const response = page.waitForResponse('**/api/cotizaciones')
    release()
    await (await response).finished()
    await page.waitForTimeout(200)
  }
  return { writes, deliver }
}

for (const [from, to, origin, completed, ownRate] of [
  ['USD', 'ARS', '100', '120.000,00', '100.000,00'],
  ['ARS', 'USD', '120000', '100,00', '120,00'],
] as const) {
  test.describe(`cotización en el alta, ${from} a ${to}`, () => {
    test('5. si borra la tasa escrita, puede volver a completar', async ({
      page,
    }) => {
      const { deliver } = await openHeldQuote(page, from, to)
      await originInput(page).fill(origin)
      await rateInput(page).fill('1000')
      await rateInput(page).fill('')
      await deliver()
      await expect(rateInput(page)).toHaveValue('1.200')
      await expect(destInput(page)).toHaveValue(completed)
    })

    test('5. si borra el destino escrito, puede volver a completar', async ({
      page,
    }) => {
      const { deliver } = await openHeldQuote(page, from, to)
      await originInput(page).fill(origin)
      await destInput(page).fill('90')
      await destInput(page).fill('')
      await deliver()
      await expect(rateInput(page)).toHaveValue('1.200')
      await expect(destInput(page)).toHaveValue(completed)
    })

    test('5. borrar el destino calculado no suelta la tasa escrita', async ({
      page,
    }) => {
      const { deliver } = await openHeldQuote(page, from, to)
      await originInput(page).fill(origin)
      await rateInput(page).fill('1000')
      await expect(destInput(page)).toHaveValue(ownRate)
      await destInput(page).fill('')
      await deliver()
      await expect(rateInput(page)).toHaveValue('1.000')
      await expect(destInput(page)).toHaveValue('')
    })

    test('5. con el aviso a la vista no cambia nada, aunque borre la tasa', async ({
      page,
    }) => {
      const { deliver, writes } = await openHeldQuote(page, from, to, 1)
      await originInput(page).fill(origin)
      await rateInput(page).fill('1000')
      await page.getByRole('button', { name: 'Registrar transferencia' }).click()
      await expect(
        page.getByRole('alertdialog', { name: 'Aviso de saldo' })
      ).toBeVisible()
      await rateInput(page).fill('')
      await deliver()
      await expect(rateInput(page)).toHaveValue('')
      await expect(destInput(page)).toHaveValue('')
      expect(writes).toHaveLength(0)
    })
  })
}
