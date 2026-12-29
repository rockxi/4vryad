import { randomUUID } from 'node:crypto'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Room, Tournament } from '../shared/api'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

const button = (area: Page | Locator, name: string) => area.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog')
const header = (page: Page) => button(page.locator('header'), 'Друзья')

async function checkWidth(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  const width = await page.evaluate(() => {
    const modal = document.querySelector('[role=dialog]')
    return Math.max(
      document.documentElement.scrollWidth - innerWidth,
      modal ? modal.scrollWidth - modal.clientWidth : 0,
    )
  })
  expect(width).toBeLessThanOrEqual(1)
}

async function inbox(page: Page) {
  await page.bringToFront()
  await header(page).click()
  await button(dialog(page), 'Заявки').click()
}

test('players find one another, accept a friend request, decline a rated challenge and play a casual game', async ({
  browser,
  request,
  baseURL,
}) => {
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname))
    throw Error('Only run against a local game')
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env
  if (!email || !password) throw Error('Set local admin credentials for cleanup')
  const login = await request.post('/api/login', { data: { email, password }, maxRedirects: 0 })
  expect(login.ok()).toBe(true)

  const desktop = await browser.newPage({
    baseURL,
    viewport: { width: 1366, height: 768 },
    reducedMotion: 'reduce',
  })
  const phone = await browser.newPage({
    baseURL,
    viewport: { width: 320, height: 568 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  })
  const players: string[] = []
  const errors: string[] = []
  const suffix = randomUUID().slice(0, 6)
  const names = ['Александр ' + suffix, 'ОченьДлинноеИмя ' + suffix]
  for (const page of [desktop, phone]) page.on('pageerror', (e) => errors.push(e.message))
  try {
    for (const [i, page] of [desktop, phone].entries()) {
      const response = await page.request.post('/api/register', {
        data: { name: names[i], email: randomUUID() + '@example.test', password: randomUUID() },
        maxRedirects: 0,
      })
      expect(response.ok()).toBe(true)
      players.push((await response.json()).user.id)
    }
    const desk = dialog(desktop)
    const mobile = dialog(phone)

    await test.step('a search result allows sending a request, the recipient can approve it on a narrow screen', async () => {
      await Promise.all([desktop.goto('/'), phone.goto('/')])
      await desktop.bringToFront()
      await header(desktop).click()
      await button(desk, 'Найти').click()
      await desk.getByLabel('Найти игрока').fill(suffix)
      await expect(desk).toContainText(names[1])
      await button(desk, 'В друзья').click()
      await expect(button(desk, 'Отозвать заявку')).toBeVisible()
      await checkWidth(desktop)
      await button(desk, 'Закрыть').click()
      await phone.bringToFront()
      await phone.goto('/?tg=1&friends=requests')
      await expect(button(mobile, 'Заявки')).toHaveAttribute('aria-pressed', 'true')
      await expect(phone).not.toHaveURL(/friends=requests/)
      await expect(mobile).toContainText(names[0])
      await checkWidth(phone)
      await button(mobile, 'Принять').tap()
      await button(mobile, 'Друзья').tap()
      await expect(button(mobile, 'Вызвать на бой')).toBeVisible()
      await checkWidth(phone)
      await button(mobile, 'Закрыть').tap()
      await phone.goto('/?tg=1&chat=global')
      await expect(phone.locator('.chat-panel')).toBeVisible()
      await expect(phone).not.toHaveURL(/chat=global/)
      await phone.reload()
      await expect(header(phone)).toBeVisible()
      await expect(phone.locator('.chat-panel')).toHaveCount(0)
    })

    await test.step('a public challenge from a profile discloses the rating decision and can be declined', async () => {
      await desktop.bringToFront()
      await desktop.goto('/?player=' + players[1])
      await button(desk, 'Вызвать на бой').click()
      await expect(button(desk, 'Без рейтинга')).toHaveAttribute('aria-pressed', 'true')
      await expect(button(desk, 'Закрытая')).toHaveAttribute('aria-pressed', 'true')
      await button(desk, 'Открытая').click()
      await button(desk, 'На рейтинг').click()
      await checkWidth(desktop)
      await button(desk, 'Отправить вызов').click()
      await expect(desktop.getByRole('heading', { name: 'Вызов отправлен' })).toBeVisible()
      await expect(button(desktop, 'Скопировать ссылку')).toBeVisible()
      await inbox(phone)
      await expect(button(mobile, 'Отклонить вызов')).toBeVisible()
      await expect(mobile).toContainText('На рейтинг')
      await expect(mobile).toContainText('Открытая комната')
      await checkWidth(phone)
      await button(mobile, 'Отклонить вызов').tap()
      await expect(button(mobile, 'Принять вызов')).toHaveCount(0)
      await desktop.bringToFront()
      await expect(desktop.getByRole('heading', { name: 'Новая игра' })).toBeVisible()
    })

    await test.step('play and finish a private casual game from the friend list without modifying Elo', async () => {
      await phone.bringToFront()
      await phone.reload()
      await header(phone).tap()
      await button(mobile, 'Вызвать на бой').tap()
      await expect(button(mobile, 'Без рейтинга')).toHaveAttribute('aria-pressed', 'true')
      await expect(button(mobile, 'Закрытая')).toHaveAttribute('aria-pressed', 'true')
      await checkWidth(phone)
      await button(mobile, 'Отправить вызов').tap()
      await expect(button(phone, 'Отозвать вызов')).toBeVisible()
      await checkWidth(phone)
      await phone.reload()
      await expect(button(phone, 'Отозвать вызов')).toBeVisible()
      await expect(button(phone, 'Скопировать ссылку')).toHaveCount(0)
      await inbox(desktop)
      await expect(button(desk, 'Принять вызов')).toBeVisible()
      await expect(desk).toContainText('Без рейтинга')
      await expect(desk).toContainText('Закрытая комната')
      await button(desk, 'Принять вызов').click()
      for (const page of [desktop, phone]) {
        await page.bringToFront()
        await expect(page.locator('.match')).toContainText('Без рейтинга')
        await checkWidth(page)
      }
      await button(phone, 'Сдаться').tap()
      await button(mobile, 'Сдаться').tap()
      for (const page of [phone, desktop]) {
        await page.bringToFront()
        await expect(page.locator('.match.finished .status')).toContainText('Без рейтинга')
        const me = await (await page.request.get('/api/me')).json()
        expect(me.user.rating).toBe(1200)
        expect(me.user.wins + me.user.losses).toBe(1)
        await button(page, 'Новая игра').click()
      }
    })

    await test.step('the rating switch is also available when creating ordinary rooms and tournaments', async () => {
      await phone.bringToFront()
      await phone.setViewportSize({ width: 720, height: 720 })
      await expect(button(phone, 'Онлайн')).toHaveAttribute('aria-pressed', 'true')
      await expect(button(phone, 'На рейтинг')).toHaveAttribute('aria-pressed', 'true')
      await button(phone, 'Без рейтинга').tap()
      const creating = phone.waitForResponse(
        (r) => r.request().method() === 'POST' && r.url().endsWith('/api/rooms'),
      )
      await button(phone, 'Создать комнату').tap()
      const room: Room = (await (await creating).json()).room
      expect(room.rated).toBe(false)
      await checkWidth(phone)
      await button(phone, 'Закрыть комнату').tap()

      await desktop.bringToFront()
      await button(desktop, 'Турниры').click()
      await desktop.getByLabel('Название турнира').fill('Турнир друзей ' + suffix)
      await expect(button(desktop, 'На рейтинг')).toHaveAttribute('aria-pressed', 'true')
      await button(desktop, 'Без рейтинга').click()
      const creation = desktop.waitForResponse(
        (r) => r.request().method() === 'POST' && r.url().endsWith('/api/tournaments'),
      )
      await button(desktop, 'Создать турнир').click()
      const cup: Tournament = (await (await creation).json()).tournament
      expect(cup.rated).toBe(false)
      await expect(desktop.getByRole('heading', { name: cup.name })).toBeVisible()
      await checkWidth(desktop)
      expect(
        (await desktop.request.post('/api/tournaments/' + cup.code + '/cancel', { data: {} })).ok(),
      ).toBe(true)
    })
    expect(errors).toEqual([])
  } finally {
    await Promise.all([desktop.close(), phone.close()])
    for (const id of players)
      expect.soft((await request.delete('/api/admin/users/' + id)).ok()).toBe(true)
    await request.post('/api/logout', { data: {} })
  }
})
