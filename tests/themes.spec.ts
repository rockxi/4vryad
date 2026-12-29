import { expect, test, type Page } from '@playwright/test'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const home = (page: Page) => page.getByRole('button', { name: /На главную/ })
const mode = (page: Page) => page.getByRole('button', { name: /^Режим игры/ })

test('theme picker on a phone changes the board, logo, background and STL and remembers the selection', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  for (const [skin, title] of Object.entries({
    cyber: 'Киберпанк',
    construct: 'Конструктивизм',
    nordic: 'Скандинавский',
    industrial: 'Индустриальная',
    bricks: 'Лего',
  })) {
    await button(page, 'Темы').click()
    await button(page, title).click()
    await expect(button(page, title)).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('html')).toHaveAttribute('data-skin', skin)
    await expect(home(page).locator('.wordmark')).toHaveAttribute('data-art', skin)
    await expect(page.locator('.scenery')).toHaveClass('scenery ' + skin)
    await expect(page.locator('canvas.board-scene')).toBeVisible()
    await button(page, 'Фон и фишки').click()
    await expect(button(page, 'В стиле темы')).toHaveAttribute('aria-pressed', 'true')
    const download = page.waitForEvent('download')
    await button(page, 'Скачать фишку в STL').click()
    expect((await download).suggestedFilename()).toContain('4vryad-' + skin + '-')
    await home(page).click()
    await expect(button(page, 'Онлайн')).toHaveAttribute('aria-pressed', 'true')
    await expect(button(page, 'Создать комнату')).toBeVisible()
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-skin', skin)
    await expect(page.locator('.scenery')).toHaveClass('scenery ' + skin)
    if (skin === 'industrial') {
      await button(page, 'Оформление').click()
      await button(page, 'Ночь').click()
      await button(page, 'Готово').click()
      await page.reload()
      await expect(page.locator('html')).toHaveAttribute('data-skin', skin)
      await expect(page.locator('.scenery')).toHaveClass('scenery night')
      await button(page, 'Оформление').click()
      await expect(button(page, 'Ночь')).toHaveAttribute('aria-pressed', 'true')
      await button(page, 'В стиле темы').click()
      await expect(page.locator('.scenery')).toHaveClass('scenery industrial')
      await button(page, 'Готово').click()
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
      true,
    )
  }
  expect(errors).toEqual([])
})

test('AI clock survives refresh, settings and an invalid invite, then expires and unlocks the logo', async ({
  page,
}) => {
  await page.clock.install()
  await page.goto('/')
  await mode(page).click()
  await button(page, 'Блиц').click()
  await expect(button(page, '3 мин')).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Ограничение по времени').click()
  await expect(button(page, '30 сек')).toHaveAttribute('aria-pressed', 'true')
  await button(page, '15 сек').click()
  await button(page, 'Применить').click()
  await page.reload()
  await expect(mode(page)).toContainText('15 сек на ход')
  await button(page, 'С ботом').click()
  await button(page, 'Начать игру').click()
  await expect(home(page)).toBeDisabled()
  await page.clock.fastForward(4200)
  await page.goto('/?room=000000')
  await expect(page.getByRole('dialog').getByRole('status')).toContainText('Комната не найдена')
  await button(page, 'Закрыть').click()
  await expect(home(page)).toBeDisabled()
  await button(page, 'Оформление').click()
  await expect(page.getByRole('timer', { name: 'Время белых' })).toHaveAttribute('data-active', 'true')
  await page.clock.fastForward(11500)
  await expect(page.getByText('У вас закончилось время.')).toBeVisible()
  await expect(page.getByRole('timer', { name: 'Время белых' })).toHaveText('00:00')
  await home(page).click()
  await expect(button(page, 'Онлайн')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(page, 'Создать комнату')).toBeVisible()

  await button(page, 'С ботом').click()
  await button(page, 'Начать игру').click()
  await expect(home(page)).toBeDisabled()
  await page.clock.fastForward(16000)
  await expect(page.getByText('У вас закончилось время.')).toBeVisible()
  await button(page, 'Новая игра').click()
  await expect(button(page, 'С ботом')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(page, 'Начать игру')).toBeVisible()
  await expect(mode(page)).toContainText('15 сек на ход')
})
