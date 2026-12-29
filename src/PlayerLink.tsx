import { createContext, useContext, type ReactNode } from 'react'
import './player-link.css'

export interface PlayerPage {
  id: string
  tab: 'games' | 'tournaments'
  page: number
  selected?: string
  replay?: { code: string; round: number; isPrivate?: boolean }
}

export function profileLink(): PlayerPage | undefined {
  const search = new URLSearchParams(location.search)
  const id = search.get('player')
  if (!id || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return
  const game = /^([A-Z0-9]{6})\.([1-9]\d{0,8})$/.exec(search.get('game') || '')
  return {
    id,
    tab: 'games',
    page: 0,
    replay: game ? { code: game[1], round: Number(game[2]) } : undefined,
  }
}

export const PlayerNavigation = createContext<(id: string) => void>(() => {})
export function PlayerLink({
  id,
  name,
  className = '',
  label,
  children,
}: {
  id: string | null
  name: string
  className?: string
  label?: string
  children?: ReactNode
}) {
  const visit = useContext(PlayerNavigation)
  if (!id) return <>{children ?? name}</>
  const title = label || 'Профиль игрока ' + name
  return (
    <button
      type="button"
      className={'player-link ' + className}
      aria-label={title}
      title={title}
      onClick={() => visit(id)}
    >
      {children ?? name}
    </button>
  )
}
