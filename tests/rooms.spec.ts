import { randomBytes } from 'node:crypto'
import { test, expect, type Page } from '@playwright/test'
import type { Api } from '../shared/api.ts'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function register(page: Page, name: string, ids: string[]) {
  const modal = page.getByRole('dialog')
  const email = name.toLowerCase() + '@example.org'
  await modal.getByRole('button', { name: 'Регистрация' }).click()
  await modal.getByLabel('Имя').fill(name)
  await modal.getByLabel('Email').fill(email)
  await modal.locator('input[name="password"]').fill(randomBytes(18).toString('hex'))
  const registered = page.waitForResponse('**/api/register')
  await modal.getByRole('button', { name: 'Создать аккаунт' }).click()
  const response = await registered
  expect(response.ok()).toBe(true)
  const { user }: Api['POST /api/register'] = await response.json()
  expect(user.email).toBe(email)
  ids.push(user.id)
  await expect(button(page, 'Мой профиль')).toBeVisible()
}

async function playCell(page: Page, move: number, column: number, row: number, touch: boolean) {
  await page.bringToFront()
  await expect(page.getByRole('heading', { name: 'Ваш ход' })).toBeVisible()
  await expect(page.getByText('Ход ' + move, { exact: true })).toBeVisible()
  const canvas = page.locator('canvas.board-scene')
  await expect(canvas).toHaveAttribute('tabindex', '0')
  await canvas.scrollIntoViewIfNeeded()
  const bounds = await canvas.boundingBox()
  if (!bounds) throw new Error('The 3D board is missing')
  // Overhead view, with a small amount of space around the five rings.
  const step = Math.min(bounds.width / 5.5, bounds.height / 5.75)
  const position = {
    x: bounds.width / 2 + (column - 2) * step,
    y: bounds.height / 2 + (row - 2.15) * step,
  }
  const response = page.waitForResponse('**/move')
  if (touch) await canvas.tap({ position })
  else await canvas.click({ position })
  const { room }: Api['POST /api/rooms/:code/move'] = await (await response).json()
  expect(room.lastCell).toBe(row * 5 + column)
  expect(room.moves).toBe(move)
}

