import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Player, User } from '../shared/api.ts'

test.use({
  storageState: { cookies: [], origins: [] },
  viewport: { width: 320, height: 640 },
  hasTouch: true,
  serviceWorkers: 'block',
})

const initData = 'user=%7B%22id%22%3A1234%7D&auth_date=1500000000&hash=fake'
const email = 'player@example.test'
const password = 'test-password'
const code = '012345678901'
const players: Record<'email' | 'telegram', Player> = {
  email: { id: '1', name: 'Анна', rating: 1364, wins: 28, draws: 2, losses: 11 },
  telegram: { id: '2', name: 'Аня', rating: 1275, wins: 14, draws: 3, losses: 7 },
}

const button = (area: Page | Locator, name: string) => area.getByRole('button', { name, exact: true })

async function mockLink(page: Page, source: keyof typeof players) {
  const codes: unknown[] = []
  const previews: unknown[] = []
  const confirmations: unknown[] = []
  let user: User | null =
    source === 'email' ? { ...players.email, email, telegram: false, admin: false } : null
  await page.route('**/api/**', (route) => {
    const request = route.request()
    const endpoint = request.method() + ' ' + new URL(request.url()).pathname
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString()
    if (endpoint === 'POST /api/auth/telegram' && source === 'telegram') {
      user = { ...players.telegram, email: null, telegram: true, admin: false }
      return route.fulfill({ json: { user } })
    }
    if (endpoint === 'GET /api/me') return route.fulfill({ json: { user, room: null } })
    if (endpoint === 'GET /api/chat') return route.fulfill({ json: { messages: [] } })
    if (endpoint === 'POST /api/link/code') {
      codes.push(request.postDataJSON())
      return route.fulfill({ json: { code, expiresAt } })
    }
    if (endpoint === 'POST /api/link/preview') {
      previews.push(request.postDataJSON())
      return route.fulfill({ json: { ...players, token: 'preview-' + previews.length, expiresAt } })
    }
    if (endpoint === 'POST /api/link/confirm') {
      const data = request.postDataJSON()
      confirmations.push(data)
      const keep = data.keep === 'email' ? players.email : players.telegram
      user = { ...keep, email, telegram: true, admin: false }
      return route.fulfill({ json: { user } })
    }
    return route.abort()
  })
  return { codes, previews, confirmations }
}

async function checkWidth(dialog: Locator) {
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
}

async function preview(dialog: Locator) {
  const field = dialog.getByLabel('Пароль от игры', { exact: true })
  await expect(field).toHaveAttribute('type', 'password')
  await expect(field).toHaveValue('')
  await field.fill(password)
  await checkWidth(dialog)
  await button(dialog, 'Продолжить').click()
  const mail = dialog.getByRole('radio', { name: /Почта/ })
  const telegram = dialog.getByRole('radio', { name: /Telegram/ })
  await expect(mail).toHaveAccessibleName(/Анна.*1364.*28.*2.*11/)
  await expect(telegram).toHaveAccessibleName(/Аня.*1275.*14.*3.*7/)
  await expect(dialog.getByText('Отменить это решение нельзя.')).toBeVisible()
  await expect(mail).not.toBeChecked()
  await expect(telegram).not.toBeChecked()
  const confirm = button(dialog, 'Связать профили')
  await expect(confirm).toBeDisabled()
  await checkWidth(dialog)
  return { mail, telegram, confirm }
}

async function checkLinked(dialog: Locator, player: Player) {
  const status = dialog.getByRole('status')
  await expect(status).toBeVisible()
  await expect(status).toHaveText('Профили связаны. Теперь можно входить по почте и через Telegram.')
  await expect(dialog.getByText(player.name, { exact: true })).toBeVisible()
  await expect(dialog.getByText(String(player.rating), { exact: true })).toBeVisible()
  await expect(dialog.getByText(email, { exact: true })).toBeVisible()
  await expect(dialog.getByText('Вход через Telegram', { exact: true })).toBeVisible()
  await expect(button(dialog, 'Сменить пароль')).toBeVisible()
  await expect(dialog.getByRole('button', { name: /^Связать/ })).toHaveCount(0)
  await checkWidth(dialog)
}

