import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).first()

async function checkLobby(page: Page, press: 'tap' | 'click') {
  const tabs = page.getByRole('group', { name: 'Соперник' }).getByRole('button')
  const online = button(page, 'Онлайн')
  const bot = button(page, 'С ботом')
  const expectOnline = async () => {
    await expect(online).toHaveAttribute('aria-pressed', 'true')
    await expect(bot).toHaveAttribute('aria-pressed', 'false')
    await expect(button(page, 'Создать комнату')).toBeEnabled()
    await expect(button(page, 'Найти комнату или ввести код')).toBeVisible()
    await expect(button(page, 'Начать игру')).toHaveCount(0)
  }
  await expect(tabs).toHaveText(['Онлайн', 'Турниры', 'С ботом'])
  await expectOnline()
  const edges = await tabs.evaluateAll((buttons) =>
    buttons.map((button) => {
      const { left, right } = button.getBoundingClientRect()
      return { left, right }
    }),
  )
  expect(edges[0].right).toBeLessThanOrEqual(edges[1].left)
  expect(edges[1].right).toBeLessThanOrEqual(edges[2].left)
  await bot[press]()
  await expect(bot).toHaveAttribute('aria-pressed', 'true')
  await expect(online).toHaveAttribute('aria-pressed', 'false')
  await expect(button(page, 'Начать игру')).toBeEnabled()
  await expect(button(page, 'Создать комнату')).toHaveCount(0)
  await page.getByRole('button', { name: /На главную/ })[press]()
  await expectOnline()
}

test('guide, view controls, chip editor, background, STL and preference storage', async ({ page }) => {
  await page.goto('/')
  await button(page, 'Как играть').click()
  await expect(page.getByText('В пространстве')).toBeVisible()
  await button(page, 'Понятно').click()
  await button(page, 'Выключить звук').click()
  await button(page, 'Вид сверху').click()
  await expect(button(page, 'Вид в 3D')).toBeVisible()
  await button(page, 'Сбросить ракурс').click()
  await button(page, 'Развернуть поле').click()
  await expect(page.locator('header')).toBeHidden()
  await button(page, 'Свернуть').click()
  await button(page, 'Оформление').click()
  await button(page, 'Закат').click()
  await button(page, 'Ночь').click()
  await expect(page.locator('.scenery')).toHaveClass(/night/)
  await page.locator('input[type=file]').setInputFiles('public/sky.jpg')
  await expect(page.locator('.scenery')).toHaveClass(/custom/)
  await button(page, 'Квадрат').click()
  await button(page, 'Гексагон').click()
  await page.getByRole('slider').first().fill('93')
  await page.getByRole('slider').last().fill('66')
  const download = page.waitForEvent('download')
  await button(page, 'Скачать фишку в STL').click()
  const file = await download
  expect(file.suggestedFilename()).toBe('4vryad-hex-93-66.stl')
  const bytes = await readFile(await file.path())
  expect(bytes.length).toBe(84 + bytes.readUInt32LE(80) * 50)
  expect(bytes.length).toBeGreaterThan(1000)
  await button(page, 'Готово').click()
  await page.reload()
  await expect(button(page, 'Включить звук')).toBeVisible()
  await expect(page.locator('.scenery')).toHaveClass(/custom/)
  await button(page, 'Оформление').click()
  await expect(button(page, 'Гексагон')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('slider').first()).toHaveValue('93')
  await button(page, 'Сбросить оформление').click()
  await expect(page.locator('.scenery')).toHaveClass(/sky/)
  await expect(button(page, 'Круг')).toHaveAttribute('aria-pressed', 'true')
})

test('the AI plays each level, resumes, and lets the player end a game', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await test.step('desktop lobby defaults to online and the logo restores it', () =>
    checkLobby(page, 'click'))
  await button(page, 'С ботом').click()
  for (const level of ['Лёгкий', 'Средний', 'Сложный']) {
    await button(page, level).click()
    await button(page, 'Чёрные').click()
    await button(page, 'Начать игру').click()
    await expect(page.getByText('Ход 2', { exact: true })).toBeVisible()
    const canvas = page.locator('canvas.board-scene')
    await canvas.focus()
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('Enter')
    await expect(page.getByText('Ход 4', { exact: true })).toBeVisible()
    await page.reload()
    await expect(page.getByText('Ход 4', { exact: true })).toBeVisible()
    await expect(page.getByText(level, { exact: true })).toBeVisible()
    await button(page, 'Завершить').click()
    await button(page, 'Завершить игру').click()
    await expect(button(page, 'С ботом')).toHaveAttribute('aria-pressed', 'true')
    await expect(button(page, 'Начать игру')).toBeVisible()
  }
  expect(errors).toEqual([])
})

test('touch screens including square layouts keep the board in reach', async ({ browser, baseURL }) => {
  const page = await browser.newPage({
    baseURL,
    viewport: { width: 320, height: 568 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  })
  try {
    await page.goto('/')
    await test.step('phone lobby defaults to online and the logo restores it', () =>
      checkLobby(page, 'tap'))
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [844, 390],
      [640, 640],
      [768, 768],
      [880, 697],
      [1280, 720],
      [1440, 900],
      [380, 380],
    ]) {
      await page.setViewportSize({ width, height })
      await expect(page.locator('h1')).toBeAttached()
      await button(page, 'Онлайн').tap()
      await expect(button(page, 'Создать комнату')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
      await button(page, 'С ботом').tap()
      await expect(button(page, 'Начать игру')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
      const nav = await page.locator('nav').boundingBox(),
        bot = await page.locator('.mascot').boundingBox()
      if (nav && bot) expect(nav.y + nav.height <= bot.y || nav.x >= bot.x + bot.width).toBeTruthy()
    }
    await button(page, 'Начать игру').tap()
    await expect(button(page, 'Свернуть')).toBeVisible()
    await expect(page.locator('canvas')).toBeInViewport({ ratio: 0.95 })
    await page.locator('canvas').tap()
    await expect(page.getByText('Ваш ход', { exact: true }).first()).toBeAttached()
    await button(page, 'Свернуть').tap()
    await expect(page.getByText('Ход 3', { exact: true })).toBeVisible()
  } finally {
    await page.close()
  }
})

test('playable fallback when WebGL is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      kind: string,
      opts?: unknown,
    ) {
      return kind === 'webgl2' ? null : original.call(this, kind, opts)
    } as typeof original
  })
  await page.goto('/')
  await button(page, 'С ботом').click()
  await button(page, 'Начать игру').click()
  await expect(page.locator('.flat-board button')).toHaveCount(25)
  await page.locator('.flat-board button').nth(12).click()
  await expect(page.getByText('Ход 3', { exact: true })).toBeVisible()
})
