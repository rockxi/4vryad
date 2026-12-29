import { BufferGeometry, Float32BufferAttribute } from 'three'

// Profile rings run from the lower outside edge up to the centre of the lid.
// Explicit normals let very small fillets pick up long, smooth reflections.
export type Section = [radius: number, y: number, normalAngle: number, paint: number, ao?: number]
export type Path = [x: number, z: number, nx: number, nz: number][]
const rad = Math.PI / 180

export function outline(sides = 1, rounding = 1, steps = sides === 1 ? 72 : 12): Path {
  const path: Path = []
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
export const box = outline(4)
export const shapes = { round: circle, square: outline(4, 0.42), hex: outline(6, 0.22) }

// Bake all stationary parts into one draw call. A rounded box is a circle
// stretched by straight sections between the four quarter-circle corners.
export class Parts {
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
