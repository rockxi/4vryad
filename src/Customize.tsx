import {
  PaletteIcon,
  CircleIcon,
  HexagonIcon,
  SquareIcon,
  DownloadSimpleIcon,
  XIcon,
  UploadSimpleIcon,
  ArrowCounterClockwiseIcon,
} from '@phosphor-icons/react'
import { defaultModel, type ChipModel, type Skin } from './board/Board3D'
import { downloadModel } from './board/stl'
import { useState } from 'react'
import { looks } from './Looks'
export type Theme = 'sky' | 'dawn' | 'night' | 'custom' | Exclude<Skin, 'classic'>

interface Props {
  skin: Skin
  chooseSkin: () => void
  model: ChipModel
  change: (m: ChipModel) => void
  theme: Theme
  setTheme: (t: Theme) => void
  upload: (data: string) => void
  custom: string
  close: () => void
}
export function Customize({
  skin,
  chooseSkin,
  model,
  change,
  theme,
  setTheme,
  custom,
  upload,
  close,
}: Props) {
  const [error, setError] = useState('')
  async function photo(file?: File) {
    if (!file) return
    try {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 15 * 1024 * 1024)
        throw Error()
      const img = await createImageBitmap(file)
      const scale = Math.min(1, 1920 / Math.max(img.width, img.height))
      const canvas = document.createElement('canvas')
      canvas.width = img.width * scale
      canvas.height = img.height * scale
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
      img.close()
      upload(canvas.toDataURL('image/jpeg', 0.8))
      setTheme('custom')
      setError('')
    } catch {
      setError('Выберите JPEG, PNG или WebP до 15 МБ')
    }
  }
  return (
    <section className="panel stack customize">
      <div className="row">
        <h1>Оформление</h1>
        <button className="close" aria-label="Закрыть оформление" onClick={close}>
          <XIcon weight="bold" />
        </button>
      </div>
      <button className="secondary current-look" onClick={chooseSkin}>
        <PaletteIcon weight="fill" />
        Тема · {looks[skin].name}
      </button>
      <div className="field">
        <h3>Фон</h3>
        <div className="options">
          {([looks[skin].bg, 'dawn', 'night'] as const).map((v, i) => (
            <button aria-pressed={theme === v} key={v} onClick={() => setTheme(v)}>
              <i className={'swatch ' + v} />
              {[skin === 'classic' ? 'Небо' : 'В стиле темы', 'Закат', 'Ночь'][i]}
            </button>
          ))}
        </div>
        <div className="inline file">
          {custom && (
            <button
              onClick={() => setTheme('custom')}
              aria-label="Мой фон"
              aria-pressed={theme === 'custom'}
            >
              <i className="swatch" style={{ backgroundImage: 'url(' + custom + ')' }} />
            </button>
          )}
          <label className="plain">
            <UploadSimpleIcon weight="bold" />
            Загрузить фон
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(e) => void photo(e.target.files?.[0])}
            />
          </label>
        </div>
        {error && <p className="error">{error}</p>}
      </div>
      <div className="field">
        <h3>Модель фишки</h3>
        <div className="options">
          {(['round', 'hex', 'square'] as const).map((shape, i) => {
            const Icon = [CircleIcon, HexagonIcon, SquareIcon][i]
            return (
              <button
                key={shape}
                onClick={() => change({ ...model, shape })}
                aria-pressed={model.shape === shape}
              >
                <Icon weight="duotone" />
                {['Круг', 'Гексагон', 'Квадрат'][i]}
              </button>
            )
          })}
        </div>
      </div>
      {(['width', 'bevel'] as const).map((key) => (
        <label key={key}>
          <span className="row">
            {key === 'width' ? 'Ширина' : 'Скругление'}
            <b>{model[key]}%</b>
          </span>
          <input
            type="range"
            min={key === 'width' ? 80 : 0}
            max={key === 'width' ? 105 : 100}
            value={model[key]}
            onChange={(e) => change({ ...model, [key]: +e.target.value })}
          />
        </label>
      ))}
      <button className="plain stl" onClick={() => downloadModel(model, skin)}>
        <DownloadSimpleIcon weight="bold" />
        Скачать фишку в STL
      </button>
      <div className="inline">
        <button
          className="secondary"
          aria-label="Сбросить оформление"
          title="Сбросить оформление"
          onClick={() => {
            setTheme(looks[skin].bg)
            change(defaultModel)
          }}
        >
          <ArrowCounterClockwiseIcon weight="bold" />
        </button>
        <button className="primary" onClick={close}>
          Готово
        </button>
      </div>
    </section>
  )
}
