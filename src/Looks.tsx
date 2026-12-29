import { CheckCircleIcon, SlidersHorizontalIcon, XIcon } from '@phosphor-icons/react'
import type { Skin } from './board/Board3D'
export const looks = {
  classic: { name: 'Классика', bg: 'sky', accent: '#239bfa' },
  cyber: { name: 'Киберпанк', bg: 'cyber', accent: '#091534' },
  construct: { name: 'Конструктивизм', bg: 'construct', accent: '#f3e2c7' },
  nordic: { name: 'Скандинавский', bg: 'nordic', accent: '#e9dfc8' },
  bricks: { name: 'Лего', bg: 'bricks', accent: '#ffce00' },
} as const

export function Wordmark({ skin }: { skin: Skin }) {
  return (
    <span aria-hidden="true" className="wordmark" data-art={skin}>
      <b>4</b>
      <strong>{skin === 'nordic' ? 'в ряд' : 'В РЯД'}</strong>
      <i>3D</i>
    </span>
  )
}
export function Looks({
  skin,
  change,
  close,
  edit,
}: {
  skin: Skin
  change: (v: Skin) => void
  close: () => void
  edit: () => void
}) {
  return (
    <section className="panel stack looks">
      <div className="row">
        <h1>Тема игры</h1>
        <button className="close" aria-label="Закрыть темы" onClick={close}>
          <XIcon weight="bold" />
        </button>
      </div>
      <div className="look-list">
        {(Object.keys(looks) as Skin[]).map((k) => (
          <button
            className={'look look-' + k}
            key={k}
            aria-pressed={skin === k}
            onClick={() => change(k)}
            aria-label={looks[k].name}
          >
            <span className="look-sample">
              <Wordmark skin={k} />
            </span>
            <span>{looks[k].name}</span>
            {skin === k && <CheckCircleIcon weight="fill" />}
          </button>
        ))}
      </div>
      <button className="plain" onClick={edit}>
        <SlidersHorizontalIcon weight="bold" />
        Фон и фишки
      </button>
      <button className="primary" onClick={close}>
        Готово
      </button>
    </section>
  )
}
