import { useLayoutEffect, useRef, useState } from 'react'
import type { Board, Color, Point } from '../../shared/game.ts'
import { palette, type ChipModel } from './geometry.ts'
import { type Skin, boardStyles, isClassic } from './skins.ts'
import { createScene } from './scene.ts'
import './board.css'

export type { Skin } from './skins.ts'
export { defaultModel, type ChipModel } from './geometry.ts'

export type Board3DProps = {
  board: Board
  color: Color
  onPlay?: (cell: number) => void
  line: Point[]
  lastCell?: number | null
  skin?: Skin
  mode?: 1 | 2 | 3 | 4
  model: ChipModel
  view: { type: 'reset' | 'top'; id: number }
}

function FlatBoard({ board, onPlay, line, lastCell, model, skin = 'classic' }: Board3DProps) {
  const colors = isClassic(skin) ? palette : boardStyles[skin].palette
  return (
    <div className="flat-board" data-board={skin} aria-label="Игровое поле, вид сверху">
      <div>
        {board.map((stack, cell) => {
          const winning = line.some((p) => p.cell === cell)
          const label = stack.map((c) => (c === 'white' ? 'белая' : 'чёрная')).join(', ')
          return (
            <button
              key={cell}
              aria-label={`Ряд ${Math.floor(cell / 5) + 1}, столбец ${(cell % 5) + 1}, ${label || 'пусто'}`}
              type="button"
              disabled={!onPlay || stack.length >= 5}
              onClick={() => onPlay?.(cell)}
              style={{
                borderColor: '#' + colors[cell % 5].toString(16).padStart(6, '0'),
                outline: winning
                  ? '4px solid #ffb300'
                  : cell === lastCell
                    ? '2px solid #0283fc'
                    : undefined,
              }}
            >
              {stack.map((color, level) => (
                <span
                  key={level}
                  className={color}
                  style={{
                    bottom: `${level * 10}%`,
                    width: `${model.width * (1 - stack.length * 0.065)}%`,
                    borderRadius: model.shape === 'square' ? '20%' : '50%',
                    clipPath:
                      model.shape === 'hex'
                        ? 'polygon(25% 0,75% 0,100% 50%,75% 100%,25% 100%,0 50%)'
                        : undefined,
                  }}
                />
              ))}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export default function Board3D(props: Board3DProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const scene = useRef<ReturnType<typeof createScene> | null>(null)
  const [flat, setFlat] = useState(false)

  useLayoutEffect(() => {
    const element = canvas.current
    if (!element || flat) return
    const fallback = () => setFlat(true)
    if (!element.getContext('webgl2', { alpha: true, antialias: true })) {
      fallback()
      return
    }
    element.addEventListener('webglcontextlost', fallback)
    scene.current = createScene(element, props)
    return () => {
      element.removeEventListener('webglcontextlost', fallback)
      scene.current?.dispose()
      scene.current = null
    }
  }, [flat])

  useLayoutEffect(() => {
    scene.current?.update(props)
  })
  if (flat) return <FlatBoard {...props} />
  return (
    <canvas
      ref={canvas}
      className="board-scene"
      tabIndex={props.onPlay ? 0 : -1}
      aria-label={
        'Игровое поле 5 на 5. Потяните, чтобы повернуть.' +
        (props.onPlay ? ' Для хода нажмите на ячейку или выберите её стрелками и нажмите Enter.' : '')
      }
    />
  )
}
