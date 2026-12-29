import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

const counter = (page: Page) => page.locator('header .online-count[data-count]')

async function enter(page: Page) {
  const [heartbeat] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/presence',
    ),
    page.goto('/'),
  ])
  expect(heartbeat.ok()).toBe(true)
  await expect(counter(page)).toHaveAttribute('data-count', /^[1-9]\d*$/)
}

async function checkHeader(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  await expect(counter(page)).toBeInViewport({ ratio: 1 })
  const layout = await counter(page).evaluate((badge) => {
    const box = badge.getBoundingClientRect()
    const overlaps = (selector: string) => {
      const other = document.querySelector(selector)!.getBoundingClientRect()
      return (
        Math.min(box.right, other.right) - Math.max(box.left, other.left) > 1 &&
        Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top) > 1
      )
    }
    return {
      logo: overlaps('header .wordmark'),
      nav: overlaps('header nav'),
      overflow: document.documentElement.scrollWidth > innerWidth + 1,
    }
  })
  expect(layout).toEqual({ logo: false, nav: false, overflow: false })
}

test('one player with two tabs counts once and remains online for friends until both leave', async ({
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

  const phone = await browser.newPage({
    baseURL,
    viewport: { width: 320, height: 568 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  })
  const desktop = await browser.newContext({
    baseURL,
    viewport: { width: 1366, height: 768 },
    reducedMotion: 'reduce',
  })
  const first = await desktop.newPage()
  const players: string[] = []
  const friend = 'Ирина ' + randomUUID().slice(0, 6)
  try {
    for (const [page, name] of [
      [phone, 'Антон'],
      [first, friend],
    ] as const) {
      const response = await page.request.post('/api/register', {
        data: { name, email: randomUUID() + '@example.test', password: randomUUID() },
        maxRedirects: 0,
      })
      expect(response.ok()).toBe(true)
      players.push((await response.json()).user.id)
    }
    const sent = await phone.request.post('/api/friends/' + players[1], { data: { action: 'request' } })
    expect(sent.ok()).toBe(true)
    const accepted = await first.request.post('/api/friends/' + players[0], {
      data: { action: 'accept' },
    })
    expect(accepted.ok()).toBe(true)

    await enter(phone)
    await checkHeader(phone)
    const baseline = Number(await counter(phone).getAttribute('data-count'))
    await phone.locator('header').getByRole('button', { name: 'Друзья', exact: true }).tap()
    const friendLink = phone.getByRole('button', { name: 'Профиль игрока ' + friend, exact: true })
    await expect(friendLink.locator('.friend-presence[data-online="false"]')).toHaveText('Не в сети')

    await enter(first)
    await checkHeader(first)
    await expect(counter(first)).toHaveAttribute('data-count', String(baseline + 1))
    await expect(friendLink.locator('.friend-presence[data-online="true"]')).toHaveText('В сети')
    const second = await desktop.newPage()
    await second.setViewportSize({ width: 720, height: 720 })
    await enter(second)
    await checkHeader(second)
    await expect(counter(second)).toHaveAttribute('data-count', String(baseline + 1))
    await expect(counter(phone)).toHaveAttribute('data-count', String(baseline + 1))

    // Navigate away normally so the browser sends pagehide before destroying the document.
    await second.goto('about:blank')
    await first.bringToFront()
    await phone.waitForResponse((r) => r.url().endsWith('/api/friends') && r.ok())
    await expect(friendLink.locator('.friend-presence[data-online="true"]')).toBeVisible()
    await friendLink.tap()
    const status = phone.locator('.dialog.player-view .friend-presence')
    await expect(status).toHaveText('В сети')
    await first.goto('about:blank')
    await expect(status).toHaveText('Не в сети')
    await expect(status).toHaveAttribute('data-online', 'false')
    await expect(counter(phone)).toHaveAttribute('data-count', String(baseline))
    await phone.getByRole('button', { name: 'Назад', exact: true }).tap()
    await expect(friendLink.locator('.friend-presence[data-online="false"]')).toBeVisible()
  } finally {
    await Promise.all([desktop.close(), phone.close()])
    for (const id of players)
      expect.soft((await request.delete('/api/admin/users/' + id, { maxRedirects: 0 })).ok()).toBe(true)
    await request.post('/api/logout', { data: {} })
  }
})
