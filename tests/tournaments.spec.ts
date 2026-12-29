import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import type { Api, Room } from '../shared/api'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })
const button = (area: Page | Locator, name: string) => area.getByRole('button', { name, exact: true })

async function checkLayout(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  const width = await page.evaluate(() => document.documentElement.scrollWidth)
  expect(width).toBeLessThanOrEqual(page.viewportSize()!.width)
}

async function tap(control: Locator) {
  await control.scrollIntoViewIfNeeded()
  await expect(control).toBeInViewport({ ratio: 0.99 })
  await control.tap()
}

async function adminLogin(request: APIRequestContext, baseURL?: string) {
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname))
    throw Error('Only run against a local server')
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env
  if (!email || !password) throw Error('Local administrator credentials required for cleanup')
  const login = await request.post('/api/login', { data: { email, password }, maxRedirects: 0 })
  expect(login.ok()).toBe(true)
}

async function register(client: APIRequestContext, name: string) {
  const registration = await client.post('/api/register', {
    data: { name, email: randomUUID() + '@example.test', password: randomUUID() },
    maxRedirects: 0,
  })
  expect(registration.ok()).toBe(true)
  const { user }: Api['POST /api/register'] = await registration.json()
  return user.id
}

test('a four-player tournament from mobile invitation through spectating to the final', async ({
  browser,
  request,
  playwright,
  baseURL,
}) => {
  await adminLogin(request, baseURL)

  const host = await browser.newPage({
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
  const third = await playwright.request.newContext({ baseURL })
  const fourth = await playwright.request.newContext({ baseURL })
  const errors: string[] = []
  for (const page of [host, phone]) page.on('pageerror', (e) => errors.push(e.message))
  const players = new Map<string, APIRequestContext>()
  const suffix = randomUUID().slice(0, 6)
  const title = 'Открытый кубок по четырём в ряд ' + suffix
  const champion = 'Анна ' + suffix

  async function player(client: APIRequestContext, name: string) {
    const id = await register(client, name)
    players.set(id, client)
    return id
  }
  async function move(room: Room, cell: number) {
    const id = room.turn === room.hostColor ? room.host.id : room.guest!.id
    const response = await players.get(id)!.post('/api/rooms/' + room.code + '/move', {
      data: { cell, moves: room.moves, round: room.round },
    })
    expect(response.ok()).toBe(true)
    return (await response.json()).room as Room
  }
  try {
    const owner = await player(host.request, 'Дмитрий ' + suffix)
    const guest = await player(phone.request, champion)
    await player(third, 'Екатерина ' + suffix)
    await player(fourth, 'ДлинноеИмяИгрока' + suffix)

    const code =
      await test.step('create on desktop and join from a narrow phone using a link', async () => {
        await host.addInitScript(() => {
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
        await host.goto('/')
        await button(host, 'Турниры').click()
        await host.getByLabel('Название турнира').fill(title)
        const creation = host.waitForResponse(
          (r) => r.url().endsWith('/api/tournaments') && r.request().method() === 'POST',
        )
        await button(host, 'Создать турнир').click()
        const { tournament }: Api['POST /api/tournaments'] = await (await creation).json()
        expect(tournament).toMatchObject({ name: title, size: 4, count: 1, mode: 'blitz', seconds: 180 })
        await expect(host).toHaveURL(new RegExp('tournament=' + tournament.code))
        await expect(host.getByRole('heading', { name: title })).toBeVisible()
        await checkLayout(host)
        await button(host, 'Ссылка').click()
        await expect(button(host, 'Скопировано')).toBeVisible()
        const link = await host.evaluate(() => navigator.clipboard.readText())
        expect(link).toBe(new URL('/?tournament=' + tournament.code, baseURL).href)
        await phone.goto(link)
        await expect(phone.getByRole('heading', { name: title })).toBeVisible()
        const join = button(phone, 'Присоединиться')
        await expect(join).toBeVisible()
        await checkLayout(phone)
        await tap(join)
        await expect(join).toBeHidden()
        await phone.reload()
        await expect(phone.getByRole('heading', { name: title })).toBeVisible()
        await expect(phone.getByText('Вы в списке участников')).toBeVisible()
        await expect(join).toBeHidden()
        return tournament.code
      })

    // Pairings are random. The phone player always wins their semifinal and the
    // desktop player resigns in whichever pair they were assigned to.
    const path = '/api/tournaments/' + code
    const [first, second] =
      await test.step('a full bracket starts both games automatically', async () => {
        for (const player of [third, fourth]) {
          expect((await player.post(path + '/join', { data: {} })).ok()).toBe(true)
        }
        for (const page of [host, phone]) {
          await page.bringToFront()
          await expect(button(page, 'Сдаться')).toBeVisible()
          await expect(button(page, 'Сдаться')).toBeInViewport({ ratio: 1 })
          await expect(page.getByRole('timer', { name: 'Время белых' })).toBeInViewport({ ratio: 1 })
        }
        const { tournament }: Api['GET /api/tournaments/:code'] = await (
          await phone.request.get(path)
        ).json()
        const pairs = tournament.matches.filter((m) => m.status === 'playing')
        expect(pairs).toHaveLength(2)
        const rooms: Room[] = await Promise.all(
          pairs.map(
            async (m) =>
              (await (await phone.request.get('/api/rooms/' + m.room + '/watch')).json()).room,
          ),
        )
        const own = rooms.find((r) => r.host.id === guest || r.guest?.id === guest)!
        return [own, rooms.find((r) => r.code !== own.code)!]
      })

    async function semifinal(room: Room) {
      if (room.host.id === owner || room.guest!.id === owner) {
        await host.bringToFront()
        await button(host, 'Сдаться').click()
        await button(host.getByRole('dialog'), 'Сдаться').click()
        await expect(button(host, 'К сетке турнира')).toBeVisible()
      } else {
        const loser = room.host.id === guest ? room.guest!.id : room.host.id
        const leave = await players.get(loser)!.post('/api/rooms/' + room.code + '/leave', {
          data: { status: 'playing', round: room.round },
        })
        expect(leave.ok()).toBe(true)
      }
    }

    await test.step('a winner waiting for the next opponent can watch the other semifinal', async () => {
      await semifinal(first)
      await phone.bringToFront()
      await expect(phone.getByRole('heading', { name: 'Вы победили!' })).toBeVisible()
      await expect(button(phone, 'Предложить реванш')).toHaveCount(0)
      await tap(button(phone, 'К сетке турнира'))
      const watch = phone.getByRole('button', { name: /Смотреть/ })
      await expect(watch).toBeVisible()
      const stages = phone.getByRole('group', { name: 'Раунд' })
      await tap(stages.getByRole('button', { name: /^Финал/ }))
      await expect(watch).toBeHidden()
      await expect(phone.getByText('Ждём игроков')).toBeVisible()
      await tap(stages.getByRole('button', { name: /^Полуфинал/ }))
      await tap(phone.getByRole('button', { name: /Идут сейчас/ }))
      await expect(phone.getByRole('region', { name: 'Текущие встречи' })).toBeVisible()
      await expect(stages).toBeHidden()
      await tap(button(phone, 'Вся сетка'))
      await checkLayout(phone)
      await tap(watch)
      await expect(phone.getByText('Режим наблюдателя')).toBeVisible()
      await expect(phone.getByRole('button', { name: /Сдаться|Чат партии/ })).toHaveCount(0)
      await expect(button(phone, 'К сетке турнира')).toBeInViewport({ ratio: 1 })
      await move(second, 12)
      await expect(phone.getByText('Ход 2', { exact: true })).toBeVisible()
    })

    await test.step('switch from watching to playing automatically, let an eliminated player watch', async () => {
      await semifinal(second)
      await phone.bringToFront()
      await expect(button(phone, 'Сдаться')).toBeVisible()
      await expect(phone.getByText('Режим наблюдателя')).toHaveCount(0)
      await expect(phone.getByText('Ход 1', { exact: true })).toBeVisible()
      await host.bringToFront()
      await button(host, 'К сетке турнира').click()
      await host.getByRole('button', { name: /Смотреть/ }).click()
      await expect(host.getByText('Режим наблюдателя')).toBeVisible()
      await expect(host.getByRole('button', { name: /Сдаться|Чат партии/ })).toHaveCount(0)
    })

    await test.step('finish by a line and display the champion on both screens', async () => {
      const { room }: Api['GET /api/me'] = await (await phone.request.get('/api/me')).json()
      expect(room?.tournament).toBe(code)
      expect([first.code, second.code]).not.toContain(room!.code)
      let final = room!
      const white = final.hostColor === 'white' ? final.host.id : final.guest!.id
      const cells = white === guest ? [0, 5, 1, 6, 2, 7, 3] : [5, 0, 6, 1, 7, 2, 10, 3]
      for (const cell of cells) final = await move(final, cell)
      expect(final.reason).toBe('line')
      await expect(phone.getByRole('heading', { name: 'Вы победили!' })).toBeVisible()
      for (const page of [phone, host]) {
        await page.bringToFront()
        await button(page, 'К сетке турнира').click()
        await expect(page.getByText('Победитель турнира')).toBeVisible()
        await expect(page.getByRole('heading', { name: champion })).toBeVisible()
        await checkLayout(page)
      }
      const { tournament }: Api['GET /api/tournaments/:code'] = await (await request.get(path)).json()
      expect(tournament).toMatchObject({ champion, status: 'finished' })
    })
    expect(errors).toEqual([])
  } finally {
    await Promise.all([host.close(), phone.close(), third.dispose(), fourth.dispose()])
    for (const id of players.keys())
      expect.soft((await request.delete('/api/admin/users/' + id)).ok()).toBe(true)
    await request.post('/api/logout', { data: {} })
  }
})

test('create a seven-seat tournament by touch, find by code and confirm cancellation', async ({
  browser,
  baseURL,
  request,
}) => {
  await adminLogin(request, baseURL)
  const page = await browser.newPage({
    baseURL,
    viewport: { width: 320, height: 568 },
    hasTouch: true,
    isMobile: true,
    reducedMotion: 'reduce',
  })
  const owner = await register(page.request, 'Организатор')
  try {
    await page.goto('/')
    await tap(button(page, 'Турниры'))
    await tap(button(page, 'Создать'))
    await page.getByLabel('Название турнира').fill('Кубок выходного дня')
    await tap(button(page, '16'))
    await expect(button(page, 'На одного больше')).toBeDisabled()
    await tap(button(page, '8'))
    await tap(button(page, 'На одного меньше'))
    await expect(page.getByLabel('Количество игроков')).toHaveText('7')
    await tap(button(page, 'На ход'))
    await tap(button(page, '60 сек'))
    await checkLayout(page)
    await page.setViewportSize({ width: 720, height: 720 })
    await expect(button(page, '60 сек')).toHaveAttribute('aria-pressed', 'true')
    await checkLayout(page)
    await tap(button(page, 'Создать турнир'))
    await expect(page.getByText('1 из 7', { exact: true })).toBeVisible()
    await expect(page.getByText(/60 сек на ход/)).toBeVisible()
    await tap(page.getByText('Схема турнира', { exact: true }))
    await expect(page.getByText('Без игры', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: /Смотреть/ })).toHaveCount(0)
    await checkLayout(page)
    const code = new URL(page.url()).searchParams.get('tournament')!
    await tap(button(page, 'Все турниры'))
    await page.getByLabel('Код турнира').fill(code.toLowerCase())
    await tap(button(page, 'Найти по коду'))
    await expect(page.getByRole('heading', { name: 'Кубок выходного дня' })).toBeVisible()
    await page.setViewportSize({ width: 320, height: 568 })
    const cancel = button(page, 'Отменить турнир')
    await tap(cancel)
    await tap(button(page, 'Остаться'))
    await tap(cancel)
    await checkLayout(page)
    await tap(cancel)
    await expect(page.getByRole('heading', { name: 'Турнир отменён' })).toBeVisible()
  } finally {
    await page.close()
    expect.soft((await request.delete('/api/admin/users/' + owner)).ok()).toBe(true)
    await request.post('/api/logout', { data: {} })
  }
})
