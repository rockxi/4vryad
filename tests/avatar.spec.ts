import { randomUUID } from 'node:crypto'
import { expect, test, type Locator, type Page } from '@playwright/test'
import sharp from 'sharp'

test.use({
  storageState: { cookies: [], origins: [] },
  trace: 'off',
  screenshot: 'off',
  video: 'off',
  reducedMotion: 'reduce',
})

const button = (page: Page | Locator, name: string) => page.getByRole('button', { name, exact: true })

async function imageReady(element: Locator) {
  await expect(element).toBeVisible()
  await expect
    .poll(() => element.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0)
}

async function checkWidth(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  await expect(page.getByRole('dialog')).toBeVisible()
  const overflow = await page
    .getByRole('dialog')
    .evaluate((el) =>
      Math.max(document.documentElement.scrollWidth - innerWidth, el.scrollWidth - el.clientWidth),
    )
  expect(overflow).toBeLessThanOrEqual(1)
}

test('a phone upload reaches the public profile and removal restores initials on both devices', async ({
  browser,
  request,
  baseURL,
}) => {
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname))
    throw Error('Only run against a local server')
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env
  if (!email || !password) throw Error('Local administrator credentials required for cleanup')
  const admin = await request.post('/api/login', { data: { email, password }, maxRedirects: 0 })
  expect(admin.ok()).toBe(true)
  expect((await admin.json()).user.admin).toBe(true)
  const phone = await browser.newPage({
    baseURL,
    viewport: { width: 320, height: 568 },
    hasTouch: true,
    isMobile: true,
    reducedMotion: 'reduce',
  })
  const guest = await browser.newPage({ baseURL, viewport: { width: 1366, height: 768 } })
  const errors: string[] = []
  for (const page of [phone, guest]) page.on('pageerror', (e) => errors.push(e.message))
  const dialog = phone.getByRole('dialog')
  const portrait = guest.locator('.portrait')
  const profile = button(phone, 'Мой профиль')
  let id: string | undefined
  try {
    const registration = await phone.request.post('/api/register', {
      data: { name: 'Кира', email: randomUUID() + '@example.test', password: randomUUID() },
      maxRedirects: 0,
    })
    expect(registration.ok()).toBe(true)
    id = (await registration.json()).user.id
    await phone.goto('/')
    await profile.tap()
    await button(dialog, 'Изменить аватар').tap()
    await expect(button(dialog, 'Загрузить из Telegram')).toHaveCount(0)
    const input = dialog.getByLabel('Файл аватара')
    await input.setInputFiles({ name: 'damaged.png', mimeType: 'image/png', buffer: Buffer.from('bad') })
    await expect(dialog.getByRole('alert')).toContainText('Не удалось открыть фото')
    // The centre is orange. Panning the photo to the left should make it blue.
    const buffer = await sharp({
      create: { width: 900, height: 540, channels: 3, background: '#f7a432' },
    })
      .composite([
        {
          input: { create: { width: 425, height: 540, channels: 3, background: '#1645dc' } },
          gravity: 'east',
        },
      ])
      .png()
      .toBuffer()
    await input.setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer })
    const slider = dialog.getByRole('slider', { name: 'Масштаб' })
    const zoom = await slider.inputValue()
    await slider.press('ArrowRight')
    await expect(slider).not.toHaveValue(zoom)
    await dialog.getByLabel('Положение фото').press('Shift+ArrowLeft')
    await checkWidth(phone)
    const saved = phone.waitForResponse(
      (r) => r.request().method() === 'PUT' && r.url().endsWith('/api/profile/avatar'),
    )
    await button(dialog, 'Сохранить').tap()
    const response = await saved
    expect(response.status()).toBe(200)
    const { avatar, avatarSource } = await response.json()
    expect(avatarSource).toBe('custom')
    expect(avatar).toMatch(/^\/api\/avatars\//)
    await imageReady(dialog.locator('.avatar img').first())
    await checkWidth(phone)

    await guest.goto('/?player=' + id)
    await imageReady(portrait.locator('img'))
    await expect(portrait.locator('img')).toHaveAttribute('src', avatar)
    const photo = await guest.request.get(avatar)
    const [red, , blue] = await sharp(await photo.body())
      .extract({ left: 192, top: 192, width: 1, height: 1 })
      .raw()
      .toBuffer()
    expect(blue).toBeGreaterThan(red)
    await checkWidth(guest)
    await phone.reload()
    await imageReady(profile.locator('img'))
    await profile.tap()
    await button(dialog, 'Изменить аватар').tap()
    await button(dialog, 'Удалить аватар').tap()
    await checkWidth(phone)
    await button(dialog, 'Удалить').tap()
    await expect(dialog.getByText('Аватар удалён', { exact: true })).toBeVisible()
    await expect(dialog.locator('.avatar img')).toHaveCount(0)
    await guest.reload()
    await expect(portrait).toContainText('К')
    await expect(portrait.locator('img')).toHaveCount(0)
    expect((await guest.request.get(avatar)).status()).toBe(404)
    expect(errors).toEqual([])
  } finally {
    if (id)
      expect
        .soft((await request.delete('/api/admin/users/' + id, { maxRedirects: 0 })).status())
        .toBe(200)
    await request.post('/api/logout', { data: {}, maxRedirects: 0 })
    await phone.close()
    await guest.close()
  }
})

test('a linked account can import a Telegram photo again and falls back to initials on image failure', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 720 })
  const avatar = '/api/avatars/' + randomUUID() + '.webp'
  const user = {
    id: randomUUID(),
    name: 'Вера',
    email: null,
    admin: false,
    telegram: true,
    rating: 1200,
    wins: 0,
    draws: 0,
    losses: 0,
  }
  const image = await sharp({ create: { width: 96, height: 96, channels: 3, background: '#2266ff' } })
    .webp()
    .toBuffer()
  let imported = false
  let unavailable = false
  const state = () =>
    imported ? { avatar, avatarSource: 'telegram' } : { avatar: null, avatarSource: 'none' }
  await page.route('**/api/**', (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/api/me') return route.fulfill({ json: { user: { ...user, ...state() }, room: null } })
    if (path === '/api/profile/avatar/telegram' && req.method() === 'POST') {
      imported = true
      return route.fulfill({ json: state() })
    }
    if (path === '/api/profile/avatar' && req.method() === 'GET') return route.fulfill({ json: state() })
    if (path === avatar)
      return unavailable
        ? route.fulfill({ status: 404 })
        : route.fulfill({ contentType: 'image/webp', body: image })
    return route.abort()
  })
  await page.goto('/')
  const dialog = page.getByRole('dialog')
  const profile = button(page, 'Мой профиль')
  await profile.click()
  await button(dialog, 'Изменить аватар').click()
  await checkWidth(page)
  await button(dialog, 'Загрузить из Telegram').click()
  await imageReady(dialog.locator('.avatar img').first())
  expect(imported).toBe(true)
  unavailable = true
  await page.reload()
  await profile.click()
  await expect(dialog.locator('.avatar').first()).toContainText('В')
  await expect(dialog.locator('.avatar img')).toHaveCount(0)
})
