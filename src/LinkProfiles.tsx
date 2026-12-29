import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CheckCircleIcon, CopyIcon, EnvelopeSimpleIcon, TelegramLogoIcon } from '@phosphor-icons/react'
import type { Api, LinkPreview, Player, User } from '../shared/api.ts'
import { ApiError, request } from './api.ts'
import { miniApp, telegramProof } from './telegram.ts'
import './link.css'

type Source = 'telegram' | 'email'
const botLink = 'https://t.me/vryad4_bot?startapp=link'

function ProfileChoice({
  player,
  source,
  selected,
  onSelect,
}: {
  player: Player
  source: Source
  selected: boolean
  onSelect: () => void
}) {
  const Icon = source === 'telegram' ? TelegramLogoIcon : EnvelopeSimpleIcon
  return (
    <label className="link-choice">
      <span className="link-source">
        <Icon size={18} weight="fill" aria-hidden="true" />
        {source === 'telegram' ? 'Telegram' : 'Почта'}
        <input type="radio" name="keep" value={source} checked={selected} onChange={onSelect} required />
      </span>
      <strong>{player.name}</strong>
      <span className="link-stats">
        <span>
          <b>{player.rating}</b>Эло
        </span>
        <span>
          <b>{player.wins}</b>Победы
        </span>
        <span>
          <b>{player.draws}</b>Ничьи
        </span>
        <span>
          <b>{player.losses}</b>Поражения
        </span>
      </span>
    </label>
  )
}

function SiteCode({ code, onBack }: { code: string; onBack: () => void }) {
  const [copied, setCopied] = useState<boolean | null>(null)

  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <>
      <h3>Одноразовый код для сайта</h3>
      <p className="muted">
        На сайте откройте «Мой профиль» → «Связать с Telegram» и введите код. Он действует 5 минут.
      </p>
      <code className="link-code">{code}</code>
      <p>Никому не сообщайте код. Он даёт доступ к вашему профилю в игре.</p>
      <button className="primary" onClick={copy} aria-live="polite">
        {copied ? <CheckCircleIcon size={20} /> : <CopyIcon size={20} />}
        {copied ? 'Код скопирован' : 'Скопировать код'}
      </button>
      {copied === false && (
        <p role="alert" className="error">
          Выделите код и скопируйте его вручную.
        </p>
      )}
      <button className="secondary" onClick={onBack}>
        Назад
      </button>
    </>
  )
}

function Credentials({ user }: { user: User }) {
  return (
    <>
      {user.telegram ? (
        <>
          <h3>Связать с почтой</h3>
          <p className="muted">
            Введите данные своего профиля на сайте. Затем выберите, какой профиль оставить.
          </p>
          <label>
            Email
            <input
              type="email"
              name="email"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={254}
              placeholder="name@example.ru"
              required
            />
          </label>
        </>
      ) : (
        <>
          <h3>Связать с Telegram</h3>
          <p className="muted">
            Откройте игру в{' '}
            <a href={botLink} target="_blank" rel="noopener noreferrer">
              @vryad4_bot
            </a>{' '}
            и нажмите «Получить код для сайта». Введите его здесь и выберите, какой профиль оставить.
          </p>
          <label>
            Код из Telegram
            <input
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="12 цифр"
              pattern="(?:\s*[0-9]){12}\s*"
              maxLength={18}
              required
            />
          </label>
          <input type="hidden" name="email" autoComplete="username" value={user.email ?? ''} />
        </>
      )}
      <label>
        Пароль от игры
        <input
          name="password"
          type="password"
          autoComplete="current-password"
          minLength={8}
          maxLength={128}
          required
        />
      </label>
      <p className="muted">
        {user.telegram ? 'Пароль от почты здесь не нужен.' : <>Для входа с адресом {user.email}</>}
      </p>
    </>
  )
}

