import { randomUUID } from 'node:crypto'
import { expect, test, type Page, type Locator } from '@playwright/test'
import type { Room } from '../shared/api'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })
const button = (area: Page | Locator, name: string) => area.getByRole('button', { name, exact: true })
const openChat = async (page: Page, name: string) => {
  await page.bringToFront()
  await button(page, name).click()
  const chat = page.getByRole('dialog', { name })
  await expect(chat).toBeVisible()
  return chat
}

test('public @mentions, private match messages and read-only spectators on phones and desktop', async ({
  browser,
  baseURL,
  request,
}) => {
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname))
    throw Error('localhost only')
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env
  if (!email || !password) throw Error('Missing credentials for local cleanup')
  const login = await request.post('/api/login', { data: { email, password }, maxRedirects: 0 })
  expect(login.ok()).toBe(true)
  const suffix = randomUUID().slice(0, 7)
  const players: string[] = []
  const errors: string[] = []
  const desktop = await browser.newContext({
    baseURL,
    viewport: { width: 1360, height: 850 },
    reducedMotion: 'reduce',
  })
  const mobile = await browser.newContext({
    baseURL,
    viewport: { width: 375, height: 740 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  })
  const square = await browser.newContext({
    baseURL,
    viewport: { width: 720, height: 720 },
    hasTouch: true,
    reducedMotion: 'reduce',
  })
  const host = await desktop.newPage()
  const guest = await mobile.newPage()
  const viewer = await square.newPage()
  const first = 'Анна ' + suffix
  const second = 'Борис ' + suffix
  let code = ''
  try {
    for (const page of [host, guest, viewer]) page.on('pageerror', (e) => errors.push(e.message))
    for (const [page, name] of [
      [host, first],
      [guest, second],
    ] as const) {
      const register = await page.request.post('/api/register', {
        data: { name, email: randomUUID() + '@example.test', password: randomUUID() },
        maxRedirects: 0,
      })
      expect(register.ok()).toBe(true)
      players.push((await register.json()).user.id)
    }
    await host.addInitScript(() => {
      let saved = ''
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text: string) => {
            saved = text
          },
          readText: async () => saved,
        },
      })
    })
    await Promise.all([host.goto('/'), guest.goto('/'), viewer.goto('/')])
    await test.step('guest reads the public chat, signed-in players tag by name and by touch', async () => {
      const anonymous = await openChat(viewer, 'Общий чат')
      await expect(anonymous.getByRole('textbox')).toHaveCount(0)
      await button(anonymous, 'Войти').click()
      await expect(viewer.getByLabel('Email')).toBeVisible()
      await button(viewer, 'Закрыть').click()
      await host.bringToFront()
      const chat = host.getByRole('complementary', { name: 'Общий чат' })
      await expect(chat).toBeVisible()
      await expect(host.locator('.chat-shade')).toHaveCount(0)
      await expect(chat.getByRole('textbox')).not.toBeFocused()
      const bounds = await chat.boundingBox()
      expect(bounds!.x).toBeGreaterThan(800)
      const table = await host.locator('.table').boundingBox()
      expect(bounds!.x).toBeGreaterThan(table!.x + table!.width)
      await button(chat, 'Свернуть чат').click()
      await expect(chat).toBeHidden()
      await button(host, 'Общий чат').click()
      await expect(chat).toBeVisible()
      const field = chat.getByLabel('Сообщение', { exact: true })
      await field.fill('@' + second.slice(0, 7))
      const person = chat.getByRole('option', { name: second })
      await expect(person).toBeVisible()
      await field.press('Enter')
      await expect(field).toHaveValue('@' + second + ' ')
      await field.pressSequentially('test')
      await button(chat, 'Отправить').click()
      await expect(chat.locator('mark').last()).toHaveText('@' + second)
      await button(chat, 'Свернуть чат').click()
      await guest.bringToFront()
      await expect(guest.locator('.chat-badge')).toHaveText('@', { timeout: 13000 })
      await guest.reload()
      await expect(guest.locator('.chat-badge')).toHaveText('@')
      const mobileChat = await openChat(guest, 'Общий чат')
      await expect(mobileChat.locator('[data-mentioned=true] .chat-text')).toContainText('test')
      const mobileField = mobileChat.getByLabel('Сообщение', { exact: true })
      await mobileField.fill('@' + first.slice(0, 6))
      await mobileChat.getByRole('option', { name: first }).tap()
      await expect(mobileField).toHaveValue('@' + first + ' ')
      await button(mobileChat, 'Отправить').tap()
      await expect(mobileChat.locator('mark').last()).toHaveText('@' + first)
      await button(mobileChat, 'Закрыть').tap()
    })

    await test.step('only public games in progress are discoverable, without joining a seat', async () => {
      const create = await host.request.post('/api/rooms', {
        data: { hostColor: 'black', isPrivate: false, mode: 'blitz', seconds: 300 },
      })
      code = ((await create.json()).room as Room).code
      const watch = '/api/rooms/' + code + '/watch'
      expect((await viewer.request.get(watch)).status()).toBe(404)
      expect((await guest.request.post('/api/rooms/' + code + '/join', { data: {} })).ok()).toBe(true)
      await Promise.all([host.reload(), guest.reload()])
      await expect(button(viewer, 'Онлайн')).toHaveAttribute('aria-pressed', 'true')
      await button(viewer, 'Смотреть').click()
      await viewer.getByRole('dialog').getByRole('button').filter({ hasText: first }).tap()
      await expect(viewer.getByText('Режим наблюдателя')).toBeVisible()
      await expect(viewer.getByRole('heading', { name: 'Ход белых' })).toBeVisible()
      await expect(viewer.locator('.player.active')).toContainText(second)
      await expect(viewer.getByRole('timer', { name: 'Время белых' })).toHaveAttribute(
        'data-active',
        'true',
      )
      await expect(viewer.getByRole('button', { name: /Сдаться|Чат партии/ })).toHaveCount(0)
      const board = viewer.locator('canvas.board-scene')
      await expect(board).toHaveAttribute('tabindex', '-1')
      await board.tap()
      await button(viewer, 'Вид сверху').tap()
      await expect(viewer).toHaveURL(new RegExp('watch=' + code))
      const state: Room = (await (await viewer.request.get(watch)).json()).room
      expect(state.moves).toBe(0)
      expect(JSON.stringify(state)).not.toMatch(/email|password|telegram|messages/i)
      await button(host, 'Скопировать ссылку для зрителей').click()
      expect(await host.evaluate(() => navigator.clipboard.readText())).toBe(viewer.url())
      await viewer.reload()
      await expect(viewer.getByText('Режим наблюдателя')).toBeVisible()
      for (const action of ['move', 'leave', 'chat']) {
        expect(
          (
            await viewer.request.post('/api/rooms/' + code + '/' + action, {
              data:
                action === 'chat' ? { text: 'test' } : action === 'move' ? { cell: 5, moves: 0 } : {},
            })
          ).status(),
        ).toBe(401)
        expect(
          (
            await request.post('/api/rooms/' + code + '/' + action, {
              data:
                action === 'chat' ? { text: 'test' } : action === 'move' ? { cell: 5, moves: 0 } : {},
            })
          ).status(),
        ).toBe(403)
      }
    })

    await test.step('chat stays between the players, the watcher follows the game until the result', async () => {
      const privateText = 'Привет, соперник! ' + suffix
      const party = await openChat(host, 'Чат партии')
      await expect(button(party, 'Приватный')).toHaveAttribute('aria-pressed', 'true')
      await expect(party.getByRole('log')).not.toContainText('@' + second)
      await expect(party.getByRole('timer')).toHaveAttribute('data-active', 'true')
      await expect(party.getByText('Ход соперника')).toBeVisible()
      await party.getByLabel('Сообщение', { exact: true }).fill(privateText)
      await button(party, 'Общий').click()
      await expect(button(party, 'Общий')).toHaveAttribute('aria-pressed', 'true')
      await expect(party.getByRole('timer')).toBeVisible()
      await expect(party.getByRole('log')).toContainText('@' + second)
      await expect(party.getByLabel('Сообщение', { exact: true })).toHaveValue('')
      const publicText = 'Всем привет ' + suffix
      await party.getByLabel('Сообщение', { exact: true }).fill(publicText)
      await button(party, 'Приватный').click()
      await expect(party.getByLabel('Сообщение', { exact: true })).toHaveValue(privateText)
      await button(party, 'Отправить').click()
      await expect(party.getByRole('log')).toContainText(privateText)
      await button(party, 'Общий').click()
      await expect(party.getByRole('log')).not.toContainText(privateText)
      await expect(party.getByLabel('Сообщение', { exact: true })).toHaveValue(publicText)
      await button(party, 'Отправить').click()
      await expect(party.getByRole('log')).toContainText(publicText)
      await button(party, 'Приватный').click()
      await expect(party.getByRole('log')).not.toContainText(publicText)
      await button(party, 'Закрыть').click()
      const path = '/api/rooms/' + code
      expect((await viewer.request.get(path + '/chat')).status()).toBe(401)
      expect((await request.get(path + '/chat')).status()).toBe(403)
      expect(await (await viewer.request.get('/api/chat')).text()).not.toContain(privateText)
      const reply = await openChat(guest, 'Чат партии')
      await expect(reply.getByRole('log')).toContainText(privateText)
      await button(reply, 'Общий').tap()
      await expect(reply.getByRole('log')).toContainText(publicText)
      await expect(reply.getByRole('log')).not.toContainText(privateText)
      await button(reply, 'Приватный').tap()
      await expect(reply.getByRole('log')).toContainText(privateText)
      await button(reply, 'Закрыть').tap()
      await guest.locator('canvas.board-scene').tap()
      await viewer.bringToFront()
      await expect(viewer.getByRole('heading', { name: 'Ход чёрных' })).toBeVisible()
      await expect(viewer.locator('.player.active')).toContainText(first)
      await expect(viewer.getByText('Ход 2', { exact: true })).toBeVisible()
      expect((await host.request.post(path + '/leave', { data: {} })).ok()).toBe(true)
      await expect(viewer.getByRole('heading', { name: 'Белые победили' })).toBeVisible()
      await expect(viewer.getByText('Чёрные сдались.')).toBeVisible()
      await expect(button(viewer, 'Предложить реванш')).toHaveCount(0)
      await expect(button(guest, 'Предложить реванш')).toBeVisible()
      await openChat(guest, 'Чат партии')
      await button(host, 'Предложить реванш').click()
      await expect(button(host, 'Отозвать предложение')).toBeVisible()
      await guest.locator('.rematch-notice').tap()
      await expect(button(guest, 'Принять реванш')).toBeVisible()
      await guest.setViewportSize({ width: 320, height: 568 })
      for (const action of ['Принять реванш', 'Отклонить']) {
        await expect(button(guest, action)).toBeInViewport({ ratio: 1 })
      }
      await button(guest, 'Отклонить').tap()
      await guest.setViewportSize({ width: 375, height: 740 })
      await expect(button(host, 'Предложить реванш')).toBeVisible()
      await button(guest, 'Предложить реванш').tap()
      await expect(button(host, 'Принять реванш')).toBeVisible()
      await button(guest, 'Отозвать предложение').tap()
      await expect(button(host, 'Предложить реванш')).toBeVisible()
      await button(host, 'Предложить реванш').click()
      await expect(button(guest, 'Принять реванш')).toBeVisible()
      await Promise.all([host.reload(), guest.reload()])
      await expect(button(host, 'Отозвать предложение')).toBeVisible()
      await button(guest, 'Принять реванш').tap()
      await expect(host.getByRole('heading', { name: 'Ваш ход' })).toBeVisible()
      await expect(guest.getByRole('heading', { name: 'Ход соперника' })).toBeVisible()
      await expect(viewer.getByRole('heading', { name: 'Ход белых' })).toBeVisible()
      await expect(viewer.locator('.player.active')).toContainText(first)
      const replay: Room = (await (await host.request.get(path)).json()).room
      expect(replay).toMatchObject({
        code,
        round: 2,
        status: 'playing',
        moves: 0,
        hostColor: 'white',
        mode: 'blitz',
      })
      const continued = await openChat(host, 'Чат партии')
      await expect(continued.getByRole('log')).toContainText(privateText)
      await button(continued, 'Закрыть').click()
      await host.bringToFront()
      await host.locator('canvas.board-scene').click()
      await expect(guest.getByText('Ход 2', { exact: true })).toBeVisible()
      expect((await guest.request.post(path + '/leave', { data: { round: 2 } })).ok()).toBe(true)
      await expect(viewer.getByRole('heading', { name: 'Белые победили' })).toBeVisible()
      await button(viewer, 'Выйти из просмотра').click()
      await expect(viewer).not.toHaveURL(/watch=/)
      expect(await (await viewer.request.get('/api/watch')).text()).not.toContain(code)
      expect((await viewer.request.get(path + '/watch')).status()).toBe(200)
    })

    await test.step('a private game cannot be watched even with its code', async () => {
      const create = await host.request.post('/api/rooms', {
        data: { hostColor: 'white', isPrivate: true },
      })
      const secret = ((await create.json()).room as Room).code
      expect((await guest.request.post('/api/rooms/' + secret + '/join', { data: {} })).ok()).toBe(true)
      expect(await (await viewer.request.get('/api/watch')).text()).not.toContain(secret)
      expect((await viewer.request.get('/api/rooms/' + secret + '/watch')).status()).toBe(404)
      expect((await request.get('/api/rooms/' + secret + '/watch')).status()).toBe(404)
      await viewer.goto('/?watch=' + secret)
      await expect(viewer.getByRole('alert')).toContainText('недоступна')
      await expect(viewer.getByText('Режим наблюдателя')).toHaveCount(0)
    })
    expect(errors).toEqual([])
  } finally {
    await Promise.all([desktop.close(), mobile.close(), square.close()])
    for (const id of players)
      expect.soft((await request.delete('/api/admin/users/' + id)).ok()).toBe(true)
    await request.post('/api/logout', { data: {} })
  }
})

