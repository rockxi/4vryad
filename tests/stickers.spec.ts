import { randomUUID } from 'node:crypto'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Room } from '../shared/api'
import { stickers, type ChatMessage } from '../shared/chat'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

const button = (area: Page | Locator, name: string) => area.getByRole('button', { name, exact: true })
const partyChat = (page: Page) => page.getByRole('dialog', { name: 'Чат партии' })
const sticker = (chat: Locator, name: string) =>
  chat.locator('.chat-message .game-sticker').and(chat.getByRole('img', { name, exact: true }))

async function checkStickerGrid(page: Page) {
  const picker = page.getByRole('dialog', { name: 'Стикеры', exact: true })
  const options = picker.getByRole('button', { name: /^Отправить стикер / })
  expect(Object.keys(stickers)).toHaveLength(20)
  await expect(options).toHaveCount(20)
  await expect(picker.locator('img.game-sticker')).toHaveCount(20)
  await page.evaluate(() => document.fonts.ready)
  await expect(picker).toBeInViewport({ ratio: 1 })
  expect(
    await options.evaluateAll((buttons) =>
      buttons.every((b) => b.scrollWidth <= b.clientWidth + 1 && b.scrollHeight <= b.clientHeight + 1),
    ),
  ).toBe(true)
  for (const [id, label] of Object.entries(stickers)) {
    const src = '/stickers/' + id + '.png'
    const selector = 'img.game-sticker[src="' + src + '"]'
    const option = button(picker, 'Отправить стикер ' + label).filter({ has: page.locator(selector) })
    await expect(option).toBeEnabled()
    await expect(option).toBeInViewport({ ratio: 1 })
    const image = option.locator(selector)
    const loaded = await image.evaluate(async (img) => {
      if (!(img instanceof HTMLImageElement)) return null
      await img.decode()
      return img.naturalWidth > 0 && img.naturalHeight > 0 ? img.currentSrc : null
    })
    expect(loaded).toBe(new URL(src, page.url()).href)
    await expect(image).toBeInViewport({ ratio: 1 })
  }
}

