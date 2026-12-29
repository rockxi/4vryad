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
      const chat = await openChat(host, 'Общий чат')
      const bounds = await chat.boundingBox()
      expect(bounds!.x).toBeGreaterThan(800)
      const field = chat.getByLabel('Сообщение', { exact: true })
      await field.fill('@' + second.slice(0, 7))
      const person = chat.getByRole('option', { name: second })
      await expect(person).toBeVisible()
      await field.press('Enter')
      await expect(field).toHaveValue('@' + second + ' ')
      await field.pressSequentially('test')
      await button(chat, 'Отправить').click()
      await expect(chat.locator('mark').last()).toHaveText('@' + second)
      await button(chat, 'Закрыть').click()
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
      await button(viewer, 'Онлайн').click()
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
      await expect(party.getByRole('log')).not.toContainText('@' + second)
      await expect(party.getByRole('timer')).toHaveAttribute('data-active', 'true')
      await expect(party.getByText('Ход соперника')).toBeVisible()
      await party.getByLabel('Сообщение', { exact: true }).fill(privateText)
      await button(party, 'Отправить').click()
      await expect(party.getByRole('log')).toContainText(privateText)
      await button(party, 'Закрыть').click()
      const path = '/api/rooms/' + code
      expect((await viewer.request.get(path + '/chat')).status()).toBe(401)
      expect((await request.get(path + '/chat')).status()).toBe(403)
      expect(await (await viewer.request.get('/api/chat')).text()).not.toContain(privateText)
      const reply = await openChat(guest, 'Чат партии')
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