export function LinkProfiles({
  user,
  fromSite,
  onLinked,
  onCancel,
}: {
  user: User
  fromSite?: boolean
  onLinked: (user: User) => void
  onCancel: () => void
}) {
  const [siteCode, setSiteCode] = useState<Api['POST /api/link/code'] | null>(null)
  const [preview, setPreview] = useState<LinkPreview | null>(null)
  const [keep, setKeep] = useState<Source | null>(null)
  const [busy, setBusy] = useState<'code' | 'submit' | null>(null)
  const [error, setError] = useState('')
  const panel = useRef<HTMLDivElement>(null)

  function startOver() {
    setSiteCode(null)
    setPreview(null)
    setKeep(null)
  }

  useEffect(() => {
    const dialog = panel.current?.closest('.dialog')
    dialog?.scrollTo(0, 0)
    const expiresAt = siteCode?.expiresAt ?? preview?.expiresAt
    const timer =
      expiresAt &&
      window.setTimeout(
        () => {
          startOver()
          setError(
            siteCode
              ? 'Код истёк. Получите новый код.'
              : user.telegram
                ? 'Время подтверждения истекло. Введите данные заново.'
                : 'Время подтверждения истекло. Получите новый код в Telegram.',
          )
        },
        Date.parse(expiresAt) - Date.now(),
      )
    return () => {
      if (timer) clearTimeout(timer)
      dialog?.scrollTo(0, 0)
    }
  }, [siteCode, preview, user.telegram])

  async function issueCode() {
    if (busy) return
    setError('')
    setBusy('code')
    try {
      setSiteCode(
        await request<Api['POST /api/link/code']>('/api/link/code', { initData: telegramProof() }),
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось получить код')
    } finally {
      setBusy(null)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || (preview && !keep)) return
    setError('')
    setBusy('submit')
    try {
      if (preview) {
        const result = await request<Api['POST /api/link/confirm']>('/api/link/confirm', {
          token: preview.token,
          keep,
        })
        onLinked(result.user)
      } else {
        const fields = new FormData(event.currentTarget)
        const password = fields.get('password')
        const proof = user.telegram
          ? { initData: telegramProof(), email: String(fields.get('email')).trim(), password }
          : { code: String(fields.get('code')).replace(/\s/g, ''), password, expectedId: user.id }
        setPreview(await request<LinkPreview>('/api/link/preview', proof))
      }
    } catch (err) {
      if (preview && err instanceof ApiError && [401, 403, 409].includes(err.status)) startOver()
      setError(err instanceof Error ? err.message : 'Не удалось связать профили')
    } finally {
      setBusy(null)
    }
  }

  if (user.telegram && !miniApp) {
    return (
      <div className="stack account link-profiles" ref={panel}>
        <h3>Связать с почтой</h3>
        <p className="muted">
          Подтвердите привязку в мини-приложении @vryad4_bot. Откройте его под тем же аккаунтом Telegram,
          введите почту и пароль от игры, затем выберите, какой профиль оставить.
        </p>
        <a className="primary link-open" href={botLink} target="_blank" rel="noopener noreferrer">
          <TelegramLogoIcon size={21} weight="fill" aria-hidden="true" />
          Открыть Telegram
        </a>
        <button className="secondary" onClick={onCancel}>
          Отмена
        </button>
      </div>
    )
  }

  const codeButton = user.telegram && !preview && (
    <button
      type="button"
      className={fromSite ? 'secondary' : 'plain'}
      disabled={!!busy}
      onClick={issueCode}
    >
      <CopyIcon size={20} weight="bold" />
      {busy === 'code' ? 'Получаем код…' : 'Получить код для сайта'}
    </button>
  )

  return (
    <div className="stack account link-profiles" ref={panel}>
      {siteCode ? (
        <SiteCode code={siteCode.code} onBack={() => setSiteCode(null)} />
      ) : (
        <form
          className="stack"
          method="post"
          action={preview ? '/api/link/confirm' : '/api/link/preview'}
          onSubmit={submit}
        >
          {fromSite && codeButton}
          {preview ? (
            <>
              <h3>Какой профиль оставить?</h3>
              <p className="muted">
                Сохранятся имя, рейтинг и статистика выбранного профиля. Второй профиль исчезнет.
                <strong> Отменить это решение нельзя.</strong>
              </p>
              <fieldset className="link-choices" disabled={!!busy} aria-label="Какой профиль оставить?">
                {(['email', 'telegram'] as const).map((source) => (
                  <ProfileChoice
                    key={source}
                    player={preview[source]}
                    source={source}
                    selected={keep === source}
                    onSelect={() => setKeep(source)}
                  />
                ))}
              </fieldset>
              <p className="muted">
                Партии и чаты обоих профилей останутся доступны. Сообщения будут видны под выбранным
                именем. Все остальные сеансы завершатся.
              </p>
            </>
          ) : (
            <Credentials user={user} />
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="profile-actions">
            <button type="button" className="secondary" disabled={!!busy} onClick={onCancel}>
              Отмена
            </button>
            <button type="submit" className="primary" disabled={!!busy || (!!preview && !keep)}>
              {busy === 'submit' ? 'Подождите…' : preview ? 'Связать профили' : 'Продолжить'}
            </button>
          </div>
          {!fromSite && codeButton}
        </form>
      )}
    </div>
  )
}