test('Telegram link opens on a phone, issues a site code and keeps the email profile after explicit confirmation', async ({
  page,
}) => {
  const calls = await mockLink(page, 'telegram')
  await page.addInitScript((initData) => {
    Object.assign(window, { Telegram: { WebApp: { initData, platform: 'ios', version: '8.0' } } })
    let saved = ''
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          saved = text
        },
        readText: async () => saved,
      },
    })
  }, initData)
  await page.goto('/?tg=1#tgWebAppVersion=8.0&tgWebAppStartParam=link')
  const dialog = page.getByRole('dialog')
  await button(dialog, 'Получить код для сайта').click()
  await expect(dialog.locator('.link-code')).toBeVisible()
  await expect(dialog.locator('.link-code')).toHaveText(code)
  expect(calls.codes).toEqual([{ initData }])
  await checkWidth(dialog)
  await button(dialog, 'Скопировать код').click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code)
  await button(dialog, 'Назад').click()

  const address = dialog.getByLabel('Email', { exact: true })
  await address.fill(email)
  const first = await preview(dialog)
  await first.telegram.check()
  await expect(first.confirm).toBeEnabled()
  await button(dialog, 'Отмена').click()
  await expect(dialog.getByText(players.telegram.name, { exact: true })).toBeVisible()
  expect(calls.confirmations).toEqual([])

  await button(dialog, 'Связать с почтой').click()
  await address.fill(email)
  const second = await preview(dialog)
  expect(calls.previews).toEqual([
    { initData, email, password },
    { initData, email, password },
  ])
  await second.mail.check()
  await second.confirm.click()
  await checkLinked(dialog, players.email)
  expect(calls.confirmations).toEqual([{ token: 'preview-2', keep: 'email' }])
})

async function openWebsiteForm(page: Page) {
  const calls = await mockLink(page, 'email')
  await page.goto('/')
  await button(page, 'Мой профиль').click()
  const dialog = page.getByRole('dialog')
  await button(dialog, 'Связать с Telegram').click()
  await expect(dialog.getByRole('link', { name: '@vryad4_bot' })).toHaveAttribute(
    'href',
    'https://t.me/vryad4_bot?startapp=link',
  )
  return { calls, dialog, field: dialog.getByLabel('Код из Telegram', { exact: true }) }
}

test('a website player enters a Telegram code and keeps the Telegram profile on a square screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 720 })
  const { dialog, calls, field } = await openWebsiteForm(page)
  await field.fill('0123 4567 8901')
  const { telegram, confirm } = await preview(dialog)
  expect(calls.codes).toEqual([])
  expect(calls.previews).toEqual([{ code, password, expectedId: players.email.id }])
  await telegram.check()
  await expect(confirm).toBeEnabled()
  expect(calls.confirmations).toEqual([])
  await confirm.click()
  await checkLinked(dialog, players.telegram)
  expect(calls.confirmations).toEqual([{ token: 'preview-1', keep: 'telegram' }])
})

test('an expired preview clears the choice and requires fresh credentials', async ({ page }) => {
  await page.clock.install()
  const { dialog, calls, field } = await openWebsiteForm(page)
  await field.fill(code)
  const { mail, confirm } = await preview(dialog)
  await mail.check()
  await expect(confirm).toBeEnabled()
  await page.clock.fastForward(301_000)
  await expect(dialog.getByRole('alert')).toContainText('Время подтверждения истекло')
  await expect(confirm).toHaveCount(0)
  await expect(field).toHaveValue('')
  await expect(dialog.getByLabel('Пароль от игры')).toHaveValue('')
  expect(calls.confirmations).toEqual([])
})
