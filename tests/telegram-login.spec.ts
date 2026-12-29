import { expect, test, type Locator, type Page } from '@playwright/test'
import type { User } from '../shared/api'

test.use({
  storageState: { cookies: [], origins: [] },
  viewport: { width: 320, height: 640 },
  hasTouch: true,
  serviceWorkers: 'block',
})

const player: User = {
  id: '1234',
  name: 'Саша',
  email: null,
  telegram: true,
  admin: false,
  rating: 1200,
  wins: 0,
  draws: 0,
  losses: 0,
}
const proof = { requestId: 'a'.repeat(32), secret: 'test-browser-only-secret' }
const second = { requestId: 'b'.repeat(32), secret: 'test-new-secret' }
const number = '0348'
const expiresAt = () => new Date(Date.now() + 300_000).toISOString()
const button = (area: Page | Locator, name: string) => area.getByRole('button', { name, exact: true })

async function website(page: Page, responses: ('offline' | 'pending' | 'approved' | 'expired')[]) {
  const starts: unknown[] = []
  const checks: unknown[] = []
  const cancellations: unknown[] = []
  let user: User | null = null
  await page.clock.install()
  await page.route('**/api/**', (route) => {
    const request = route.request()
    const endpoint = request.method() + ' ' + new URL(request.url()).pathname
    if (endpoint === 'GET /api/me') return route.fulfill({ json: { user, room: null } })
    if (endpoint === 'GET /api/chat') return route.fulfill({ json: { messages: [] } })
    if (endpoint === 'POST /api/auth/telegram/start') {
      starts.push(request.postDataJSON())
      const attempt = starts.length === 1 ? proof : second
      return route.fulfill({ json: { ...attempt, number, expiresAt: expiresAt() } })
    }
    if (endpoint === 'POST /api/auth/telegram/check') {
      checks.push(request.postDataJSON())
      const response = responses.shift()
      if (response === 'offline') return route.abort()
      if (response === 'expired')
        return route.fulfill({ status: 409, json: { error: 'Запрос на вход истёк.' } })
      if (response === 'approved') user = player
      return route.fulfill({ json: { user } })
    }
    if (endpoint === 'POST /api/auth/telegram/cancel') {
      cancellations.push(request.postDataJSON())
      return route.fulfill({ json: { ok: true } })
    }
    return route.abort()
  })
  await page.goto('/')
  await button(page, 'Войти').click()
  const dialog = page.getByRole('dialog')
  await button(dialog, 'Войти через Telegram').click()
  const link = dialog.getByRole('link', { name: 'Открыть Telegram' })
  await expect(link).toHaveAttribute('href', 'https://t.me/vryad4_bot?startapp=login_' + proof.requestId)
  expect(starts).toEqual([{}])
  return { dialog, link, starts, checks, cancellations }
}

test('website shares only the public request link and retries a dropped check until approved', async ({
  page,
}) => {
  const { dialog, link, checks, cancellations } = await website(page, ['offline', 'pending', 'approved'])
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(dialog.getByRole('img', { name: 'QR-код для входа через Telegram' })).toBeVisible()
  await expect(dialog.getByText(number, { exact: true })).toBeVisible()
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  expect(page.url()).not.toContain(proof.secret)
  expect(await page.content()).not.toContain(proof.secret)
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
    proof.secret,
  )
  await page.clock.fastForward(2100)
  await expect(dialog.getByRole('status')).toContainText('Пробуем снова')
  await page.clock.fastForward(2100)
  await expect(dialog.getByRole('status')).toContainText('Ждём подтверждения')
  await page.clock.fastForward(2100)
  await expect(dialog).toBeHidden()
  await button(page, 'Мой профиль').click()
  await expect(dialog.getByText(player.name, { exact: true })).toBeVisible()
  await button(dialog, 'Связать с почтой').click()
  await expect(link).toHaveAttribute('href', 'https://t.me/vryad4_bot?startapp=link')
  await expect(dialog.getByLabel('Пароль от игры')).toHaveCount(0)
  await page.clock.fastForward(5000)
  expect(checks).toEqual([proof, proof, proof])
  expect(cancellations).toEqual([])
})

