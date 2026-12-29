import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three'
import type { Color } from '../../shared/game.ts'

export type ChipModel = { shape: 'round' | 'square' | 'hex'; width: number; bevel: number }
export const defaultModel: ChipModel = { shape: 'round', width: 100, bevel: 45 }
export const palette = [0xff3247, 0xffb300, 0x00be81, 0x00a1ff, 0x9a52ed]
export const pitch = 0.41
export const cellX = (cell: number) => (cell % 5) - 2
export const cellZ = (cell: number) => Math.floor(cell / 5) - 2.15
export const chipOrigin = (cell: number, level: number) =>
  new Vector3(cellX(cell), 0.025 + pitch * level, cellZ(cell))

// Profile rings run from the lower outside edge up to the centre of the lid.
// Explicit normals let very small fillets pick up long, smooth reflections.
type Section = [radius: number, y: number, normalAngle: number, paint: number, ao?: number]
type Path = [x: number, z: number, nx: number, nz: number][]
const rad = Math.PI / 180

function outline(sides = 1, rounding = 1): Path {
  const path: Path = []
  const steps = sides === 1 ? 72 : 12
  for (let corner = 0; corner < sides; corner++) {
    const angle = ((corner + 0.5) * Math.PI * 2) / sides
    const x = (1 - rounding) * Math.cos(angle)
    const z = (1 - rounding) * Math.sin(angle)
    for (let i = 0; i <= steps; i++) {
      const a = ((corner + i / steps) * Math.PI * 2) / sides
      const nx = Math.cos(a),
        nz = Math.sin(a)
      path.push([x + nx * rounding, z + nz * rounding, nx, nz])
    }
  }
  if (sides === 1) path.pop() // close the circle at index 0, avoiding a duplicate seam
  return path
}

const circle = outline()
const box = outline(4)
const shapes = { round: circle, square: outline(4, 0.42), hex: outline(6, 0.22) }

// Bake all stationary parts into one draw call. A rounded box is a circle
// stretched by straight sections between the four quarter-circle corners.
class Parts {
  positions: number[] = []
  normals: number[] = []
  paints: number[] = []
  indices: number[] = []

  add(x: number, z: number, rows: Section[], gloss: number, shape = circle, dx = 0, dz = 0) {
    const n = shape.length
    for (let k = 0; k < rows.length; k++) {
      const [radius, y, angle, rgb, shade = 1] = rows[k]
      const offset = this.positions.length / 3
      const horizontal = Math.cos(rad * angle)
      for (let i = 0; i < n; i++) {
        const [px, pz, nx, nz] = shape[i]
        const quarter = Math.floor((4 * i) / n)
        const sx = quarter === 0 || quarter === 3 ? dx : -dx
        const sz = quarter < 2 ? dz : -dz
        this.positions.push(x + sx + radius * px, y, z + sz + radius * pz)
        this.normals.push(nx * horizontal, Math.sin(rad * angle), nz * horizontal)
        this.paints.push(
          ((rgb >> 16) * shade) / 255,
          (((rgb >> 8) & 255) * shade) / 255,
          ((rgb & 255) * shade) / 255,
          gloss,
        )
        if (k) {
          const a = offset + i,
            b = offset + ((i + 1) % n)
          // Zero-radius rings are triangle fans, sharing one centre vertex.
          if (rows[k - 1][0] === 0) this.indices.push(a, b, offset - n)
          else if (radius === 0) this.indices.push(a - n, offset, b - n)
          else this.indices.push(a - n, a, b - n, a, b, b - n)
        }
      }
    }
    // Flat rectangular lid enclosed by the innermost profile.
    if (dx > 0 || dz > 0) {
      const offset = this.positions.length / 3 - n
      for (let i = 2; i < n; i++) this.indices.push(offset, offset + i, offset + i - 1)
    }
  }

  finish() {
    const geom = new BufferGeometry()
    geom.setAttribute('position', new Float32BufferAttribute(this.positions, 3))
    geom.setAttribute('normal', new Float32BufferAttribute(this.normals, 3))
    geom.setAttribute('paint', new Float32BufferAttribute(this.paints, 4))
    geom.setIndex(this.indices)
    return geom
  }
}

