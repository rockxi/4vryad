import { randomUUID } from 'node:crypto'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Api } from '../shared/api.ts'

test.use({
  storageState: { cookies: [], origins: [] },
  viewport: { width: 320, height: 640 },
  hasTouch: true,
  trace: 'off',
  video: 'off',
  screenshot: 'off',
})

const button = (area: Page | Locator, name: string) => area.getByRole('button', { name, exact: true })

test('profile changes survive sign-out and only the new password works', async ({
  page,
  browser,
  request,
  baseURL,
}) => {
  if (!baseURL || !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/.test(baseURL)) {
    throw new Error('Only run profile tests against a local test server')
  }
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env
  if (!email || !password) throw new Error('Missing local admin credentials for cleanup')
  const login = await request.post('/api/login', { data: { email, password }, maxRedirects: 0 })
  expect(login.status(), 'Local admin login').toBe(200)
  expect((await login.json()).user.admin).toBe(true)

  const account = {
    name: 'Игрок',
    email: 'e2e-profile-' + randomUUID() + '@example.test',
    password: randomUUID(),
  }
  const newName = 'Игрок ' + randomUUID().slice(0, 8)
  const newPassword = randomUUID()
  const profile = button(page, 'Мой профиль')
  const dialog = page.getByRole('dialog')
  const save = button(dialog, 'Сохранить')
  const field = (name: string) => dialog.getByLabel(name, { exact: true })
  const other = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
  let createdId: string | undefined
  try {
    const registration = await page.request.post('/api/register', { data: account, maxRedirects: 0 })
    expect(registration.status()).toBe(200)
    const { user }: Api['POST /api/register'] = await registration.json()
    expect(user.admin).toBe(false)
    expect(user.email).toBe(account.email)
    createdId = user.id
    const secondLogin = await other.request.post('/api/login', {
      data: { email: account.email, password: account.password },
      maxRedirects: 0,
    })
    expect(secondLogin.status()).toBe(200)

    await page.goto('/')
    await profile.click()
    await button(dialog, 'Изменить имя').click()
    await expect(field('Имя')).toHaveValue(account.name)
    await field('Имя').fill(newName)
    await save.click()
    await expect(dialog.getByRole('status')).toHaveText('Имя сохранено')
    await expect(dialog.getByText(newName, { exact: true })).toBeVisible()
    expect((await (await other.request.get('/api/me')).json()).user.name).toBe(newName)

    await button(dialog, 'Сменить пароль').click()
    await expect(dialog).toContainText('на других устройствах')
    await field('Текущий пароль').fill(randomUUID())
    await field('Новый пароль').fill(newPassword)
    await field('Повторите новый пароль').fill(randomUUID())
    await save.click()
    await expect(dialog.getByRole('alert')).toHaveText('Новые пароли не совпадают.')
    await field('Повторите новый пароль').fill(newPassword)
    await save.click()
    await expect(dialog.getByRole('alert')).toHaveText('Неверный текущий пароль')
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await field('Текущий пароль').fill(account.password)
    await save.click()
    await expect(dialog.getByRole('status')).toHaveText('Пароль изменён')
    expect((await (await other.request.get('/api/me')).json()).user).toBeNull()
    expect((await (await page.request.get('/api/me')).json()).user.id).toBe(createdId)

    await button(dialog, 'Выйти из аккаунта').click()
    await button(page, 'Войти').click()
    await field('Email').fill(account.email)
    await field('Пароль').fill(account.password)
    await button(dialog, 'Войти').click()
    await expect(dialog.getByRole('alert')).toHaveText('Неверная почта или пароль')
    await field('Пароль').fill(newPassword)
    await button(dialog, 'Войти').click()
    await profile.click()
    await expect(dialog.getByText(newName, { exact: true })).toBeVisible()
    await expect(dialog.getByText(account.email, { exact: true })).toBeVisible()
  } finally {
    if (createdId) {
      const cleanup = await request.delete('/api/admin/users/' + createdId, { maxRedirects: 0 })
      expect.soft(cleanup.status(), 'Remove this run’s test player').toBe(200)
    }
    await request.post('/api/logout', { data: {}, maxRedirects: 0 })
    await other.close()
  }
})