test('expired sign-in can restart and Back cancels only the active request', async ({ page }) => {
  const { dialog, link, starts, checks, cancellations } = await website(page, ['expired'])
  await page.clock.fastForward(2100)
  await expect(dialog.getByRole('alert')).toHaveText('Запрос на вход истёк.')
  await expect(link).toHaveCount(0)
  await button(dialog, 'Попробовать снова').click()
  await expect(link).toHaveAttribute(
    'href',
    'https://t.me/vryad4_bot?startapp=login_' + second.requestId,
  )
  await button(dialog, 'Назад').click()
  await expect(button(dialog, 'Войти через Telegram')).toBeVisible()
  await expect.poll(() => cancellations).toEqual([second])
  await page.clock.fastForward(5000)
  expect(starts).toEqual([{}, {}])
  expect(checks).toEqual([proof])
})

test('the website stops showing the QR code after five minutes without a response', async ({ page }) => {
  const { dialog, link, checks } = await website(page, [])
  await page.clock.fastForward(310_000)
  await expect(dialog.getByRole('alert')).toContainText('Время для входа истекло')
  await expect(dialog.getByRole('img', { name: 'QR-код для входа через Telegram' })).toHaveCount(0)
  await expect(link).toHaveCount(0)
  await expect(button(dialog, 'Попробовать снова')).toBeVisible()
  expect(checks).toEqual([])
})

for (const allow of [true, false]) {
  test(
    'Telegram displays the domain and number before ' + (allow ? 'approval' : 'rejection'),
    async ({ page }) => {
      const start = 'login_' + proof.requestId
      const initData = 'start_param=' + start + '&auth_date=1500000000&hash=fake'
      await page.addInitScript((initData) => {
        Object.assign(window, { Telegram: { WebApp: { initData, platform: 'ios', version: '8.0' } } })
      }, initData)
      const info: unknown[] = []
      const decisions: unknown[] = []
      await page.route('**/api/**', (route) => {
        const request = route.request()
        const endpoint = request.method() + ' ' + new URL(request.url()).pathname
        if (endpoint === 'POST /api/auth/telegram') return route.fulfill({ json: { user: player } })
        if (endpoint === 'GET /api/me') return route.fulfill({ json: { user: player, room: null } })
        if (endpoint === 'GET /api/chat') return route.fulfill({ json: { messages: [] } })
        if (endpoint === 'POST /api/auth/telegram/info') {
          info.push(request.postDataJSON())
          return route.fulfill({ json: { domain: 'game.example.test', number, expiresAt: expiresAt() } })
        }
        if (endpoint === 'POST /api/auth/telegram/approve') {
          decisions.push(request.postDataJSON())
          return route.fulfill({ json: { ok: true } })
        }
        return route.abort()
      })
      await page.goto('/?tg=1#tgWebAppVersion=8.0&tgWebAppStartParam=' + start)
      const dialog = page.getByRole('dialog', { name: 'Вход на сайт' })
      await expect(dialog.getByText('game.example.test', { exact: true })).toBeVisible()
      await expect(dialog.getByText(number, { exact: true })).toBeVisible()
      await expect(dialog).toContainText('Если вы не начинали вход')
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      expect(info).toEqual([{ initData }])
      expect(decisions).toEqual([])
      await button(dialog, allow ? 'Подтвердить вход' : 'Отклонить').click()
      await expect(dialog.getByRole('status')).toContainText(
        allow ? 'Вернитесь в браузер' : 'Вход отклонён',
      )
      expect(decisions).toEqual([{ initData, allow }])
      await button(dialog, 'Вернуться в игру').click()
      await expect(dialog).toBeHidden()
    },
  )
}
