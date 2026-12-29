import { defineConfig } from '@playwright/test'
import { loadEnvFile } from 'node:process'
import { existsSync } from 'node:fs'
if (existsSync('.env')) loadEnvFile('.env')
const baseURL = process.env.TEST_URL || 'http://127.0.0.1:8794'
if (!['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname))
  throw Error('Only test against a local server')
export default defineConfig({
  testDir: 'tests',
  testMatch: '*.spec.ts',
  workers: 1,
  timeout: 120000,
  expect: { timeout: 10000 },
  use: {
    baseURL,
    channel: process.env.CHROME_CHANNEL ?? 'chrome',
    launchOptions: { args: ['--enable-unsafe-swiftshader'] },
  },
})
