import { randomUUID } from 'node:crypto'
import { expect, test as base, type Locator, type Page } from '@playwright/test'
import type { Api } from '../shared/api.ts'

type Account = { name: string; email: string; password: string }

const test = base.extend<{ account: Account; admin: Page }>({
  admin: async ({ browser, baseURL }, use) => {
    if (!baseURL || !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/.test(baseURL)) {
      throw new Error('Account tests only run on a local test server')
    }
    const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env
    if (!email || !password) throw new Error('Configure ADMIN_EMAIL and ADMIN_PASSWORD for local tests')
    const context = await browser.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] },
      viewport: { width: 800, height: 800 },
    })
    try {
      // Keep administrator credentials out of the web form and reject redirects.
      const login = await context.request.post('/api/login', {
        data: { email, password },
        maxRedirects: 0,
      })
      expect(login.status(), 'Local admin login').toBe(200)
      expect((await login.json()).user.admin).toBe(true)
      await use(await context.newPage())
    } finally {
      await context.request.post('/api/logout', { data: {}, maxRedirects: 0 })
      await context.close()
    }
  },
  account: async ({ admin }, use) => {
    const id = randomUUID()
    const account = {
      name: 'Игрок ' + id.slice(0, 8),
      email: 'e2e-accounts-' + id + '@example.test',
      password: randomUUID(),
    }
    try {
      await use(account)
    } finally {
      // On test failure, clean up this run's exact account only. Never bulk-delete search results.
      const results = await admin.request.get('/api/admin/users', {
        params: { q: account.email },
        maxRedirects: 0,
      })
      expect(results.status()).toBe(200)
      const { users }: Api['GET /api/admin/users'] = await results.json()
      const created = users.find((u) => !u.admin && u.email === account.email && u.name === account.name)
      if (created) {
        const cleanup = await admin.request.delete('/api/admin/users/' + created.id, { maxRedirects: 0 })
        expect(cleanup.status()).toBe(200)
      }
    }
  },
})

test.use({
  storageState: { cookies: [], origins: [] },
  viewport: { width: 375, height: 812 },
  hasTouch: true,
  trace: 'off',
  video: 'off',
  screenshot: 'off',
})

const button = (area: Page | Locator, name: string) => area.getByRole('button', { name, exact: true })

async function openLogin(page: Page, account: Account) {
  await button(page, 'Войти').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Email', { exact: true }).fill(account.email)
  await dialog.getByLabel('Пароль', { exact: true }).fill(account.password)
  await button(dialog, 'Войти').click()
}

async function checkWidth(dialog: Locator) {
  await expect(dialog).toBeVisible()
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
}

test('registration, session, ranking and account moderation across two browsers', async ({
  page,
  admin,
  account,
}) => {
  const dialog = page.getByRole('dialog')
  const profile = button(page, 'Мой профиль')
  const adminDialog = admin.getByRole('dialog')
  const row = adminDialog
    .getByRole('listitem')
    .filter({ has: admin.getByText(account.email, { exact: true }) })

  await test.step('open the support link and register a new player on a phone', async () => {
    await page.goto('/')
    await button(page, 'Войти').click()
    await expect(dialog.getByRole('link', { name: 'Забыли пароль?' })).toHaveAttribute(
      'href',
      'mailto:agentsmith226@gmail.com',
    )
    await button(dialog, 'Регистрация').click()
    await dialog.getByLabel('Имя', { exact: true }).fill(account.name)
    await dialog.getByLabel('Email', { exact: true }).fill(account.email)
    const password = dialog.getByLabel('Пароль', { exact: true })
    await password.fill(account.password)
    await expect(password).toHaveAttribute('type', 'password')
    await button(dialog, 'Показать пароль').click()
    await expect(password).toHaveAttribute('type', 'text')
    await button(dialog, 'Скрыть пароль').click()
    await checkWidth(dialog)
    await button(dialog, 'Создать аккаунт').click()
    await expect(profile).toBeVisible()
  })

  await test.step('reload the profile, check the leaderboard and sign out', async () => {
    await page.reload()
    await profile.click()
    await expect(dialog).toContainText(account.name)
    await expect(dialog).toContainText(account.email)
    await expect(dialog).toContainText('1200')
    await expect(button(dialog, 'Пользователи')).toHaveCount(0)
    expect((await page.request.get('/api/admin/users')).status()).toBe(403)
    await checkWidth(dialog)
    await button(dialog, 'Закрыть').click()
    await button(page, 'Рейтинг').click()
    const ownRow = dialog.getByRole('row').filter({ hasText: account.name })
    await expect(ownRow).toContainText('(вы)')
    await expect(ownRow).toContainText('1200')
    await expect(dialog).not.toContainText(account.email)
    await checkWidth(dialog)
    await button(dialog, 'Закрыть').click()
    await profile.click()
    await button(dialog, 'Выйти из аккаунта').click()
    await expect(button(page, 'Войти')).toBeVisible()
    expect((await (await page.request.get('/api/me')).json()).user).toBeNull()
    await openLogin(page, account)
    await expect(profile).toBeVisible()
  })

  await test.step('find only this account in the admin panel on a square screen', async () => {
    await admin.goto('/')
    await button(admin, 'Мой профиль').click()
    await button(adminDialog, 'Пользователи').click()
    await adminDialog.getByRole('searchbox').fill(account.email)
    await expect(adminDialog.getByText('1–1 из 1')).toBeVisible()
    await expect(row).toContainText(account.name)
    await expect(row).toContainText('Активен')
    await checkWidth(adminDialog)
    await button(row, 'Удалить').click()
    await button(row, 'Отмена').click()
    await expect(row).toContainText('Активен')
  })

  async function change(action: string) {
    await button(row, action).click()
    await button(row, 'Подтвердить').click()
  }

  for (const [disable, status, error, enable] of [
    ['Заблокировать', 'Заблокирован', 'Аккаунт заблокирован', 'Разблокировать'],
    ['Деактивировать', 'Деактивирован', 'Аккаунт деактивирован', 'Активировать'],
  ]) {
    await test.step(disable + ' и восстановить доступ', async () => {
      await change(disable)
      await expect(row.getByText(status, { exact: true })).toBeVisible()
      expect((await (await page.request.get('/api/me')).json()).user).toBeNull()
      await page.reload()
      await openLogin(page, account)
      await expect(dialog.getByRole('alert')).toHaveText(error)
      await change(enable)
      await expect(row.getByText('Активен', { exact: true })).toBeVisible()
      await button(dialog, 'Войти').click()
      await expect(profile).toBeVisible()
    })
  }

  await test.step('delete this account and check that it can no longer sign in', async () => {
    await change('Удалить')
    await expect(adminDialog.getByText('Пользователи не найдены')).toBeVisible()
    expect((await (await page.request.get('/api/me')).json()).user).toBeNull()
    await page.reload()
    await openLogin(page, account)
    await expect(dialog.getByRole('alert')).toHaveText('Неверная почта или пароль')
  })
})