test('board and private chat stickers reach both players without exposing them to spectators', async ({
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
  const viewer = await browser.newPage({
    baseURL,
    viewport: { width: 720, height: 720 },
    reducedMotion: 'reduce',
  })
  const players: string[] = []
  const errors: string[] = []
  for (const page of [desktop, phone, viewer]) page.on('pageerror', (e) => errors.push(e.message))
  try {
    for (const [page, name] of [
      [desktop, 'Лена'],
      [phone, 'Борис'],
    ] as const) {
      const response = await page.request.post('/api/register', {
        data: { name, email: randomUUID() + '@example.test', password: randomUUID() },
        maxRedirects: 0,
      })
      expect(response.ok()).toBe(true)
      players.push((await response.json()).user.id)
    }
    const created = await desktop.request.post('/api/rooms', {
      data: { hostColor: 'white', isPrivate: false, rated: false },
    })
    expect(created.ok()).toBe(true)
    const { room }: { room: Room } = await created.json()
    const path = '/api/rooms/' + room.code
    const joined = await phone.request.post(path + '/join', { data: {} })
    expect(joined.ok()).toBe(true)
    expect((await joined.json()).room.status).toBe('playing')

    await test.step('spectators see the board without private controls', async () => {
      await viewer.goto('/?watch=' + room.code)
      await expect(viewer.getByText('Режим наблюдателя')).toBeVisible()
      await expect(button(viewer, 'Стикеры')).toHaveCount(0)
      await expect(button(viewer, 'Чат партии')).toHaveCount(0)
    })

    const mobileChat = partyChat(phone)
    await test.step('a board sticker flashes for both players, then disappears', async () => {
      // Load the empty private feed before the first sticker so this is a live event.
      await phone.bringToFront()
      await phone.goto('/')
      await expect(button(phone, 'Стикеры')).toBeVisible()
      await button(phone, 'Чат партии').tap()
      await expect(mobileChat.getByRole('log')).toContainText('Сообщений пока нет')
      await button(mobileChat, 'Закрыть').tap()
      await expect(mobileChat).toBeHidden()

      await desktop.bringToFront()
      await desktop.goto('/')
      await button(desktop, 'Стикеры').click()
      await checkStickerGrid(desktop)
      await button(desktop, 'Отправить стикер Привет!').click()
      await expect(desktop.locator('.sticker-flash')).toBeVisible()
      await phone.bringToFront()
      await expect(phone.locator('.sticker-flash')).toBeVisible()
      await expect(viewer.locator('.sticker-flash')).toHaveCount(0)
      await expect(phone.locator('.sticker-flash')).toBeHidden({ timeout: 6500 })
      await expect(desktop.locator('.sticker-flash')).toBeHidden({ timeout: 6500 })
    })

    await test.step('sending a sticker from the phone preserves the unsent private message', async () => {
      await button(phone, 'Чат партии').tap()
      await expect(sticker(mobileChat, 'Привет!')).toBeVisible()
      const field = mobileChat.getByLabel('Сообщение', { exact: true })
      const draft = 'Неотправленный черновик ' + randomUUID().slice(0, 6)
      await field.fill(draft)
      await button(mobileChat, 'Стикеры').tap()
      await checkStickerGrid(phone)
      const reply = button(phone, 'Отправить стикер Браво!')
      await reply.tap()
      await expect(sticker(mobileChat, 'Браво!')).toBeVisible()
      await expect(field).toHaveValue(draft)
      await expect(mobileChat.locator('.chat-message')).toHaveCount(2)
      await expect(mobileChat.getByRole('log')).not.toContainText(draft)
      expect(await mobileChat.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)

      await button(mobileChat, 'Общий').tap()
      await expect(button(mobileChat, 'Общий')).toHaveAttribute('aria-pressed', 'true')
      await expect(button(mobileChat, 'Стикеры')).toHaveCount(0)
      await expect(mobileChat.locator('.game-sticker')).toHaveCount(0)
      await expect(field).toHaveValue('')
      await button(mobileChat, 'Приватный').tap()
      await expect(field).toHaveValue(draft)
      await button(mobileChat, 'Закрыть').tap()
    })

    await test.step('the private history persists and stickers do not make a move', async () => {
      await desktop.bringToFront()
      await desktop.reload()
      // Allow the initial feed to render before opening chat, which clears any flash.
      const feed = () =>
        desktop.waitForResponse(
          (r) => r.request().method() === 'GET' && new URL(r.url()).pathname === path + '/chat',
        )
      await feed()
      await feed()
      expect(await desktop.locator('.sticker-flash').count()).toBe(0)
      await button(desktop, 'Чат партии').click()
      const chat = partyChat(desktop)
      await expect(sticker(chat, 'Привет!')).toBeVisible()
      await expect(sticker(chat, 'Браво!')).toBeVisible()
      await expect(chat.locator('.chat-message')).toHaveCount(2)
      const history = await desktop.request.get(path + '/chat')
      const { messages }: { messages: ChatMessage[] } = await history.json()
      expect(messages.map((m) => [m.author.id, m.sticker])).toEqual([
        [players[0], 'hello'],
        [players[1], 'bravo'],
      ])
      expect((await viewer.request.get(path + '/chat')).status()).toBe(401)
      const current = await desktop.request.get(path)
      expect((await current.json()).room).toMatchObject({ status: 'playing', moves: 0 })
      expect((await desktop.request.post(path + '/leave', { data: {} })).ok()).toBe(true)
    })
    expect(errors).toEqual([])
  } finally {
    await Promise.all([desktop.close(), phone.close(), viewer.close()])
    for (const id of players)
      expect.soft((await request.delete('/api/admin/users/' + id, { maxRedirects: 0 })).ok()).toBe(true)
    await request.post('/api/logout', { data: {} })
  }
})
