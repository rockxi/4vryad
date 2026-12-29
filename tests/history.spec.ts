import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import type { Api, Room } from '../shared/api'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

const button = (area: Page | Locator, name: string) => area.getByRole('button', { name, exact: true })

async function checkLayout(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  const widths = await page
    .getByRole('dialog')
    .evaluate((d) => [
      document.documentElement.scrollWidth - window.innerWidth,
      d.scrollWidth - d.clientWidth,
    ])
  expect(Math.max(...widths)).toBeLessThanOrEqual(1)
}

async function room(client: APIRequestContext, path: string, data: object = {}) {
  const response = await client.post('/api/rooms' + path, { data })
  expect(response.ok(), path).toBe(true)
  return (await response.json()).room as Room
}

test('participants and visitors can browse permitted replays and tournament history', async ({
  browser,
  request,
  playwright,
  baseURL,
}) => {
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname))
    throw Error('Only run against a local server')
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env
  if (!email || !password) throw Error('Local administrator credentials required for cleanup')
  const login = await request.post('/api/login', { data: { email, password }, maxRedirects: 0 })
  expect(login.ok()).toBe(true)

  const owner = await browser.newPage({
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
  const errors: string[] = []
  for (const page of [owner, phone]) page.on('pageerror', (e) => errors.push(e.message))
  const first = owner.request
  const second = await playwright.request.newContext({ baseURL })
  const ids: string[] = []
  const suffix = randomUUID().slice(0, 6)
  const player = 'Александра ' + suffix
  const rival = 'ДлинноеИмяИгрока' + suffix
  async function register(client: APIRequestContext, name: string) {
    const response = await client.post('/api/register', {
      data: { name, email: randomUUID() + '@example.test', password: randomUUID() },
      maxRedirects: 0,
    })
    expect(response.ok()).toBe(true)
    const { user }: Api['POST /api/register'] = await response.json()
    ids.push(user.id)
    return user.id
  }

  try {
    const id = await register(first, player)
    const opponent = await register(second, rival)
    const profile = '/?player=' + id
    const { code } = await room(first, '', { hostColor: 'white', isPrivate: false })
    const path = '/' + code
    await room(second, path + '/join')
    for (const [moves, cell] of [0, 5, 1, 6, 2, 7, 3].entries())
      await room(moves % 2 ? second : first, path + '/move', { cell, moves, round: 1 })
    const offer = await room(first, path + '/rematch', { action: 'offer', round: 1 })
    await room(second, path + '/rematch', { action: 'accept', round: 1, offerId: offer.rematch!.id })
    await room(first, path + '/leave', { round: 2 })
    const closed = await room(first, '', { hostColor: 'white', isPrivate: true })
    await room(second, '/' + closed.code + '/join')
    await room(second, '/' + closed.code + '/leave', { round: 1 })

    const privateLink = profile + '&game=' + closed.code + '.1'
    const publicLink = profile + '&game=' + code + '.1'
    const desk = owner.getByRole('dialog')
    const mobile = phone.getByRole('dialog')

    await test.step('owner opens a private game, visitor cannot see it even by direct URL', async () => {
      await owner.goto('/')
      await button(owner, 'Мой профиль').click()
      await button(desk, 'История партий и турниров').click()
      await expect(owner).toHaveURL(profile)
      await expect(desk.getByRole('heading', { name: player })).toBeVisible()
      await expect(button(desk, 'Партии 3')).toBeVisible()
      await checkLayout(owner)
      await desk
        .getByRole('button', { name: /^Посмотреть партию/ })
        .filter({ has: owner.getByLabel('Закрытая партия') })
        .click()
      await expect(desk.getByText('Только для участников')).toBeVisible()
      await expect(owner).toHaveURL(profile)
      await expect(desk.getByText('Соперник сдался')).toBeVisible()
      await expect(desk.getByText('Без ходов')).toBeVisible()
      await expect(button(desk, 'Ссылка на партию')).toHaveCount(0)
      await expect(desk.getByRole('slider')).toHaveCount(0)
      await checkLayout(owner)
      await phone.goto(privateLink)
      await expect(mobile.getByRole('alert')).toContainText('Эта партия недоступна для просмотра')
      await expect(mobile.getByLabel('Повтор партии')).toHaveCount(0)
      await button(mobile, 'Назад').tap()
      await expect(phone).toHaveURL(profile)
      await expect(button(mobile, 'Партии 2')).toBeVisible()
      await expect(mobile.getByLabel('Закрытая партия')).toHaveCount(0)
      await expect(
        mobile.getByRole('button', { name: /Посмотреть партию с .+, Поражение/ }),
      ).toContainText('№ 2')
      await checkLayout(phone)
    })

    await test.step('archived round on touch screens, changing view, replaying the win and navigating between profiles', async () => {
      await mobile.getByRole('button', { name: /Посмотреть партию с .+, Победа/ }).tap()
      const stage = mobile.getByRole('region', { name: 'Повтор партии' })
      await expect(stage.locator('canvas')).toBeVisible()
      await expect(stage).toContainText('Белые · D1 · уровень 1')
      await expect(mobile).toContainText('Победа · +16 Elo')
      await checkLayout(phone)
      await button(stage, 'Вид сверху').tap()
      await button(stage, 'Вид в 3D').tap()
      await button(stage, 'Предыдущий ход').tap()
      await expect(stage).toContainText('Перед последним ходом')
      await expect(stage).toContainText('Чёрные · C2 · уровень 1')
      await button(stage, 'Следующий ход').tap()
      await expect(button(stage, 'Следующий ход')).toBeDisabled()
      await button(stage, 'Последний ход').tap()
      await expect(stage).toContainText('Ход 6 из 7')
      await expect(stage).toContainText('Четыре в ряд')
      for (const [width, height] of [
        [390, 844],
        [720, 720],
      ]) {
        await phone.setViewportSize({ width, height })
        await checkLayout(phone)
      }
      await button(mobile, 'Профиль игрока ' + rival).tap()
      await expect(phone).toHaveURL('/?player=' + opponent)
      await expect(mobile.getByRole('heading', { name: rival })).toBeVisible()
      await button(mobile, 'Назад').tap()
      await expect(phone).toHaveURL(publicLink)
      await expect(stage).toContainText('Ход 7 из 7')
    })

    await test.step('shareable replay supports full playback, pause, seeking and resume', async () => {
      await owner.clock.install()
      await owner.addInitScript(() => {
        let link = ''
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: async (text: string) => {
              link = text
            },
            readText: async () => link,
          },
        })
      })
      await owner.goto(publicLink)
      const stage = desk.getByRole('region', { name: 'Повтор партии' })
      const slider = stage.getByRole('slider', { name: 'Номер хода' })
      await button(desk, 'Ссылка на партию').click()
      await expect(owner).toHaveURL(publicLink)
      await expect(button(desk, 'Скопировано')).toBeVisible()
      expect(await owner.evaluate(() => navigator.clipboard.readText())).toBe(
        new URL(publicLink, baseURL).href,
      )
      await expect(slider).toHaveValue('7')
      await checkLayout(owner)
      await slider.press('Home')
      await expect(stage).toContainText('Начальная позиция')
      await expect(button(stage, 'Предыдущий ход')).toBeDisabled()
      await slider.press('ArrowRight')
      await expect(stage).toContainText('Белые · A1 · уровень 1')
      await slider.press('End')
      await button(stage, 'Смотреть с начала').click()
      await expect(slider).toHaveValue(/^[1-6]$/)
      await button(stage, 'Пауза').click()
      await expect(button(stage, 'Продолжить повтор')).toBeVisible()
      const paused = await slider.inputValue()
      await owner.clock.fastForward(2000)
      await expect(slider).toHaveValue(paused)
      await expect(stage).toContainText('Ход ' + paused + ' из 7')
      await button(stage, 'Продолжить повтор').click()
      await expect(slider).toHaveValue('7')
      await expect(button(stage, 'Смотреть с начала')).toBeVisible()
      await expect(stage).toContainText('Четыре в ряд')
    })

    await test.step('an older board can repeat its final move without inventing the earlier moves', async () => {
      await owner.route('**/api/players/' + id + '/games/' + code + '/1', async (route) => {
        const response = await route.fetch()
        const stored = await response.json()
        stored.game.moveLog = null
        await route.fulfill({ response, json: stored })
      })
      await owner.reload()
      const stage = desk.getByRole('region', { name: 'Повтор партии' })
      await expect(stage).toContainText('Для этой партии сохранился только последний ход.')
      await expect(stage.getByRole('slider')).toHaveAttribute('min', '6')
      await button(stage, 'Предыдущий ход').click()
      await expect(button(stage, 'Предыдущий ход')).toBeDisabled()
      await expect(stage).toContainText('Перед последним ходом')
      await button(stage, 'Следующий ход').click()
      await expect(button(stage, 'Повторить последний ход')).toBeVisible()
      await expect(stage).toContainText('Четыре в ряд')
      await checkLayout(owner)
    })

    await test.step('open the bracket through the tournament history of another player', async () => {
      const name = 'Кубок чемпионов ' + suffix
      const response = await first.post('/api/tournaments', {
        data: { name, size: 4, mode: 'blitz', seconds: 180, format: 'places' },
      })
      expect(response.ok()).toBe(true)
      const { tournament }: Api['POST /api/tournaments'] = await response.json()
      try {
        await button(mobile, 'Назад').tap()
        await expect(
          mobile.getByRole('button', { name: /Посмотреть партию с .+, Победа/ }),
        ).toBeInViewport()
        await button(mobile, 'Турниры 1').tap()
        const cup = mobile.getByRole('button', { name: new RegExp(name) })
        await expect(cup).toContainText('За все места · Организатор')
        await checkLayout(phone)
        await cup.tap()
        await expect(phone).toHaveURL('/?tournament=' + tournament.code)
        await expect(phone.getByRole('heading', { name })).toBeVisible()
      } finally {
        expect
          .soft((await first.post('/api/tournaments/' + tournament.code + '/cancel', { data: {} })).ok())
          .toBe(true)
      }
    })
    expect(errors).toEqual([])
  } finally {
    await owner.close()
    await phone.close()
    await second.dispose()
    for (const id of ids) expect.soft((await request.delete('/api/admin/users/' + id)).ok()).toBe(true)
    await request.post('/api/logout', { data: {} })
  }
})