test('two players register, join, reload, play a 3D match, resign and cancel', async ({
  browser,
  request,
  baseURL,
}) => {
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) {
    throw new Error('This test creates temporary accounts on localhost only')
  }
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env
  if (!email || !password) throw new Error('Set local admin credentials for test account cleanup')
  const admin = await request.post('/api/login', { data: { email, password }, maxRedirects: 0 })
  expect(admin.ok(), 'Local administrator login for cleanup').toBe(true)

  const desktop = await browser.newContext({
    baseURL,
    viewport: { width: 1366, height: 850 },
    reducedMotion: 'reduce',
  })
  const mobile = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  })
  const ids: string[] = []
  const suffix = randomBytes(6).toString('hex')
  const first = 'Host' + suffix,
    second = 'Guest' + suffix
  const problems: string[] = []
  try {
    const host = await desktop.newPage(),
      guest = await mobile.newPage()
    for (const page of [host, guest]) {
      page.setDefaultTimeout(15_000)
      page.on('pageerror', (error) => problems.push(error.message))
    }
    // Keep the copied invitation in this browser context, off the system clipboard.
    await host.addInitScript(() => {
      let link = ''
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (value: string) => {
            link = value
          },
          readText: async () => link,
        },
      })
    })

    await test.step('register while creating a private room, join by copied invitation', async () => {
      await host.goto('/')
      await expect(button(host, 'Онлайн')).toHaveAttribute('aria-pressed', 'true')
      await button(host, 'По коду').click()
      await button(host, 'Белые').click()
      await button(host, 'Создать комнату').click()
      await register(host, first, ids)
      await expect(host.getByRole('heading', { name: 'Ждём соперника' })).toBeVisible()
      const code = await host.getByRole('button', { name: /^Скопировать код / }).innerText()
      await button(host, 'Скопировать ссылку').click()
      await expect(button(host, 'Ссылка скопирована')).toBeVisible()
      const link = await host.evaluate(() => navigator.clipboard.readText())
      expect(link).toBe(new URL('/?room=' + code.trim(), baseURL).href)
      await guest.goto(link)
      const modal = guest.getByRole('dialog')
      await expect(modal.getByLabel('Код комнаты')).toHaveValue(code.trim())
      await modal.getByRole('button', { name: 'Войти', exact: true }).click()
      await register(guest, second, ids)
      await expect(guest.getByRole('heading', { name: 'Ход соперника' })).toBeVisible()
      await expect(host.getByRole('heading', { name: 'Ваш ход' })).toBeVisible()
    })

    await test.step('alternate mouse clicks and taps, restore both states mid-game', async () => {
      await button(host, 'Вид сверху').click()
      await button(guest, 'Вид сверху').click()
      await playCell(host, 1, 1, 2, false)
      await playCell(guest, 2, 1, 3, true)
      await Promise.all([host.reload(), guest.reload()])
      for (const page of [host, guest]) {
        await expect(page.getByText('Ход 3', { exact: true })).toBeVisible()
        await button(page, 'Вид сверху').click()
      }
      await playCell(host, 3, 2, 2, false)
      await playCell(guest, 4, 2, 3, true)
      await playCell(host, 5, 3, 2, false)
      await playCell(guest, 6, 3, 3, true)
      await playCell(host, 7, 4, 2, false)
      await expect(host.getByRole('heading', { name: 'Вы победили!' })).toBeVisible()
      await expect(guest.getByRole('heading', { name: 'Вы проиграли' })).toBeVisible()
      await expect(host.getByText('+16 Elo', { exact: true })).toBeVisible()
      await expect(guest.getByText('-16 Elo', { exact: true })).toBeVisible()
      await button(host, 'Рейтинг').click()
      await expect(host.getByRole('row').filter({ hasText: first })).toContainText('1216')
      await expect(host.getByRole('row').filter({ hasText: second })).toContainText('1184')
      await button(host, 'Закрыть').click()
    })

    await test.step('cancel waiting and resign a public game after a second join', async () => {
      await button(host, 'Новая игра').click()
      await button(guest, 'Новая игра').click()
      for (const page of [host, guest])
        await expect(button(page, 'Онлайн')).toHaveAttribute('aria-pressed', 'true')
      await button(host, 'Открытая').click()
      await button(host, 'Чёрные').click()
      await button(host, 'Создать комнату').click()
      await button(host, 'Закрыть комнату').click()
      await expect(host.getByRole('heading', { name: 'Новая игра' })).toBeVisible()
      await button(host, 'Создать комнату').click()
      await expect(host.getByRole('heading', { name: 'Ждём соперника' })).toBeVisible()
      await button(guest, 'Найти комнату или ввести код').click()
      await guest.getByRole('dialog').getByRole('button').filter({ hasText: first }).click()
      await expect(guest.getByRole('heading', { name: 'Ваш ход' })).toBeVisible()
      await button(host, 'Сдаться').click()
      await button(host, 'Продолжить игру').click()
      await button(host, 'Сдаться').click()
      await host.getByRole('dialog').getByRole('button', { name: 'Сдаться' }).click()
      await expect(host.getByText('Вы сдались.')).toBeVisible()
      await expect(guest.getByText('Соперник сдался.')).toBeVisible()
      await expect(host.getByText('-17 Elo', { exact: true })).toBeVisible()
      await expect(guest.getByText('+17 Elo', { exact: true })).toBeVisible()
    })
    expect(problems).toEqual([])
  } finally {
    await Promise.all([desktop.close(), mobile.close()])
    for (const id of ids) {
      const deleted = await request.delete('/api/admin/users/' + id)
      expect.soft(deleted.ok(), 'Remove temporary player').toBe(true)
    }
    await request.post('/api/logout', { data: {} })
  }
})
