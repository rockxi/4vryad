import { deepStrictEqual } from 'node:assert'
import { expect, test } from '@playwright/test'
import { boardGeometry, chipGeometry, defaultModel } from '../src/board/geometry.ts'
import { decorations } from '../src/board/studio.ts'

test('clean keeps the classic board and chips but omits the controls and lettering', () => {
  const classic = boardGeometry('classic')
  const clean = boardGeometry('clean')
  const vertices = clean.getAttribute('position')
  expect(vertices.count).toBeLessThan(classic.getAttribute('position').count)
  for (const key of ['position', 'normal', 'paint']) {
    const actual = clean.getAttribute(key).array
    deepStrictEqual(actual, classic.getAttribute(key).array.subarray(0, actual.length))
  }
  // The fifth row ends just before the strip of controls on the front edge.
  let lastRaised = -Infinity
  for (let i = 0; i < vertices.count; i++) {
    if (vertices.getY(i) > 0) lastRaised = Math.max(lastRaised, vertices.getZ(i))
  }
  expect(lastRaised).toBeGreaterThan(2.2)
  expect(lastRaised).toBeLessThan(2.3)
  expect(decorations('clean')).toBeNull()
  for (const color of ['white', 'black'] as const) {
    const chip = chipGeometry(defaultModel, color, 'clean')
    deepStrictEqual(chip.attributes, chipGeometry(defaultModel, color, 'classic').attributes)
  }
})

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  reducedMotion: 'reduce',
})

test('button-free theme persists on mobile and remains playable without WebGL', async ({ page }) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const clean = button('Классический (без кнопок)')
  const scene = page.locator('canvas.board-scene')
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await expect(scene).not.toHaveAttribute('aria-label', /Для хода/)
  await button('Темы').tap()
  await clean.tap()
  await expect(clean).toHaveAttribute('aria-pressed', 'true')
  await expect(clean.locator('.look-sample circle')).toHaveCount(25)
  await expect(page.locator('.scenery')).toHaveClass('scenery sky')
  await button('Классика').tap()
  await clean.tap()
  await button('Фон и фишки').tap()
  await expect(button('Небо')).toHaveAttribute('aria-pressed', 'true')
  await button('Готово').tap()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-skin', 'clean')
  await expect(scene).toBeVisible()
  await button('С ботом').tap()
  await button('Начать игру').tap()
  await expect(scene).toHaveAttribute('aria-label', /Для хода/)
  await scene.dispatchEvent('webglcontextlost')
  const cells = page.locator('.flat-board[data-board="clean"] button')
  await expect(cells).toHaveCount(25)
  await cells.nth(12).tap()
  await expect(cells.nth(12).locator('.white')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  expect(errors).toEqual([])
})
