import { expect, test } from '@playwright/test'
import type { User } from '../shared/api.ts'

const initData = 'user=%7B%22id%22%3A1234%7D&auth_date=1500000000&hash=fake'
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

test.use({
  storageState: { cookies: [], origins: [] },
  viewport: { width: 320, height: 640 },
  hasTouch: true,
  serviceWorkers: 'block',
})

test('Telegram Mini App signs in on launch and allows editing the player name', async ({ page }) => {
  await page.addInitScript((initData) => {
    Object.assign(window, {
      Telegram: {
        WebApp: {
          initData,
          platform: 'ios',
          version: '8.0',
          ready() {},
          expand() {},
          onEvent() {},
          offEvent() {},
        },
      },
    })
  }, initData)
  await page.route('https://telegram.org/js/telegram-web-app.js*', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: '' }),
  )
  const logins: unknown[] = []
  const edits: unknown[] = []
  let user: User | null = null
  await page.route('**/api/**', (route) => {
    const request = route.request()
    const endpoint = request.method() + ' ' + new URL(request.url()).pathname
    if (endpoint === 'POST /api/auth/telegram') {
      logins.push(request.postDataJSON())
      user = { ...player }
      return route.fulfill({ json: { user } })
    }
    if (endpoint === 'GET /api/me') return route.fulfill({ json: { user, room: null } })
    if (endpoint === 'PATCH /api/profile' && user) {
      const data = request.postDataJSON()
      edits.push(data)
      user = { ...user, name: data.name }
      return route.fulfill({ json: { user } })
    }
    return route.abort()
  })

  await page.goto(
    '/?tg=1#tgWebAppData=' + encodeURIComponent(initData) + '&tgWebAppVersion=8.0&tgWebAppPlatform=ios',
  )
  const profile = page.getByRole('button', { name: 'Мой профиль', exact: true })
  await expect(profile).toBeVisible()
  expect(logins).toEqual([{ initData }])
  await profile.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText(player.name, { exact: true })).toBeVisible()
  await expect(dialog.getByText('Вход через Telegram', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('link', { name: 'Уведомления в Telegram' })).toHaveAttribute(
    'href',
    'https://t.me/vryad4_bot?start=notifications',
  )
  await expect(dialog.getByRole('button', { name: 'Сменить пароль' })).toHaveCount(0)
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await dialog.getByRole('button', { name: 'Изменить имя' }).click()
  await dialog.getByLabel('Имя', { exact: true }).fill('Александр')
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await expect(dialog.getByRole('status')).toHaveText('Имя сохранено')
  expect(edits).toEqual([{ name: 'Александр' }])
  await expect(dialog.getByText('Александр', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Сменить пароль' })).toHaveCount(0)
})

test('email administrator sees the Telegram sign-in label in the user list', async ({ page }) => {
  const admin: User = {
    ...player,
    id: '2222',
    admin: true,
    telegram: false,
    email: 'admin@example.test',
    name: 'Администратор',
  }
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/me') return route.fulfill({ json: { user: admin, room: null } })
    if (path === '/api/admin/users') {
      const users = [{ ...player, status: 'active', createdAt: '2026-01-01T00:00:00Z' }]
      return route.fulfill({ json: { users, total: users.length } })
    }
    return route.abort()
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Мой профиль' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('admin@example.test', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Сменить пароль' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Пользователи' }).click()
  const row = dialog.getByRole('listitem').filter({ hasText: player.name })
  await expect(row.getByText('Вход через Telegram', { exact: true })).toBeVisible()
  await expect(row.getByRole('button', { name: 'Заблокировать' })).toBeVisible()
})

test('a signed launch is attempted only inside the Telegram client, failure does not expose a previous login', async ({
  page,
}) => {
  const url =
    '/?tg=1#tgWebAppData=' +
    encodeURIComponent(initData) +
    '&tgWebAppVersion=8.0&tgWebAppPlatform=android'
  let auth = 0,
    me = 0
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/auth/telegram') {
      auth++
      return route.fulfill({ status: 401, json: { error: 'Не удалось подтвердить вход' } })
    }
    if (path === '/api/me') {
      me++
      return route.fulfill({ json: { user: null, room: null } })
    }
    return route.abort()
  })
  await page.goto(url)
  await expect(page.getByRole('button', { name: 'Онлайн' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: 'Создать комнату' })).toBeEnabled()
  expect([auth, me]).toEqual([0, 1])
  await page.addInitScript(() => {
    Object.assign(window, {
      TelegramWebviewProxy: {
        postEvent(event: string) {
          document.documentElement.setAttribute('data-' + event, 'true')
        },
      },
    })
  })
  await page.goto('about:blank')
  await page.goto(url)
  await expect(page.getByRole('alert')).toHaveText('Не удалось подтвердить вход')
  expect([auth, me]).toEqual([1, 1])
  expect(page.url()).not.toContain('tgWebAppData')
  await expect(page.locator('html')).toHaveAttribute('data-web_app_ready', 'true')
  await expect(page.locator('html')).toHaveAttribute('data-web_app_expand', 'true')
  await page.getByRole('button', { name: 'С ботом' }).click()
  await page.getByRole('button', { name: 'Начать игру' }).click()
  await expect(page.getByRole('button', { name: 'Завершить' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-web_app_setup_closing_behavior', 'true')
})
