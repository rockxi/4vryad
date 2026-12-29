import { useEffect, useEffectEvent, useState } from 'react'
import { TelegramLogoIcon } from '@phosphor-icons/react'
import { QRCodeSVG } from 'qrcode.react'
import type { Api } from '../shared/api'
import { ApiError, request } from './api'
import { telegramProof } from './telegram'
import './telegram-login.css'

type Start = Api['POST /api/auth/telegram/start']
type Info = Api['POST /api/auth/telegram/info']
const waiting = 'Ждём подтверждения в Telegram. Запрос действует 5 минут.'
const expired = 'Время для входа истекло. Начните вход на сайте заново.'
const message = (error: unknown) =>
  error instanceof Error ? error.message : 'Не удалось связаться с сервером.'

function MatchNumber({ number }: { number: string }) {
  return (
    <div className="telegram-match">
      <span className="muted">Число для сверки</span>
      <strong className="telegram-number">{number}</strong>
    </div>
  )
}

export function TelegramLogin({ onSuccess, onBack }: { onSuccess: () => void; onBack: () => void }) {
  const [attempt, setAttempt] = useState(0)
  const [login, setLogin] = useState<{ url: string; number: string }>()
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const finish = useEffectEvent(onSuccess)

  useEffect(() => {
    let stopped = false
    let timer: number
    let deadline: number
    const poll = new AbortController()
    // The secret stays in this attempt's closure, separate from the link and QR code.
    let proof: Pick<Start, 'requestId' | 'secret'> | undefined

    function cancel() {
      if (!proof) return
      const pending = proof
      proof = undefined
      void request<Api['POST /api/auth/telegram/cancel']>('/api/auth/telegram/cancel', pending).catch(
        () => {}, // A disconnected browser's request will expire on the server.
      )
    }

    async function start() {
      setError('')
      setStatus('Готовим ссылку для входа…')
      let loginRequest: Start
      try {
        loginRequest = await request<Start>('/api/auth/telegram/start', {})
      } catch (err) {
        if (!stopped) setError(message(err))
        return
      }
      const { requestId, secret, number, expiresAt } = loginRequest
      proof = { requestId, secret }
      if (stopped) return cancel()
      deadline = Date.parse(expiresAt)
      const url = 'https://t.me/vryad4_bot?startapp=login_' + encodeURIComponent(requestId)
      setLogin({ url, number })
      setStatus(waiting)
      schedule()
    }

    function schedule() {
      timer = window.setTimeout(check, Math.min(2000, deadline - Date.now()))
    }

    async function check() {
      if (stopped || !proof) return
      if (Date.now() >= deadline) {
        cancel()
        setLogin(undefined)
        setError(expired)
        return
      }
      try {
        const { user } = await request<Api['POST /api/auth/telegram/check']>(
          '/api/auth/telegram/check',
          proof,
          'POST',
          poll.signal,
        )
        if (stopped) return
        if (user) {
          proof = undefined
          setLogin(undefined)
          setStatus('Вход подтверждён.')
          finish()
          return
        }
        setStatus(waiting)
      } catch (err) {
        if (stopped) return
        if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
          if (err.status === 409) proof = undefined
          setLogin(undefined)
          setError(err.message)
          return
        }
        setStatus('Связь прервалась. Пробуем снова…')
      }
      schedule()
    }

    void start()
    return () => {
      stopped = true
      poll.abort()
      clearTimeout(timer)
      cancel()
    }
  }, [attempt])

  return (
    <div className="stack account telegram-login">
      <h3>Вход через Telegram</h3>
      {login && (
        <>
          <p>
            Нажмите «Открыть Telegram» или отсканируйте QR-код телефоном. Подтвердите вход, только если
            числа совпадают.
          </p>
          <div className="telegram-pair">
            <QRCodeSVG
              role="img"
              aria-label="QR-код для входа через Telegram"
              value={login.url}
              level="M"
              marginSize={4}
              size={180}
            />
            <MatchNumber number={login.number} />
          </div>
          <a className="primary" href={login.url} target="_blank" rel="noopener noreferrer">
            <TelegramLogoIcon size={22} weight="fill" aria-hidden="true" />
            Открыть Telegram
          </a>
        </>
      )}
      {error ? (
        <>
          <p className="error" role="alert">
            {error}
          </p>
          <button className="primary" onClick={() => setAttempt((n) => n + 1)}>
            Попробовать снова
          </button>
        </>
      ) : (
        <p className="muted" role="status">
          {status}
        </p>
      )}
      <button className="secondary" onClick={onBack}>
        Назад
      </button>
    </div>
  )
}

export function TelegramApproval({ onClose }: { onClose: () => void }) {
  const [info, setInfo] = useState<Info>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')

  useEffect(() => {
    let stopped = false
    async function load() {
      try {
        const data = await request<Info>('/api/auth/telegram/info', { initData: telegramProof() })
        if (!stopped) setInfo(data)
      } catch (err) {
        if (!stopped) setError(message(err))
      }
    }
    void load()
    return () => {
      stopped = true
    }
  }, [])

  useEffect(() => {
    if (!info || busy) return
    const timer = window.setTimeout(
      () => {
        setInfo(undefined)
        setError(expired)
      },
      Date.parse(info.expiresAt) - Date.now(),
    )
    return () => clearTimeout(timer)
  }, [info, busy])

  async function decide(allow: boolean) {
    if (!info || busy) return
    setBusy(true)
    setError('')
    try {
      await request<Api['POST /api/auth/telegram/approve']>('/api/auth/telegram/approve', {
        initData: telegramProof(),
        allow,
      })
      setInfo(undefined)
      setResult(allow ? 'Вход подтверждён. Вернитесь в браузер, где вы начали вход.' : 'Вход отклонён.')
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setInfo(undefined)
      setError(message(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="stack account telegram-login">
      {info && (
        <>
          <h3>
            Разрешить вход на <bdi>{info.domain}</bdi>?
          </h3>
          <MatchNumber number={info.number} />
          <p>
            Сравните число с тем, что показано в браузере. Если вы не начинали вход или числа не
            совпадают, нажмите «Отклонить».
          </p>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {info ? (
        <>
          <button className="primary" disabled={busy} onClick={() => decide(true)}>
            Подтвердить вход
          </button>
          <button className="secondary" disabled={busy} onClick={() => decide(false)}>
            Отклонить
          </button>
        </>
      ) : (
        <>
          {!error && <p role="status">{result || 'Проверяем запрос на вход…'}</p>}
          <button className="secondary" onClick={onClose}>
            Вернуться в игру
          </button>
        </>
      )}
    </div>
  )
}