test('home chat is a nonmodal side panel only on wide screens and stays closed on phones', async ({
  page,
  browser,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  const panel = page.getByRole('complementary', { name: 'Общий чат' })
  await expect(panel).toBeVisible()
  await expect(page.locator('.chat-shade')).toHaveCount(0)
  await button(page, 'С ботом').click()
  await expect(button(page, 'Начать игру')).toBeVisible()
  await expect(panel).toBeVisible()
  await button(page, 'Онлайн').click()
  await expect(button(page, 'Создать комнату')).toBeVisible()
  await expect(panel).toBeVisible()
  await page.setViewportSize({ width: 768, height: 768 })
  await expect(panel).toBeHidden()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button(page, 'Общий чат')).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 720 })
  await expect(panel).toBeVisible()
  await button(panel, 'Свернуть чат').click()
  await expect(panel).toBeHidden()
  await button(page, 'Общий чат').click()
  await expect(panel).toBeVisible()
  const phone = await browser.newPage({
    baseURL,
    hasTouch: true,
    isMobile: true,
    viewport: { width: 375, height: 812 },
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
  })
  try {
    await phone.goto('/')
    for (const [width, height] of [
      [375, 812],
      [844, 390],
      [1080, 640],
    ]) {
      await phone.setViewportSize({ width, height })
      await expect(button(phone, 'Общий чат')).toBeVisible()
      await expect(phone.locator('.chat-panel')).toHaveCount(0)
    }
    const drawer = await openChat(phone, 'Общий чат')
    await button(drawer, 'Закрыть').tap()
    await expect(drawer).toBeHidden()
  } finally {
    await phone.close()
  }
})
