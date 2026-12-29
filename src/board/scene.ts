import {
  CylinderGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Plane,
  Raycaster,
  RingGeometry,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three'
import { frameBoard, initialView, overheadView } from './camera.ts'
import {
  boardGeometry,
  cellX,
  cellZ,
  chipGeometry,
  chipOrigin,
  chipRadius,
  indicatorGeometry,
  pitch,
} from './geometry.ts'
import { decorations, studio } from './studio.ts'
import type { Board3DProps } from './Board3D.tsx'

const up = new Vector3(0, 1, 0)
const floor = new Plane(up, 0)
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

export function createScene(canvas: HTMLCanvasElement, props: Board3DProps) {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true })
  const scene = new Scene()
  const camera = new PerspectiveCamera(24, 1, 0.1, 100)
  const view = { ...initialView }
  let lights = studio(props.skin)
  const base = new Mesh(boardGeometry(props.skin), lights)
  const lamp = new Mesh(indicatorGeometry(), lights)
  let labels = decorations(props.skin)
  const pieces = new Group(),
    markers = new Group()
  const buildChips = () => ({
    white: chipGeometry(props.model, 'white', props.skin),
    black: chipGeometry(props.model, 'black', props.skin),
  })
  let chips = buildChips()
  const ghost = new Mesh(chips.white, new MeshBasicMaterial({ transparent: true, opacity: 0.53 }))
  const halo = new RingGeometry(0.365, 0.408, 64)
  const bar = new CylinderGeometry(0.038, 0.038, 1, 16)
  const gold = new MeshBasicMaterial({ color: 0xffac05, depthTest: false, transparent: true })
  const blue = new MeshBasicMaterial({ color: 0x0283fc })
  const red = new MeshBasicMaterial({ color: 0xe7354c })
  const hover = new Mesh(halo, blue)
  hover.rotation.x = -Math.PI / 2
  scene.add(base, lamp, pieces, markers, ghost, hover)
  if (labels) scene.add(labels)
  const disposeLabels = () => {
    if (!labels) return
    scene.remove(labels)
    labels.geometry.dispose()
    labels.material.map?.dispose()
    labels.material.dispose()
  }
  const disposeChips = () => {
    chips.white.dispose()
    chips.black.dispose()
  }

  let selection = -1
  let falling: { mesh: Mesh; to: number; start: number } | undefined
  let motion: { from: typeof view; to: typeof view; start: number } | undefined
  let frame = 0
  function schedule() {
    if (!frame) frame = requestAnimationFrame(render)
  }
  function render(now: number) {
    frame = 0
    if (motion) {
      const { from, to, start } = motion
      const progress = clamp((now - start) / 350, 0, 1)
      const t = 1 - (1 - progress) ** 3
      view.yaw = from.yaw + (to.yaw - from.yaw) * t
      view.elevation = from.elevation + (to.elevation - from.elevation) * t
      view.zoom = from.zoom + (to.zoom - from.zoom) * t
      if (progress === 1) motion = undefined
    }
    if (falling) {
      const t = clamp((now - falling.start) / 260, 0, 1)
      const bounce = t < 0.75 ? 0.65 * (1 - (t / 0.75) ** 2) : 0.045 * Math.sin((t - 0.75) * 4 * Math.PI)
      falling.mesh.position.y = falling.to + bounce
      if (t === 1) falling = undefined
    }
    lamp.visible = !props.skin || props.skin === 'classic'
    lamp.position.set(0.69 + ((props.mode ?? 2) - 1) * 0.37, 0, 2.345)
    frameBoard(camera, props.board, view)
    renderer.render(scene, camera)
    if (falling || motion) schedule()
  }

  function preview(cell: number) {
    selection = cell
    const stack = props.board[cell]
    const activeCell = Boolean(props.onPlay && stack)
    const full = stack?.length === 5
    hover.visible = activeCell
    ghost.visible = activeCell && !full
    canvas.style.cursor = !activeCell ? 'grab' : full ? 'not-allowed' : 'pointer'
    if (activeCell) {
      ghost.geometry = chips[props.color]
      ghost.position.copy(chipOrigin(cell, stack.length))
      ghost.material.color.setHex(props.color === 'white' ? 0xffffff : 0x0d1b32)
      hover.material = full ? red : blue
      hover.position.copy(ghost.position)
      hover.position.y += 0.025
      const description = stack.map((color) => (color === 'white' ? 'белая' : 'чёрная')).join(', ')
      canvas.setAttribute(
        'aria-description',
        `Ряд ${Math.floor(cell / 5) + 1}, столбец ${(cell % 5) + 1}. ${description || 'Пусто'}`,
      )
    } else canvas.removeAttribute('aria-description')
    schedule()
  }

  function loadPosition(drop: boolean) {
    pieces.clear()
    falling = undefined
    lights.uniforms.count.value = 0
    lights.uniforms.radius.value = chipRadius(props.model)
    props.board.forEach((stack, cell) => {
      stack.forEach((color, level) => {
        const mesh = new Mesh(chips[color], lights)
        mesh.position.copy(chipOrigin(cell, level))
        mesh.userData.cell = cell
        pieces.add(mesh)
        if (drop && cell === props.lastCell && level === stack.length - 1 && !reducedMotion()) {
          falling = { mesh, to: mesh.position.y, start: performance.now() }
        }
      })
      if (stack.length) {
        lights.uniforms.towers.value.set(
          [cellX(cell), cellZ(cell), stack.length * pitch],
          lights.uniforms.count.value++ * 3,
        )
      }
    })
  }

  function markMoves() {
    markers.clear()
    for (const { cell, level } of props.line) {
      const mesh = new Mesh(halo, gold)
      mesh.position.copy(chipOrigin(cell, level + 1))
      mesh.rotation.x = -Math.PI / 2
      mesh.scale.setScalar(0.84)
      markers.add(mesh)
    }
    if (markers.children.length === 4) {
      const start = markers.children[0].position
      const end = markers.children[3].position
      const beam = new Mesh(bar, gold)
      beam.position.lerpVectors(start, end, 0.5)
      beam.scale.y = start.distanceTo(end)
      beam.quaternion.setFromUnitVectors(up, end.clone().sub(start).normalize())
      markers.add(beam)
    } else if (props.lastCell != null && props.board[props.lastCell]?.length) {
      const mesh = new Mesh(halo, blue)
      mesh.position.copy(chipOrigin(props.lastCell, 0)).y = 0.048
      mesh.scale.setScalar(1.18)
      mesh.rotation.x = -Math.PI / 2
      markers.add(mesh)
    }
  }

  function resize() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    if (!w || !h) return
    camera.aspect = w / h
    const scale = Math.min(Math.max(window.devicePixelRatio, 1.35), 2, Math.sqrt(2e6 / (w * h)))
    renderer.setSize(Math.round(w * scale), Math.round(h * scale), false)
    schedule()
  }
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)

  const ray = new Raycaster()
  function pick(e: PointerEvent) {
    if (!props.onPlay) return -1
    const rect = canvas.getBoundingClientRect()
    const pointer = new Vector2(
      2 * ((e.clientX - rect.left) / rect.width) - 1,
      1 - 2 * ((e.clientY - rect.top) / rect.height),
    )
    ray.setFromCamera(pointer, camera)
    const [hit] = ray.intersectObjects(pieces.children, false)
    if (hit) return hit.object.userData.cell as number
    const point = ray.ray.intersectPlane(floor, new Vector3())
    if (!point) return -1
    const x = Math.round(point.x + 2),
      z = Math.round(point.z + 2.15)
    return x >= 0 && x < 5 && z >= 0 && z < 5 ? 5 * z + x : -1
  }
  function place(cell: number) {
    if (cell >= 0) props.onPlay?.(cell)
  }

  const active = new Map<number, Vector2>()
  let dragged = false
  function pinchDistance() {
    const [a, b] = active.values()
    return Math.max(1, a.distanceTo(b))
  }
  function down(e: PointerEvent) {
    if (e.button !== 0) return
    motion = undefined
    canvas.setPointerCapture(e.pointerId)
    active.set(e.pointerId, new Vector2(e.clientX, e.clientY))
    dragged = active.size > 1
    preview(dragged ? -1 : pick(e))
  }
  function move(e: PointerEvent) {
    const origin = active.get(e.pointerId)
    if (!origin) {
      if (e.pointerType === 'mouse' && !active.size) {
        const cell = pick(e)
        if (cell !== selection) preview(cell)
      }
      return
    }
    const dx = e.clientX - origin.x,
      dy = e.clientY - origin.y
    if (!dragged && Math.hypot(dx, dy) < 6) return
    if (!dragged) preview(-1)
    dragged = true
    canvas.style.cursor = 'grabbing'
    if (active.size > 1) {
      const previous = pinchDistance()
      origin.set(e.clientX, e.clientY)
      view.zoom = clamp((view.zoom * pinchDistance()) / previous, 0.72, 1.75)
    } else {
      origin.set(e.clientX, e.clientY)
      view.yaw = (view.yaw - (dx * 5) / canvas.clientWidth) % (Math.PI * 2)
      view.elevation = clamp(
        view.elevation + (dy * 2.3) / canvas.clientHeight,
        0.31,
        overheadView.elevation,
      )
    }
    schedule()
  }
  function release(e: PointerEvent) {
    if (!active.delete(e.pointerId)) return
    if (!dragged && e.type === 'pointerup') place(selection)
    preview(-1)
  }
  function leave() {
    if (!active.size) preview(-1)
  }
  function wheel(e: WheelEvent) {
    if (e.ctrlKey || e.metaKey) return
    e.preventDefault()
    motion = undefined
    view.zoom = clamp(view.zoom * Math.exp(-e.deltaY * 0.001), 0.72, 1.75)
    preview(-1)
  }
  function keyboard(e: KeyboardEvent) {
    if (!props.onPlay || e.altKey || e.ctrlKey || e.metaKey) return
    const from = selection < 0 ? 12 : selection
    const x = from % 5,
      z = Math.floor(from / 5)
    switch (e.key) {
      case 'ArrowLeft':
        preview(x > 0 ? from - 1 : from)
        break
      case 'ArrowRight':
        preview(x < 4 ? from + 1 : from)
        break
      case 'ArrowUp':
        preview(z > 0 ? from - 5 : from)
        break
      case 'ArrowDown':
        preview(z < 4 ? from + 5 : from)
        break
      case ' ':
      case 'Enter':
        place(from)
        break
      default:
        return
    }
    e.preventDefault()
  }
  function focus() {
    if (!active.size && canvas.matches(':focus-visible')) preview(12)
  }

  const listeners = new AbortController()
  const { signal } = listeners
  canvas.addEventListener('pointerdown', down, { signal })
  canvas.addEventListener('pointermove', move, { signal })
  canvas.addEventListener('pointerup', release, { signal })
  canvas.addEventListener('pointercancel', release, { signal })
  canvas.addEventListener('lostpointercapture', release, { signal })
  canvas.addEventListener('pointerleave', leave, { signal })
  canvas.addEventListener('wheel', wheel, { passive: false, signal })
  canvas.addEventListener('keydown', keyboard, { signal })
  canvas.addEventListener('focus', focus, { signal })
  canvas.addEventListener('blur', leave, { signal })

  loadPosition(false)
  markMoves()
  preview(-1)
  resize()

  return {
    update(next: Board3DProps) {
      const previous = props
      props = next
      const skinChanged = next.skin !== previous.skin
      if (skinChanged) {
        base.geometry.dispose()
        base.geometry = boardGeometry(next.skin)
        lights.dispose()
        lights = studio(next.skin)
        base.material = lamp.material = lights
        disposeLabels()
        labels = decorations(next.skin)
        if (labels) scene.add(labels)
      }
      const modelChanged = skinChanged || JSON.stringify(next.model) !== JSON.stringify(previous.model)
      const moved = JSON.stringify(next.board) !== JSON.stringify(previous.board)
      const winnerChanged = JSON.stringify(next.line) !== JSON.stringify(previous.line)
      if (next.view.id !== previous.view.id || next.view.type !== previous.view.type) {
        const to = next.view.type === 'top' ? overheadView : initialView
        const delta = view.yaw - to.yaw
        const yaw = to.yaw + Math.atan2(Math.sin(delta), Math.cos(delta))
        motion = reducedMotion() ? undefined : { start: performance.now(), from: { ...view, yaw }, to }
        if (!motion) Object.assign(view, to)
        preview(-1)
      }
      if (next.mode !== previous.mode || next.lastCell !== previous.lastCell) schedule()
      if (modelChanged) {
        disposeChips()
        chips = buildChips()
      }
      if (moved || modelChanged) {
        const cell = next.lastCell
        loadPosition(cell != null && next.board[cell].length > previous.board[cell].length)
      }
      if (moved || winnerChanged || next.lastCell !== previous.lastCell) markMoves()
      if (
        moved ||
        modelChanged ||
        winnerChanged ||
        next.color !== previous.color ||
        !!next.onPlay !== !!previous.onPlay
      ) {
        preview(-1)
      }
    },
    dispose() {
      listeners.abort()
      observer.disconnect()
      cancelAnimationFrame(frame)
      disposeChips()
      base.geometry.dispose()
      lamp.geometry.dispose()
      lights.dispose()
      disposeLabels()
      ghost.material.dispose()
      halo.dispose()
      bar.dispose()
      gold.dispose()
      blue.dispose()
      red.dispose()
      renderer.resetState()
      renderer.dispose()
    },
  }
}
