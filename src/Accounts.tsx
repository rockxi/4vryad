import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react'
import {
  CaretLeftIcon,
  CaretRightIcon,
  CameraIcon,
  CheckCircleIcon,
  ClockCounterClockwiseIcon,
  EyeIcon,
  EyeSlashIcon,
  KeyIcon,
  LinkSimpleIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  ShieldCheckIcon,
  SignOutIcon,
  TelegramLogoIcon,
  TrophyIcon,
  UsersIcon,
} from '@phosphor-icons/react'
import type { Api, ManagedUser, ProfileUpdate, Status, User } from '../shared/api.ts'
import { request } from './api.ts'
import { miniApp } from './telegram'
import { PlayerLink } from './PlayerLink'
import { Avatar, type AvatarState } from './Avatar'
import './accounts.css'
import './profile.css'

const TelegramLogin = lazy(() => import('./TelegramLogin').then((m) => ({ default: m.TelegramLogin })))
const LinkProfiles = lazy(() => import('./LinkProfiles').then((m) => ({ default: m.LinkProfiles })))
const AvatarEditor = lazy(() => import('./AvatarEditor'))

function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'Не удалось связаться с сервером'
}

export function Auth({ onSuccess }: { onSuccess: () => void }) {
  const [telegram, setTelegram] = useState(false)
  const [register, setRegister] = useState(false)
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function selectMode(create: boolean) {
    setRegister(create)
    setVisible(false)
    setError('')
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    setBusy(true)
    setError('')
    try {
      await request(register ? '/api/register' : '/api/login', fields)
      onSuccess()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  if (telegram)
    return (
      <Suspense fallback={<p role="status">Открываем вход через Telegram…</p>}>
        <TelegramLogin onSuccess={onSuccess} onBack={() => setTelegram(false)} />
      </Suspense>
    )
  return (
    <div className="stack account">
      <div className="segments">
        <button aria-pressed={!register} disabled={busy} onClick={() => selectMode(false)}>
          Вход
        </button>
        <button aria-pressed={register} disabled={busy} onClick={() => selectMode(true)}>
          Регистрация
        </button>
      </div>
      {!miniApp && (
        <button type="button" className="secondary" disabled={busy} onClick={() => setTelegram(true)}>
          <TelegramLogoIcon weight="fill" size={21} aria-hidden="true" />
          Войти через Telegram
        </button>
      )}
      <form
        className="stack"
        method="post"
        action={register ? '/api/register' : '/api/login'}
        onSubmit={submit}
      >
        {register && (
          <label>
            Имя
            <input
              name="name"
              type="text"
              autoComplete="nickname"
              minLength={2}
              maxLength={24}
              placeholder="От 2 до 24 символов"
              required
            />
          </label>
        )}
        <label>
          Email
          <input
            name="email"
            type="email"
            autoComplete="username"
            maxLength={254}
            autoCapitalize="none"
            spellCheck={false}
            placeholder="name@example.ru"
            required
          />
        </label>
        <div className="account-password">
          <label>
            Пароль
            <input
              name="password"
              type={visible ? 'text' : 'password'}
              autoComplete={register ? 'new-password' : 'current-password'}
              minLength={8}
              maxLength={128}
              placeholder={register ? 'Не менее 8 символов' : 'Введите пароль'}
              required
            />
          </label>
          <button
            type="button"
            aria-label={visible ? 'Скрыть пароль' : 'Показать пароль'}
            onClick={() => setVisible(!visible)}
          >
            {visible ? <EyeSlashIcon size={22} weight="bold" /> : <EyeIcon size={22} weight="bold" />}
          </button>
        </div>
        <p className="account-privacy">
          {register
            ? 'Создайте отдельный пароль для игры. Имя будет видно в рейтинге.'
            : 'Введите пароль от игры. Пароль от вашей почты здесь не нужен.'}
          <a href="/privacy.html" target="_blank" rel="noopener noreferrer">
            Политика конфиденциальности
          </a>
        </p>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <button className="primary" disabled={busy} type="submit">
          {busy ? 'Подождите…' : register ? 'Создать аккаунт' : 'Войти'}
        </button>
        {!register && (
          <a
            className="account-help"
            href="mailto:agentsmith226@gmail.com"
            title="Написать администратору на agentsmith226@gmail.com"
          >
            Забыли пароль?
          </a>
        )}
      </form>
    </div>
  )
}

function AccountLogin({ user }: { user: User }) {
  return (
    <>
      {user.email && <div className="muted">{user.email}</div>}
      {user.telegram && (
        <div className="muted account-telegram">
          <TelegramLogoIcon weight="fill" size={17} aria-hidden="true" />
          Вход через Telegram
        </div>
      )}
    </>
  )
}

export function Profile({
  user,
  startLink,
  onChange,
  onAvatarChange,
  onAdmin,
  onLogout,
}: {
  user: User
  startLink?: boolean
  onChange: (user: User) => void
  onAvatarChange: (photo: AvatarState) => void
  onAdmin: () => void
  onLogout: () => void
}) {
  const canLink = !user.email || !user.telegram
  const [editing, setEditing] = useState<'name' | 'password' | 'link' | 'avatar' | null>(
    startLink && canLink ? 'link' : null,
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  function edit(field: typeof editing) {
    setEditing(field)
    setError('')
    setNotice('')
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if ((editing !== 'name' && editing !== 'password') || busy) return
    const fields = new FormData(event.currentTarget)
    const name = String(fields.get('name') ?? '').trim()
    const newPassword = String(fields.get('newPassword') ?? '')
    if (editing === 'name' && name.length < 2) {
      setError('Введите имя длиной от 2 до 24 символов.')
      return
    }
    if (editing === 'password' && newPassword !== fields.get('repeatPassword')) {
      setError('Новые пароли не совпадают.')
      return
    }
    const changes: ProfileUpdate =
      editing === 'name'
        ? { name }
        : { currentPassword: String(fields.get('currentPassword') ?? ''), newPassword }
    setError('')
    setBusy(true)
    try {
      const result = await request<Api['PATCH /api/profile']>('/api/profile', changes, 'PATCH')
      onChange(result.user)
      setEditing(null)
      setNotice(editing === 'name' ? 'Имя сохранено' : 'Пароль изменён')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  if (editing === 'avatar') {
    return (
      <Suspense fallback={<p role="status">Открываем редактор…</p>}>
        <AvatarEditor
          user={user}
          back={() => edit(null)}
          onChange={(photo, confirmation) => {
            onAvatarChange(photo)
            if (confirmation) {
              setEditing(null)
              setNotice(confirmation)
            }
          }}
        />
      </Suspense>
    )
  }

  if (editing === 'link') {
    return (
      <Suspense fallback={<p role="status">Загружаем настройки профиля…</p>}>
        <LinkProfiles
          user={user}
          fromSite={startLink}
          onCancel={() => edit(null)}
          onLinked={(linked) => {
            onChange(linked)
            setEditing(null)
            setNotice('Профили связаны. Теперь можно входить по почте и через Telegram.')
          }}
        />
      </Suspense>
    )
  }

  return (
    <div className="stack account">
      <div className="account-person">
        <Avatar player={user} className="account-avatar" />
        <div>
          <strong>{user.name}</strong>
          <AccountLogin user={user} />
          {!editing && (
            <button type="button" className="avatar-open" onClick={() => edit('avatar')}>
              <CameraIcon weight="fill" />
              Изменить аватар
            </button>
          )}
        </div>
      </div>
      {editing ? (
        <form className="stack profile-form" method="post" action="/api/profile" onSubmit={save}>
          {editing === 'name' ? (
            <label>
              Имя
              <input
                name="name"
                autoComplete="nickname"
                defaultValue={user.name}
                minLength={2}
                maxLength={24}
                autoFocus
                required
              />
            </label>
          ) : (
            <>
              <input type="hidden" name="email" autoComplete="username" value={user.email ?? ''} />
              <label>
                Текущий пароль
                <input
                  type="password"
                  name="currentPassword"
                  autoComplete="current-password"
                  maxLength={128}
                  autoFocus
                  required
                />
              </label>
              <label>
                Новый пароль
                <input
                  type="password"
                  name="newPassword"
                  autoComplete="new-password"
                  placeholder="Не менее 8 символов"
                  minLength={8}
                  maxLength={128}
                  required
                />
              </label>
              <label>
                Повторите новый пароль
                <input
                  type="password"
                  name="repeatPassword"
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={128}
                  required
                />
              </label>
              <p className="muted">После смены пароля на других устройствах нужно будет войти заново.</p>
            </>
          )}
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          <div className="profile-actions">
            <button type="button" className="secondary" disabled={busy} onClick={() => edit(null)}>
              Отмена
            </button>
            <button type="submit" className="primary" disabled={busy}>
              {busy ? 'Сохраняем…' : 'Сохранить'}
            </button>
          </div>
        </form>
      ) : (
        <>
          {notice && (
            <div className="profile-notice" role="status">
              <CheckCircleIcon size={20} weight="bold" />
              {notice}
            </div>
          )}
          <div className="profile-options">
            <button className="plain" onClick={() => edit('name')}>
              <PencilSimpleIcon size={19} weight="bold" />
              Изменить имя
            </button>
            {user.email && (
              <button className="plain" onClick={() => edit('password')}>
                <KeyIcon size={19} weight="bold" />
                Сменить пароль
              </button>
            )}
            {canLink && (
              <button className="plain profile-link" onClick={() => edit('link')}>
                <LinkSimpleIcon size={19} weight="bold" />
                {user.telegram ? 'Связать с почтой' : 'Связать с Telegram'}
              </button>
            )}
            {user.telegram && (
              <a
                className="plain profile-link"
                href="https://t.me/vryad4_bot?start=notifications"
                target="_blank"
                rel="noopener noreferrer"
              >
                <TelegramLogoIcon size={19} weight="fill" />
                Уведомления в Telegram
              </a>
            )}
          </div>
          <div className="account-stats">
            <div className="account-score">
              <TrophyIcon weight="fill" size={24} /> Рейтинг Эло <b>{user.rating}</b>
            </div>
            <div>
              <strong>{user.wins}</strong>Победы
            </div>
            <div>
              <strong>{user.draws}</strong>Ничьи
            </div>
            <div>
              <strong>{user.losses}</strong>Поражения
            </div>
          </div>
          <PlayerLink
            id={user.id}
            name={user.name}
            className="secondary my-history"
            label="История партий и турниров"
          >
            <ClockCounterClockwiseIcon weight="bold" />
            История партий и турниров
          </PlayerLink>
          {user.admin && (
            <button className="primary" onClick={onAdmin}>
              <UsersIcon size={22} weight="bold" />
              Пользователи
            </button>
          )}
          <button className="secondary" onClick={onLogout}>
            <SignOutIcon size={21} weight="bold" />
            Выйти из аккаунта
          </button>
        </>
      )}
    </div>
  )
}

function useList<T>(path: string, delay = 0) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const retry = () => setAttempt((n) => n + 1)

  useEffect(() => {
    let active = true
    setError('')
    setData(undefined)
    const timer = setTimeout(() => {
      request<T>(path)
        .then((value) => {
          if (active) setData(value)
        })
        .catch((err) => {
          if (active) setError(errorText(err))
        })
    }, delay)
    return () => {
      clearTimeout(timer)
      active = false
    }
  }, [path, delay, attempt])

  const notice = error ? (
    <div className="stack">
      <div role="alert" className="error">
        {error}
      </div>
      <button onClick={retry} className="secondary">
        Попробовать снова
      </button>
    </div>
  ) : (
    !data && (
      <div className="muted" role="status">
        Загрузка…
      </div>
    )
  )
  return { data, setData, retry, notice }
}

export function Leaderboard({ user }: { user: User | null }) {
  const { data, notice } = useList<Api['GET /api/leaderboard']>('/api/leaderboard')
  if (!data) return notice
  return (
    <div className="stack account">
      <div className="muted">
        На старте у каждого игрока 1200 очков Эло. Партии без рейтинга учитываются в статистике, но не
        меняют число очков.
      </div>
      {!data.players.length ? (
        <div className="account-empty">
          <TrophyIcon weight="duotone" size={48} />В рейтинге пока нет игроков
        </div>
      ) : (
        <table className="account-leaders">
          <thead>
            <tr>
              <th scope="col" aria-label="Место">
                №
              </th>
              <th scope="col">Игрок</th>
              <th scope="col">Игр</th>
              <th scope="col">Побед</th>
              <th scope="col">Эло</th>
            </tr>
          </thead>
          <tbody>
            {data.players.map((player, i) => {
              const me = user?.id === player.id
              return (
                <tr key={player.id} aria-current={me ? 'true' : undefined}>
                  <td>
                    <span>{i + 1}</span>
                  </td>
                  <th scope="row">
                    <PlayerLink id={player.id} name={player.name}>
                      <Avatar player={player} className="list-avatar" />
                      <bdi>
                        {player.name}
                        {me && <em> (вы)</em>}
                      </bdi>
                    </PlayerLink>
                  </th>
                  <td>{player.wins + player.draws + player.losses}</td>
                  <td>{player.wins}</td>
                  <td>{player.rating}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </div>
  )
}

const states = { active: 'Активен', blocked: 'Заблокирован', inactive: 'Деактивирован' }
const pageSize = 8
type Action = Status | 'delete'
type Confirmation = { user: ManagedUser; action: Action; label: string }

export function Admin() {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [pending, setPending] = useState<Confirmation>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const path =
    '/api/admin/users?q=' +
    encodeURIComponent(query.trim()) +
    '&offset=' +
    page * pageSize +
    '&limit=' +
    pageSize
  const { data, setData, retry, notice } = useList<Api['GET /api/admin/users']>(path, query ? 240 : 0)

  function navigate(nextPage: number, search = query) {
    setPending(undefined)
    setError('')
    setQuery(search)
    setPage(nextPage)
  }

  async function confirm() {
    if (!pending || !data || busy) return
    const { user, action } = pending
    const url = '/api/admin/users/' + user.id
    setBusy(true)
    setError('')
    try {
      if (action === 'delete') {
        await request(url, {}, 'DELETE')
        if (page && data.users.length === 1) setPage(page - 1)
        else retry()
      } else {
        const updated = await request<Api['PATCH /api/admin/users/:id']>(
          url,
          { status: action },
          'PATCH',
        )
        setData({
          ...data,
          users: data.users.map((item) => (item.id === user.id ? updated.user : item)),
        })
      }
      setPending(undefined)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  function actionButton(user: ManagedUser, action: Action, label: string) {
    return (
      <button
        disabled={busy}
        className={action === 'delete' ? 'danger' : 'secondary'}
        onClick={() => {
          setError('')
          setPending({ user, action, label })
        }}
      >
        {label}
      </button>
    )
  }

  return (
    <div className="stack account">
      <div className="account-search">
        <MagnifyingGlassIcon size={21} weight="bold" />
        <input
          type="search"
          autoComplete="off"
          placeholder="Поиск по имени или почте"
          aria-label="Поиск по имени или почте"
          disabled={busy}
          value={query}
          maxLength={254}
          onChange={(e) => navigate(0, e.target.value)}
        />
      </div>
      {notice}
      {data &&
        (data.users.length ? (
          <>
            <div className="account-pages">
              <span className="muted">
                {page * pageSize + 1}–{page * pageSize + data.users.length} из {data.total}
              </span>
              {data.total > pageSize && (
                <>
                  <button
                    className="secondary"
                    disabled={busy || !page}
                    aria-label="Назад"
                    onClick={() => navigate(page - 1)}
                  >
                    <CaretLeftIcon size={19} weight="bold" />
                  </button>
                  <button
                    className="secondary"
                    disabled={busy || (page + 1) * pageSize >= data.total}
                    aria-label="Вперёд"
                    onClick={() => navigate(page + 1)}
                  >
                    <CaretRightIcon size={19} weight="bold" />
                  </button>
                </>
              )}
            </div>
            <ul className="account-list">
              {data.users.map((user) => (
                <li key={user.id}>
                  <div className="account-heading">
                    {user.avatar && <Avatar player={user} className="list-avatar" />}
                    <strong>{user.name}</strong>
                    {user.admin ? (
                      <ShieldCheckIcon weight="fill" aria-label="Администратор" size={22} />
                    ) : (
                      <span className={'account-status ' + user.status}>{states[user.status]}</span>
                    )}
                  </div>
                  <AccountLogin user={user} />
                  {!user.admin &&
                    (pending?.user.id === user.id ? (
                      <div className="account-confirm">
                        <div role="alert">
                          {pending.label} аккаунт?{' '}
                          {pending.action === 'delete'
                            ? 'Вернуть данные будет невозможно.'
                            : pending.action === 'active'
                              ? 'Игрок снова сможет войти.'
                              : 'Игрок выйдет из аккаунта на всех устройствах. Текущая партия отменится.'}
                        </div>
                        {error && (
                          <div className="error" role="alert">
                            {error}
                          </div>
                        )}
                        <div className="account-actions">
                          <button
                            disabled={busy}
                            autoFocus
                            className="secondary"
                            onClick={() => setPending(undefined)}
                          >
                            Отмена
                          </button>
                          <button
                            disabled={busy}
                            className={pending.action === 'active' ? 'secondary' : 'danger'}
                            onClick={confirm}
                          >
                            Подтвердить
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="account-actions">
                        {user.status === 'blocked'
                          ? actionButton(user, 'active', 'Разблокировать')
                          : actionButton(user, 'blocked', 'Заблокировать')}
                        {user.status === 'inactive'
                          ? actionButton(user, 'active', 'Активировать')
                          : actionButton(user, 'inactive', 'Деактивировать')}
                        {actionButton(user, 'delete', 'Удалить')}
                      </div>
                    ))}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <div className="muted">Пользователи не найдены</div>
        ))}
    </div>
  )
}
