import { randomUUID } from 'node:crypto'
import { expect, test, type Page, type Locator } from '@playwright/test'
import type { Api } from '../shared/api.ts'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

const button = (area: Page | Locator, name: string) => area.getByRole('button', { name, exact: true })
const logo = (page: Page) => page.getByRole('button', { name: /На главную/i })
const white = (page: Page) => page.getByRole('timer', { name: 'Время белых' })
const black = (page: Page) => page.getByRole('timer', { name: 'Время чёрных' })

async function openRoom(host: Page, mode: 'Блиц' | 'Ограничение по времени', limit: string) {
  await expect(button(host, 'Онлайн')).toHaveAttribute('aria-pressed', 'true')
  await button(host, 'Белые').click()
  await button(host, 'По коду').click()
  await host.getByRole('button', { name: /^Режим игры/ }).click()
  const picker = host.getByRole('dialog')
  await button(picker, mode).click()
  await button(picker, limit).click()
  await button(picker, 'Применить').click()
  await button(host, 'Создать комнату').click()
  await expect(host.getByRole('heading', { name: 'Ждём соперника' })).toBeVisible()
  return (await host.getByRole('button', { name: /^Скопировать код/ }).innerText()).trim()
}

async function join(guest: Page, code: string, hostName: string, label: string) {
  await expect(button(guest, 'Онлайн')).toHaveAttribute('aria-pressed', 'true')
  await button(guest, 'Найти комнату или ввести код').click()
  const dialog = guest.getByRole('dialog')
  await dialog.getByLabel('Код комнаты').fill(code.toLowerCase())
  const preview = dialog.getByRole('status')
  await expect(preview).toContainText(hostName)
  await expect(preview).toContainText(label)
  await button(dialog, 'Войти').click()
  await expect(guest.getByText(label, { exact: true })).toBeVisible()
  await expect(logo(guest)).toBeDisabled()
}

