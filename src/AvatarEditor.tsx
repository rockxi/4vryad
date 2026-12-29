import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  ArrowLeftIcon,
  ImageSquareIcon,
  MagnifyingGlassMinusIcon,
  MagnifyingGlassPlusIcon,
  TelegramLogoIcon,
  TrashIcon,
} from '@phosphor-icons/react'
import type { User } from '../shared/api'
import { ApiError, request } from './api'
import { Avatar, type AvatarState } from './Avatar'
import './avatar-editor.css'

const path = '/api/profile/avatar'
const size = 512
type Action = 'upload' | 'telegram' | 'remove'
const messages = {
  upload: 'Аватар сохранён',
  telegram: 'Аватар из Telegram загружен',
  remove: 'Аватар удалён',
}

async function readPhoto(file: File) {
  if (file.size > 10 * 1024 * 1024) throw Error('Выберите фото до 10 МБ.')
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
    throw Error('Выберите фото в формате JPEG, PNG или WebP.')
  const image = new Image()
  const url = URL.createObjectURL(file)
  try {
    image.src = url
    await image.decode()
  } catch {
    throw Error('Не удалось открыть фото. Попробуйте другой файл.')
  } finally {
    URL.revokeObjectURL(url)
  }
  return image
}

// Store the centre in source pixels. The crop stays inside the bitmap when
// zoom changes or the preview is resized after rotating the device.
function crop(
  image: HTMLImageElement,
  zoom = 1,
  x = image.naturalWidth / 2,
  y = image.naturalHeight / 2,
) {
  const side = Math.min(image.naturalWidth, image.naturalHeight) / zoom
  const clamp = (v: number, extent: number) => Math.max(side / 2, Math.min(v, extent - side / 2))
  return { image, zoom, side, x: clamp(x, image.naturalWidth), y: clamp(y, image.naturalHeight) }
}

function encode(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob)
        else reject(Error('Не удалось сохранить фото. Попробуйте другой файл.'))
      },
      'image/jpeg',
      0.92,
    )
  })
}

