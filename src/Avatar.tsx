import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import type { User } from '../shared/api'
import { request } from './api'
import './avatar.css'

export type AvatarState = Pick<User, 'avatar' | 'avatarSource'>

export function Avatar({
  player,
  className = '',
}: {
  player: { name: string; avatar?: string | null }
  className?: string
}) {
  const [failed, setFailed] = useState<string>()
  const { avatar, name } = player
  return (
    <i aria-hidden="true" className={'avatar ' + className}>
      {avatar && avatar !== failed ? (
        <img
          key={avatar}
          src={avatar}
          alt=""
          loading="lazy"
          draggable={false}
          onError={() => setFailed(avatar)}
        />
      ) : (
        Array.from(name.trim())[0]?.toLocaleUpperCase('ru')
      )}
    </i>
  )
}

// Telegram photo sync runs after authentication. Avoid delaying sign-in or
// replacing a newer upload with an older response.
export function useAvatarSync(
  user: User | null,
  profileOpen: boolean,
  setUser: Dispatch<SetStateAction<User | null>>,
) {
  const { id, telegram, avatarSource, avatar } = user ?? {}
  useEffect(() => {
    const syncing = telegram && (avatarSource === 'auto' || avatarSource === 'telegram')
    if (!id || (!profileOpen && !syncing)) return
    const controller = new AbortController()
    const delays = syncing ? [900, 2000, 4000] : []
    let timer: number
    async function refresh() {
      const { signal } = controller
      try {
        const photo = await request<AvatarState>('/api/profile/avatar', undefined, 'GET', signal)
        if (signal.aborted) return
        if (photo.avatar !== avatar || photo.avatarSource !== avatarSource) {
          setUser((u) =>
            u && u.id === id && u.avatar === avatar && u.avatarSource === avatarSource
              ? { ...u, ...photo }
              : u,
          )
          return
        }
      } catch {
        // Keep the last known photo when the avatar service is offline.
      }
      const delay = delays.shift()
      if (!signal.aborted && delay) timer = window.setTimeout(refresh, delay)
    }
    timer = window.setTimeout(refresh, profileOpen ? 0 : 600)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [id, avatarSource, avatar, profileOpen, telegram, setUser])
}
