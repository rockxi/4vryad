import { test, expect } from '@playwright/test'

test('both account forms link to the public notice without losing the form', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/')
  await page.getByRole('button', { name: 'Войти' }).click()
  const dialog = page.getByRole('dialog')
  for (const name of ['Вход', 'Регистрация']) {
    await dialog.getByRole('button', { name, exact: true }).click()
    await dialog.getByLabel('Email').fill('player@example.test')
    const notice = dialog.getByRole('link', { name: 'Политика конфиденциальности' })
    await expect(notice).toHaveAttribute('href', '/privacy.html')
    const popup = page.waitForEvent('popup')
    await notice.click()
    const policy = await popup
    await expect(policy.getByRole('heading', { name: 'Политика конфиденциальности' })).toBeVisible()
    await expect(policy.getByRole('link', { name: 'agentsmith226@gmail.com' })).toHaveAttribute(
      'href',
      'mailto:agentsmith226@gmail.com',
    )
    for (const w of [320, 390, 768, 1280]) {
      await policy.setViewportSize({ width: w, height: 660 })
      expect(await policy.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
    await policy.close()
    await expect(dialog.getByLabel('Email')).toHaveValue('player@example.test')
    await expect(dialog.locator('form')).toHaveAttribute('method', 'post')
  }
})