export default function AvatarEditor({
  user,
  back,
  onChange,
}: {
  user: User
  back: () => void
  onChange: (state: AvatarState, message?: string) => void
}) {
  const [photo, setPhoto] = useState<ReturnType<typeof crop>>()
  const [removing, setRemoving] = useState(false)
  const [busy, setBusy] = useState<Action | 'reading'>()
  const [error, setError] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ id: number; x: number; y: number } | null>(null)

  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!photo || !ctx) return
    const { image, side, x, y } = photo
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, size, size)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, x - side / 2, y - side / 2, side, side, 0, 0, size, size)
  }, [photo])

  async function choose(input: HTMLInputElement) {
    const selected = input.files?.[0]
    if (!selected || busy) return
    input.value = ''
    setBusy('reading')
    setError('')
    try {
      setPhoto(crop(await readPhoto(selected)))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось открыть фото')
    } finally {
      setBusy(undefined)
    }
  }

  async function apply(action: Action) {
    if (busy) return
    setBusy(action)
    setError('')
    try {
      let result: AvatarState
      if (action === 'upload') {
        const blob = await encode(canvas.current!)
        result = await request<AvatarState>(path, blob, 'PUT')
      } else if (action === 'telegram') {
        result = await request<AvatarState>(path + '/telegram', {})
      } else {
        result = await request<AvatarState>(path, undefined, 'DELETE')
      }
      onChange(result, messages[action])
    } catch (err) {
      if (action === 'telegram' && err instanceof ApiError && err.status === 404) {
        // An unavailable Telegram photo may have been removed from the server.
        const current = await request<AvatarState>(path).catch(() => null)
        if (current) onChange(current)
      }
      setError(err instanceof Error ? err.message : 'Не удалось изменить аватар')
    } finally {
      setBusy(undefined)
    }
  }

  function move(dx: number, dy: number) {
    setPhoto((p) => (p ? crop(p.image, p.zoom, p.x - dx * p.side, p.y - dy * p.side) : p))
  }

  function keyDown(e: KeyboardEvent) {
    if (busy) return
    const delta = e.shiftKey ? 0.1 : 0.02
    switch (e.key) {
      case 'ArrowLeft':
        move(-delta, 0)
        break
      case 'ArrowRight':
        move(delta, 0)
        break
      case 'ArrowUp':
        move(0, -delta)
        break
      case 'ArrowDown':
        move(0, delta)
        break
      default:
        return
    }
    e.preventDefault()
  }

  return (
    <div className="account stack avatar-editor">
      <div className="avatar-frame">
        {photo ? (
          <>
            <h3>Выберите область фото</h3>
            <canvas
              width={size}
              height={size}
              ref={canvas}
              aria-label="Положение фото"
              tabIndex={0}
              onKeyDown={keyDown}
              onPointerDown={(e) => {
                if (!e.isPrimary || busy || e.button !== 0) return
                e.currentTarget.setPointerCapture(e.pointerId)
                drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
              }}
              onPointerMove={(e) => {
                const start = drag.current
                if (!start || start.id !== e.pointerId || busy) return
                const width = e.currentTarget.clientWidth
                move((e.clientX - start.x) / width, (e.clientY - start.y) / width)
                start.x = e.clientX
                start.y = e.clientY
              }}
              onLostPointerCapture={() => {
                drag.current = null
              }}
            />
          </>
        ) : (
          <>
            <h3>{removing ? 'Удалить аватар?' : 'Аватар профиля'}</h3>
            <Avatar player={user} className="account-avatar avatar-preview" />
            {removing ? (
              <p className="muted">
                Вместо фото появится первая буква имени.
                {user.telegram && ' Фото из Telegram можно будет загрузить вручную.'}
              </p>
            ) : (
              <p className="muted">
                Аватар виден всем посетителям.
                {user.avatarSource === 'telegram' && ' Фото обновляется из Telegram.'}
              </p>
            )}
          </>
        )}
      </div>
      <div className="avatar-actions">
        {photo ? (
          <>
            <p className="muted">Перемещайте фото пальцем, мышью или стрелками.</p>
            <div className="avatar-zoom">
              <MagnifyingGlassMinusIcon weight="bold" />
              <input
                aria-label="Масштаб"
                type="range"
                min={1}
                max={3}
                step={0.01}
                value={photo.zoom}
                aria-valuetext={Math.round(photo.zoom * 100) + '%'}
                disabled={!!busy}
                onChange={(e) =>
                  setPhoto(crop(photo.image, Number(e.currentTarget.value), photo.x, photo.y))
                }
              />
              <MagnifyingGlassPlusIcon weight="bold" />
            </div>
          </>
        ) : (
          !removing && (
            <>
              <div className="avatar-pick">
                <button className="primary" disabled={!!busy} onClick={() => file.current?.click()}>
                  <ImageSquareIcon weight="bold" />
                  {busy === 'reading' ? 'Открываем…' : 'Выбрать фото'}
                </button>
                <input
                  hidden
                  ref={file}
                  type="file"
                  aria-label="Файл аватара"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => void choose(e.currentTarget)}
                />
                <small className="muted">JPEG, PNG или WebP до 10 МБ</small>
              </div>
              {user.telegram && (
                <button className="secondary" disabled={!!busy} onClick={() => void apply('telegram')}>
                  <TelegramLogoIcon weight="fill" />
                  {busy === 'telegram' ? 'Загружаем…' : 'Загрузить из Telegram'}
                </button>
              )}
              {user.avatar && (
                <button
                  className="danger"
                  disabled={!!busy}
                  onClick={() => {
                    setError('')
                    setRemoving(true)
                  }}
                >
                  <TrashIcon weight="bold" />
                  Удалить аватар
                </button>
              )}
            </>
          )
        )}
        {error && (
          <div role="alert" className="error">
            {error}
          </div>
        )}
        {photo || removing ? (
          <div className="profile-actions">
            <button
              className="secondary"
              disabled={!!busy}
              onClick={() => {
                setError('')
                setPhoto(undefined)
                setRemoving(false)
              }}
            >
              Отмена
            </button>
            {removing ? (
              <button className="danger" disabled={!!busy} onClick={() => void apply('remove')}>
                {busy ? 'Удаляем…' : 'Удалить'}
              </button>
            ) : (
              <button className="primary" disabled={!!busy} onClick={() => void apply('upload')}>
                {busy ? 'Сохраняем…' : 'Сохранить'}
              </button>
            )}
          </div>
        ) : (
          <button className="plain" disabled={!!busy} onClick={back}>
            <ArrowLeftIcon weight="bold" />
            Назад
          </button>
        )}
      </div>
    </div>
  )
}
