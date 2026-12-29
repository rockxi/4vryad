import { Mesh, MeshBasicMaterial } from 'three'
import { STLExporter } from 'three/addons/exporters/STLExporter.js'
import { chipGeometry, chipRadius, defaultModel, type ChipModel } from './geometry.ts'

import type { Skin } from './skins.ts'

export function downloadModel(model: ChipModel, skin: Skin = 'classic'): void {
  const mesh = new Mesh(chipGeometry(model, 'white', skin), new MeshBasicMaterial())
  // Z-up in the slicer. At 100% width the default round chip measures 24 mm.
  mesh.rotation.x = Math.PI / 2
  mesh.scale.setScalar(12 / chipRadius(defaultModel))
  mesh.updateMatrixWorld()
  const bytes = new STLExporter().parse(mesh, { binary: true })
  mesh.geometry.dispose()
  mesh.material.dispose()

  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([bytes], { type: 'model/stl' }))
  link.href = url
  link.download = `4vryad-${skin === 'classic' ? '' : skin + '-'}${model.shape}-${model.width}-${model.bevel}.stl`
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