test('private timed rooms settle unattended, report Elo on reconnect, and support blitz with independent clocks', async ({
  browser,
  baseURL,
  request,
}) => {
  if (!baseURL || !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(baseURL)) {
    throw new Error('This test creates temporary accounts only on a local server')
  }
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env
  if (!email || !password) throw new Error('Set local admin credentials for test account cleanup')
  const login = await request.post('/api/login', { data: { email, password }, maxRedirects: 0 })
  expect(login.status()).toBe(200)
  const players: string[] = []
  const desktop = await browser.newContext({
    baseURL,
    viewport: { width: 1280, height: 800 },
    reducedMotion: 'reduce',
  })
  const mobile = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    reducedMotion: 'reduce',
  })
  try {
    const host = await desktop.newPage(),
      guest = await mobile.newPage()
    const errors: string[] = []
    const suffix = randomUUID().slice(0, 10)
    const name = 'ClockHost' + suffix
    for (const page of [host, guest]) {
      page.on('pageerror', (e) => errors.push(e.message))
      const username = page === host ? name : 'ClockGuest' + suffix
      const address = username.toLowerCase() + '@example.test'
      const registered = await page.request.post('/api/register', {
        data: { email: address, name: username, password: randomUUID() },
        maxRedirects: 0,
      })
      expect(registered.status()).toBe(200)
      const { user }: Api['POST /api/register'] = await registered.json()
      expect(user.email).toBe(address)
      expect(user.admin).toBe(false)
      players.push(user.id)
      await page.goto('/')
      await expect(button(page, 'Мой профиль')).toBeVisible()
    }

    await test.step('logo cancels a waiting room and returns to the default lobby', async () => {
      const code = await openRoom(host, 'Блиц', '3 мин')
      await logo(host).click()
      await expect(button(host, 'Онлайн')).toHaveAttribute('aria-pressed', 'true')
      await expect(button(host, 'Создать комнату')).toBeVisible()
      expect((await guest.request.get('/api/rooms/' + code + '/preview')).status()).toBe(404)
    })

    await test.step('preview the time per move, join, place a chip and switch the timer', async () => {
      const code = await openRoom(host, 'Ограничение по времени', '15 сек')
      await button(host, 'Оформление').click()
      await join(guest, code, name, 'На время · 15 сек на ход')
      await expect(logo(host)).toBeDisabled()
      await expect(white(host)).toHaveAttribute('data-active', 'true')
      await expect(black(host)).toHaveText('00:15')
      await host.locator('canvas.board-scene').click()
      await expect(guest.getByText('Ход 2', { exact: true })).toBeVisible()
      await expect(black(guest)).toHaveAttribute('data-active', 'true')
      await expect(white(guest)).toHaveText('00:15')
    })

    await test.step('both pages leave and the server alone must end the game', async () => {
      await Promise.all([host.goto('about:blank'), guest.goto('about:blank')])
      // No /me or room fetches until after Elo is paid. Only the background
      // job can adjudicate this game while both participants are disconnected.
      await expect
        .poll(
          async () => {
            const results = await request.get('/api/admin/users', {
              params: { q: name },
              maxRedirects: 0,
            })
            const { users }: Api['GET /api/admin/users'] = await results.json()
            return users.find((u) => u.id === players[0])?.rating
          },
          { intervals: [1000], timeout: 24000 },
        )
        .toBe(1216)
      await Promise.all([host.goto('/'), guest.goto('/')])
      await expect(host.getByRole('heading', { name: 'Вы победили!' })).toBeVisible()
      await expect(guest.getByRole('heading', { name: 'Вы проиграли' })).toBeVisible()
      await expect(host.getByText('У соперника закончилось время.')).toBeVisible()
      await expect(guest.getByText('У вас закончилось время.')).toBeVisible()
      await expect(host.getByText('+16 Elo', { exact: true })).toBeVisible()
      await expect(guest.getByText('-16 Elo', { exact: true })).toBeVisible()
      for (const page of [host, guest]) {
        await expect(black(page)).toHaveText('00:00')
        await expect(page.getByText('1184 Elo', { exact: true })).toBeVisible()
        await expect(page.getByText('1216 Elo', { exact: true })).toBeVisible()
        await logo(page).click()
        await expect(button(page, 'Онлайн')).toHaveAttribute('aria-pressed', 'true')
        await expect(button(page, 'Создать комнату')).toBeVisible()
      }
    })

    await test.step('blitz spends only the active player’s time and survives a reload', async () => {
      const code = await openRoom(host, 'Блиц', '1 мин')
      await join(guest, code, name, 'Блиц · 1 мин на игрока')
      await expect(white(host)).toHaveText(/^00:5\d$/)
      await expect(black(host)).toHaveText('01:00')
      await host.locator('canvas.board-scene').click()
      await expect(black(guest)).toHaveAttribute('data-active', 'true')
      const frozen = await white(guest).innerText()
      expect(frozen).toMatch(/^00:5\d$/)
      await guest.reload()
      await expect(black(guest)).toHaveText(/^00:5\d$/)
      await expect(white(guest)).toHaveText(frozen)
      await guest.locator('canvas.board-scene').tap()
      await expect(host.getByText('Ход 3', { exact: true })).toBeVisible()
      await expect(white(host)).toHaveAttribute('data-active', 'true')
      await expect(black(host)).toHaveText(/^00:5\d$/)
      await button(host, 'Сдаться').click()
      await button(host.getByRole('dialog'), 'Сдаться').click()
      await expect(guest.getByText('Соперник сдался.')).toBeVisible()
    })
    expect(errors).toEqual([])
  } finally {
    await Promise.all([desktop.close(), mobile.close()])
    for (const id of players) {
      const cleanup = await request.delete('/api/admin/users/' + id, { maxRedirects: 0 })
      expect.soft(cleanup.status(), 'Remove temporary test player').toBe(200)
    }
    await request.post('/api/logout', { data: {}, maxRedirects: 0 })
  }
})
