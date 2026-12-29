import { PerspectiveCamera, Vector3 } from 'three'
import { cellX, cellZ, pitch } from './geometry.ts'
import type { Board } from '../../shared/game.ts'

export const initialView = { yaw: -0.415, elevation: 0.89, zoom: 1 }
export const overheadView = { yaw: 0, elevation: Math.PI / 2 - 0.001, zoom: 1 }

// Fit the projected silhouette, rather than a bounding sphere. Both the
// empty board and five-high stacks stay visible when the player orbits.
export function frameBoard(camera: PerspectiveCamera, board: Board, view: typeof initialView) {
  const { yaw, elevation, zoom } = view
  const distance = 17
  camera.position.setFromSphericalCoords(distance, Math.PI / 2 - elevation, yaw)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld()
  let left = Infinity,
    right = -Infinity,
    top = -Infinity,
    bottom = Infinity
  const point = new Vector3()
  function include(x: number, y: number, z: number) {
    point.set(x, y, z).applyMatrix4(camera.matrixWorldInverse)
    const u = -point.x / point.z,
      v = -point.y / point.z
    left = Math.min(left, u)
    right = Math.max(right, u)
    top = Math.max(top, v)
    bottom = Math.min(bottom, v)
  }
  for (const x of [-2.32, 2.32]) {
    for (const z of [-2.43, 2.43]) {
      for (let i = 0; i < 12; i++) {
        const t = (i * Math.PI) / 6
        for (const y of [0, -0.39]) include(x + 0.325 * Math.cos(t), y, z + 0.325 * Math.sin(t))
      }
    }
  }
  board.forEach((stack, cell) => {
    if (stack.length) {
      for (let i = 0; i < 8; i++) {
        const t = (i * Math.PI) / 4
        include(
          cellX(cell) + 0.34 * Math.cos(t),
          pitch * Math.min(stack.length + 1, 5) + 0.04,
          cellZ(cell) + 0.34 * Math.sin(t),
        )
      }
    }
  })
  const size = (Math.max((right - left) / camera.aspect, top - bottom) * 1.04) / zoom
  camera.fov = (360 / Math.PI) * Math.atan(size / 2)
  camera.updateProjectionMatrix()
  camera.projectionMatrix.elements[8] = (left + right) / (size * camera.aspect)
  camera.projectionMatrix.elements[9] = (bottom + top) / size
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
}
