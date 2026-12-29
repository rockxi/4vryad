import {
  hasWebviewProxy,
  isIframe,
  onEvent,
  postEvent,
  supports,
  type PostEventFn,
  type SafeAreaInsets,
} from '@tma.js/bridge'
import { useEffect } from 'react'
import { request } from './api'
import type { Api } from '../shared/api'
import './telegram.css'

const hash = new URLSearchParams(location.hash.slice(1))
const params = new URLSearchParams(location.search)
export const openRequests = params.get('friends') === 'requests'
export const openMentions = params.get('chat') === 'global'
const version = hash.get('tgWebAppVersion') || '6.0'
const native = window as Window & {
  Telegram?: { WebApp?: { initData?: string } }
  external?: { notify?: (event: string) => void }
}
// Do not let a link with a copied fragment log an ordinary browser into a different account.
// The server, not this client-side environment check, authenticates every signed payload.
const embedded = isIframe() && params.get('tg') === '1'
const inTelegram =
  embedded ||
  hasWebviewProxy() ||
  typeof native.external?.notify === 'function' ||
  !!native.Telegram?.WebApp?.initData
const initData = inTelegram && (hash.get('tgWebAppData') || native.Telegram?.WebApp?.initData)
export const miniApp = inTelegram && (params.get('tg') === '1' || !!initData)
export const telegramRoom = miniApp
  ? (hash.get('tgWebAppStartParam') ?? new URLSearchParams(initData || '').get('start_param'))
  : null

export function telegramProof(): string {
  if (!initData) throw Error('Закройте игру и снова откройте её через @vryad4_bot')
  return initData
}

export async function signInTelegram() {
  if (!initData) return null
  const { user } = await request<Api['POST /api/auth/telegram']>('/api/auth/telegram', { initData })
  return user.id
}

export function cleanLaunch() {
  const url = new URL(location.href)
  url.searchParams.delete('room')
  if (openRequests) url.searchParams.delete('friends')
  if (openMentions) url.searchParams.delete('chat')
  if (miniApp) url.searchParams.set('tg', '1')
  if (hash.has('tgWebAppData') || hash.has('tgWebAppVersion')) url.hash = ''
  if (url.href !== location.href) history.replaceState(null, '', url.pathname + url.search + url.hash)
}

const send: PostEventFn = (method, ...args) => {
  if (!miniApp || !supports(method, version)) return
  try {
    postEvent(method, ...args)
  } catch {
    /* Obsolete clients can still play in the web view. */
  }
}

export function useTelegram(playing: boolean, accent: `#${string}`, back: (() => void) | null) {
  useEffect(() => {
    if (!miniApp) return
    const root = document.documentElement
    root.dataset.mini = 'true'
    const setInsets = (prefix: string) => (insets: SafeAreaInsets) => {
      for (const side of ['top', 'bottom', 'left', 'right'] as const) {
        const px = insets[side]
        if (Number.isFinite(px) && px >= 0 && px < 200)
          root.style.setProperty('--' + prefix + '-' + side, px + 'px')
      }
    }
    const offSafe = onEvent('safe_area_changed', setInsets('safe'))
    const offContent = onEvent('content_safe_area_changed', setInsets('content'))
    if (embedded) send('iframe_ready', { reload_supported: false })
    send('web_app_ready')
    send('web_app_expand')
    send('web_app_request_safe_area')
    send('web_app_request_content_safe_area')
    return () => {
      offSafe()
      offContent()
    }
  }, [])
  useEffect(() => {
    if (supports('web_app_set_header_color', 'color', version))
      send('web_app_set_header_color', { color: accent })
    send('web_app_set_background_color', { color: accent })
  }, [accent])
  useEffect(() => {
    send('web_app_setup_closing_behavior', { need_confirmation: playing })
    send('web_app_setup_swipe_behavior', { allow_vertical_swipe: !playing })
  }, [playing])
  useEffect(() => {
    if (!miniApp) return
    send('web_app_setup_back_button', { is_visible: !!back })
    if (back) return onEvent('back_button_pressed', back)
  }, [back])
}