export function boardGeometry() {
  const parts = new Parts()
  const top = 0xf7faff
  const base = 0xb6ceed
  parts.add(
    0,
    0,
    [
      [0.17, -0.395, -90, base, 0.72],
      [0.245, -0.372, -54, base],
      [0.296, -0.311, -19, base],
      [0.304, -0.27, -2, base],
      [0.312, -0.12, -2, 0xd4e4fa],
      [0.309, -0.108, 28, base],
      [0.31, -0.106, 58, 0x6981a1],
      [0.31, -0.089, 0, 0x516a86],
      [0.314, -0.083, -30, 0xe2eefa],
      [0.32, -0.07, 0, top],
      [0.314, -0.043, 25, top],
      [0.299, -0.021, 45, top],
      [0.276, -0.006, 68, top],
      [0.25, 0, 90, top],
    ],
    0.15,
    box,
    2.32,
    2.43,
  )
  for (let cell = 0; cell < 25; cell++) {
    const hue = palette[cell % 5]
    parts.add(
      cellX(cell),
      cellZ(cell),
      [
        [0.441, 0.001, 90, top],
        [0.404, 0.001, 90, 0xe3ebfa],
        [0.394, 0.001, 90, 0x99adc9],
        [0.388, 0.002, 4, hue, 0.65],
        [0.384, 0.019, 24, hue],
        [0.373, 0.033, 46, hue],
        [0.356, 0.04, 79, hue, 1.05],
        [0.345, 0.041, 96, hue],
        [0.325, 0.035, 126, hue],
        [0.312, 0.019, 154, hue, 0.87],
        [0.31, 0.003, 179, hue, 0.7],
        [0.307, 0.003, 90, 0x8297b8],
        [0.287, 0.004, 90, 0xb6c7df],
        [0.258, 0.005, 90, 0xe3ecf9],
        [0, 0.005, 90, 0xeef5ff],
      ],
      0.48,
    )
  }
  for (let i = 0; i < 4; i++) {
    const x = 0.69 + i * 0.37
    const plastic = 0xbfd4eb
    parts.add(
      x,
      2.5,
      [
        [0.055, 0.002, 90, 0xd1dff1],
        [0.048, 0.004, 90, 0x697f9d],
        [0.046, 0.012, 0, 0x879ab4],
        [0.042, 0.033, 20, plastic],
        [0.028, 0.044, 90, plastic],
      ],
      0.24,
      box,
      0.091,
      0.024,
    )
    parts.add(
      x,
      2.345,
      [
        [0.024, 0.001, 90, 0x859dbb],
        [0.018, 0.004, 90, 0x95a8c1],
      ],
      0.25,
      box,
      0.057,
      0,
    )
  }
  parts.add(
    2.265,
    2.442,
    [
      [0.168, 0.001, 90, top],
      [0.153, 0.001, 90, 0x9aaac0],
      [0.145, 0.004, 8, 0xcd1837],
      [0.142, 0.036, 19, 0xff3246],
      [0.13, 0.051, 45, 0xff4251],
      [0.118, 0.056, 90, 0xff475a],
      [0, 0.056, 90, 0xff3745],
    ],
    0.5,
  )
  return parts.finish()
}

export function indicatorGeometry() {
  const lamp = new Parts()
  lamp.add(
    0,
    0,
    [
      [0.023, 0.005, 35, 0x008b69],
      [0.018, 0.012, 90, 0x09eaa0],
    ],
    0.55,
    box,
    0.057,
  )
  return lamp.finish()
}

export function chipRadius(model: ChipModel) {
  return ((model.shape === 'round' ? 0.308 : 0.341) * model.width) / 100
}

export function chipGeometry(model: ChipModel, color: Color) {
  const parts = new Parts()
  const r = chipRadius(model)
  const b = 0.012 + model.bevel * 0.0008
  const c = color === 'white' ? 0xfdfdfb : 0x18202c
  const edge = color === 'white' ? 0xc4d1e4 : 0x111720
  parts.add(
    0,
    0,
    [
      [0, 0, -90, edge],
      [r - b, 0, -90, edge, 0.74],
      [r - b * 0.3, b * 0.3, -45, edge],
      [r, b, 0, c, 0.8],
      [r, b + 0.04, 0, c, 0.965],
      [r, pitch - b - 0.012, 0, c],
      [r - b * 0.08, pitch - b * 0.62 - 0.012, 22, c],
      [r - b * 0.3, pitch - b * 0.3 - 0.012, 45, c],
      [r - b * 0.62, pitch - b * 0.08 - 0.012, 68, c],
      [r - b, pitch - 0.012, 90, c],
      [r - b - 0.009, pitch - 0.012, 95, c],
      [r - b - 0.016, pitch - 0.02, 120, edge, 0.85],
      [r - b - 0.023, pitch - 0.012, 62, c],
      [r - b - 0.033, pitch - 0.009, 88, c],
      [0, pitch - 0.01, 90, c],
    ],
    color === 'black' ? 0.68 : 0.31,
    shapes[model.shape],
  )
  return parts.finish()
}
