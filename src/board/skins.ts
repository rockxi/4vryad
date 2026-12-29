import { Parts, box, outline, type Path } from './parts.ts'
import { industrialBoard, industrialPiece } from './industrial.ts'

type Classic = 'classic' | 'clean'
type Special = 'cyber' | 'construct' | 'nordic' | 'bricks' | 'industrial'
export type Skin = Classic | Special
export const isClassic = (skin: Skin): skin is Classic => skin === 'classic' || skin === 'clean'
type BoardStyle = {
  palette: number[]
  body: (parts: Parts) => void
  cell: (parts: Parts, x: number, z: number, column: number) => void
}
type Piece = (parts: Parts, shape: Path, white: boolean, r: number, b: number) => void
const cyberColors = [0xff1598, 0xfd43dc, 0xa882ff, 0x23ceff, 0x0bf8ec]
const printColors = [0xd93018, 0x20211e, 0xd93018, 0x20211e, 0xd93018]
const timberColors = [0xbb6340, 0xde9a3e, 0x6c9279, 0x5c8192, 0x8c6360]
const brickColors = [0xff3446, 0xffc117, 0x18c465, 0x1384fc, 0x9752ff]
const octagon = outline(8, 0.09, 4)
const studPath = outline(1, 1, 22)
const teal = 0x2cffff,
  pink = 0xff377e

function peg(p: Parts, x: number, z: number, r: number, y: number, hue: number) {
  p.add(
    x,
    z,
    [
      [r * 1.23, y, 90, hue],
      [r * 1.02, y + 0.001, 90, hue, 0.63],
      [r, y + 0.002, 0, hue, 0.6],
      [r, y + r * 0.47, 0, hue],
      [r * 0.97, y + r * 0.56, 30, hue],
      [r * 0.9, y + r * 0.61, 78, hue],
      [0, y + r * 0.61, 90, hue],
    ],
    0.42,
    studPath,
  )
}

export const boardStyles: Record<Special, BoardStyle> = {
  industrial: industrialBoard,
  cyber: {
    palette: cyberColors,
    body(p) {
      // Faceted, stepped chassis with a recessed luminous strip.
      p.add(
        0,
        0,
        [
          [0.2, -0.39, -90, 0x142031],
          [0.29, -0.33, -38, 0x41445b],
          [0.29, -0.27, 0, 0x343b54],
          [0.24, -0.24, 45, 0x0a101e],
          [0.24, -0.23, 0, 0x164069],
          [0.24, -0.212, 0, teal],
          [0.24, -0.19, 0, teal],
          [0.24, -0.171, 0, 0x120938],
          [0.315, -0.139, -50, 0x323954],
          [0.315, -0.063, 0, 0x181e37],
          [0.273, -0.012, 42, 0x616982],
          [0.26, -0.007, 90, 0x262d45],
          [0.236, -0.006, 90, 0x161e38],
          [0.231, -0.016, 165, 0x0d1024],
          [0.214, -0.016, 90, 0x090d1a],
          [0.203, -0.002, 28, 0x4f5975],
          [0.198, 0, 90, 0x262a48],
        ],
        0.26,
        octagon,
        2.32,
        2.43,
      )
      for (const side of [-1, 1]) {
        for (const sign of [-1, 1]) {
          const x = 2.385 * side,
            z = 2.47 * sign
          p.add(
            x,
            z,
            [
              [0.075, 0.001, 90, 0x111827],
              [0.052, 0.002, 20, 0x090f1f],
              [0.047, 0.024, 45, 0x576782],
              [0.034, 0.024, 90, 0x697993],
              [0.022, 0.018, 110, 0x0f172d],
              [0, 0.018, 90, 0x121630],
            ],
            0.42,
            octagon,
          )
        }
      }
    },
    cell(p, x, z, c) {
      const glow = cyberColors[c]
      p.add(
        x,
        z,
        [
          [0.464, 0.001, 90, 0x242944],
          [0.446, 0.002, 85, 0x0a1023],
          [0.442, 0.007, 0, 0x1b233a],
          [0.418, 0.027, 42, 0x50617c],
          [0.408, 0.029, 89, 0x1c2840],
          [0.393, 0.03, 90, 0x0f112d],
          [0.383, 0.031, 90, glow],
          [0.374, 0.032, 90, 0xf0ffff],
          [0.358, 0.032, 90, glow],
          [0.351, 0.031, 90, glow],
          [0.343, 0.032, 110, 0x1e203a],
          [0.331, 0.023, 135, 0x434365],
          [0.328, 0.006, 165, 0x0b0a21],
          [0.303, 0.006, 90, glow, 0.35],
          [0.292, 0.008, 90, 0x282448],
          [0, 0.008, 90, 0x131635],
        ],
        0.22,
        octagon,
      )
    },
  },
  construct: {
    palette: printColors,
    body(p) {
      p.add(
        0,
        0,
        [
          [0.015, -0.39, -90, 0x1d1c1a],
          [0.032, -0.38, -30, 0x242324],
          [0.032, -0.22, 0, 0x161718],
          [0.02, -0.2, 45, 0x141415],
          [0.024, -0.198, -45, 0x9a1812],
          [0.035, -0.17, -10, 0xf32710],
          [0.035, -0.068, 0, 0xeb1705],
          [0.034, -0.063, 48, 0xee381f],
          [0.033, -0.055, -10, 0xfedde0],
          [0.033, -0.02, 0, 0xfbecc9],
          [0.018, 0, 65, 0xffefd0],
          [0.012, 0, 90, 0xffefd0],
        ],
        0.07,
        box,
        2.593,
        2.678,
      )
    },
    cell(p, x, z, c) {
      const color = printColors[c]
      p.add(
        x,
        z,
        [
          [0.418, 0.001, 90, 0x181715],
          [0.399, 0.002, 90, 0x181715],
          [0.389, 0.003, -5, 0xf7ebd4],
          [0.384, 0.011, 45, 0xf8ebcf],
          [0.371, 0.013, 90, color],
          [0.312, 0.013, 90, color],
          [0.304, 0.01, 135, color, 0.63],
          [0.302, 0.003, 175, color, 0.33],
          [0.283, 0.002, 90, 0xc7b99f],
          [0.246, 0.003, 90, 0xf8ecd1],
          [0, 0.003, 90, 0xffefd7],
        ],
        0.05,
      )
    },
  },
  nordic: {
    palette: timberColors,
    body(p) {
      p.add(
        0,
        0,
        [
          [0.26, -0.39, -90, 0x8e5d39],
          [0.356, -0.375, -68, 0xc28855],
          [0.41, -0.32, -33, 0xf4c08c],
          [0.417, -0.305, -15, 0xd89961],
          [0.422, -0.292, 0, 0x7a4a28],
          [0.425, -0.28, 0, 0x965828],
          [0.429, -0.265, 0, 0xf2b276],
          [0.431, -0.25, 0, 0xffdaa5],
          [0.434, -0.147, 0, 0xf3c489],
          [0.421, -0.098, 22, 0xf3c68e],
          [0.394, -0.052, 44, 0xffdeaa],
          [0.343, -0.017, 66, 0xffdfad],
          [0.282, 0, 89, 0xffe2b0],
          [0.257, 0, 90, 0xfadeaa],
        ],
        0.09,
        box,
        2.202,
        2.298,
      )
    },
    cell(p, x, z, c) {
      const color = timberColors[c]
      p.add(
        x,
        z,
        [
          [0.42, 0.002, 90, 0xfde2ac],
          [0.397, 0.002, 90, 0xf0b971],
          [0.386, 0.002, 90, 0x976038],
          [0.38, 0.008, 8, color, 0.78],
          [0.376, 0.02, 32, color],
          [0.361, 0.028, 65, color],
          [0.343, 0.029, 95, color],
          [0.332, 0.026, 125, color],
          [0.323, 0.019, 155, color],
          [0.32, 0.006, 179, 0x774125],
          [0.304, 0.004, 90, 0xad7848],
          [0.277, 0.004, 90, 0xc68952],
          [0.211, 0.004, 90, 0xe4b97d],
          [0, 0.004, 90, 0xeec994],
        ],
        0.12,
      )
    },
  },
  bricks: {
    palette: brickColors,
    body(p) {
      const blue = 0x0862c9
      p.add(
        0,
        0,
        [
          [0.05, -0.393, -90, 0x2244a8],
          [0.083, -0.362, -28, blue],
          [0.083, -0.233, 0, blue],
          [0.073, -0.221, 65, 0x193375],
          [0.078, -0.219, -72, 0xb46708],
          [0.085, -0.207, -15, 0xffc000],
          [0.085, -0.065, 0, 0xffd222],
          [0.069, -0.048, 45, 0xffdf32],
          [0.043, -0.044, 90, 0xffd311],
        ],
        0.29,
        box,
        2.542,
        2.64,
      )
      for (let i = 0; i < 9; i++) peg(p, 0.17 + i * 0.26, 2.46, 0.082, -0.041, 0xffce11)
    },
    cell(p, x, z, c) {
      const hue = brickColors[c]
      p.add(
        x,
        z,
        [
          [0.046, -0.043, 0, hue, 0.55],
          [0.045, 0, 0, hue, 0.84],
          [0.042, 0.012, 38, hue],
          [0.031, 0.018, 65, hue],
          [0.023, 0.02, 90, hue],
        ],
        0.24,
        box,
        0.45,
        0.45,
      )
      for (const sign of [-1, 1])
        for (const side of [-1, 1]) {
          peg(p, x + sign * 0.358, z + side * 0.358, 0.089, 0.021, hue)
        }
      p.add(
        x,
        z,
        [
          [0.375, 0.021, 90, hue],
          [0.366, 0.025, 42, hue, 0.7],
          [0.357, 0.035, 30, hue],
          [0.345, 0.039, 90, hue],
          [0.321, 0.033, 134, hue],
          [0.318, 0.022, 178, hue, 0.58],
          [0.286, 0.022, 95, hue, 0.76],
          [0, 0.022, 90, hue],
        ],
        0.29,
      )
      peg(p, x, z, 0.118, 0.023, hue)
    },
  },
}

export const pieceStyles: Record<Special, Piece> = {
  industrial: industrialPiece,
  cyber(p, shape, white, r, b) {
    const c = white ? 0xf3faff : 0x191931,
      dark = white ? 0x9aa5c9 : 0x080819,
      neon = white ? teal : pink
    const bevel = b * 0.48
    p.add(
      0,
      0,
      [
        [0, 0, -90, dark],
        [r - 0.04, 0, -90, dark],
        [r, 0.04, -34, c, 0.8],
        [r, 0.065, 0, c],
        [r - 0.018, 0.078, 42, dark],
        [r - 0.025, 0.087, 0, 0x201632],
        [r - 0.025, 0.092, 0, neon],
        [r - 0.025, 0.118, 0, neon],
        [r - 0.023, 0.124, 0, 0x251931],
        [r, 0.14, -30, c],
        [r, 0.322, 0, c],
        [r - 0.018, 0.335, 50, dark],
        [r - 0.018, 0.348, -68, dark],
        [r, 0.355, -20, c],
        [r, 0.4 - bevel, 0, c],
        [r - bevel, 0.4, 55, c],
        [r - bevel - 0.009, 0.4, 90, c],
        [r * 0.66, 0.402, 90, dark],
        [r * 0.632, 0.401, 90, neon],
        [r * 0.552, 0.401, 90, neon],
        [r * 0.531, 0.397, 90, 0x181933],
        [r * 0.48, 0.403, 49, c],
        [0, 0.403, 90, c],
      ],
      white ? 0.23 : 0.46,
      shape,
    )
  },
  construct(p, shape, white, r, b) {
    const c = white ? 0xfff8df : 0x16171a,
      edge = white ? 0xdecdb7 : 0x111113,
      bevel = b * 0.28
    p.add(
      0,
      0,
      [
        [0, 0, -90, edge],
        [r - 0.05, 0, -90, edge],
        [r - 0.037, 0.021, 0, edge, 0.77],
        [r - 0.037, 0.053, 0, edge],
        [r, 0.069, -32, c],
        [r, 0.307, 0, c],
        [r - 0.013, 0.322, 45, edge],
        [r - 0.013, 0.336, 0, edge],
        [r, 0.348, -52, c],
        [r, 0.402 - bevel, 0, c],
        [r - bevel, 0.402, 60, c],
        [r - bevel - 0.003, 0.402, 90, c],
        [r * 0.36, 0.402, 90, c],
        [r * 0.35, 0.402, 90, 0xee3118],
        [r * 0.349, 0.406, 38, 0xee3118],
        [0, 0.406, 90, 0xee3118],
      ],
      0.085,
      shape,
    )
  },
  nordic(p, shape, white, r, b) {
    const c = white ? 0xffeac4 : 0x3d251e,
      base = white ? 0xb8784b : 0x301915
    const bevel = 0.042 + b * 0.88
    p.add(
      0,
      0,
      [
        [0, 0, -90, base],
        [r - bevel, 0, -90, base],
        [r - 0.3 * bevel, bevel * 0.3, -45, c, 0.84],
        [r, bevel, 0, c, 0.93],
        [r - 0.012, 0.17, 10, c],
        [r - 0.012, 0.23, -8, c],
        [r, 0.404 - bevel, 0, c],
        [r - 0.1 * bevel, 0.404 - 0.54 * bevel, 28, c],
        [r - 0.3 * bevel, 0.404 - 0.3 * bevel, 45, c],
        [r - 0.55 * bevel, 0.404 - 0.105 * bevel, 65, c],
        [r - bevel, 0.404, 90, c],
        [r - bevel - 0.034, 0.404, 95, c],
        [r - bevel - 0.043, 0.395, 135, base],
        [r - bevel - 0.055, 0.388, 110, c, 0.9],
        [0, 0.375, 90, c, 0.96],
      ],
      0.14,
      shape,
    )
  },
  bricks(p, shape, white, r, b) {
    const c = white ? 0xffffff : 0x131a27,
      edge = white ? 0xbabfce : 0x0f1117
    const bevel = 0.008 + 0.42 * b
    // The cap nests in an underside socket, so stacked pieces never intersect.
    p.add(
      0,
      0,
      [
        [0, 0.109, -90, edge],
        [0.154, 0.109, -90, edge],
        [0.154, 0.005, -170, edge],
        [0.164, 0, -90, edge],
        [r - bevel, 0, -90, edge],
        [r, bevel, -35, c, 0.85],
        [r, bevel + 0.006, 0, c],
        [r, 0.394 - bevel, 0, c],
        [r - 0.29 * bevel, 0.394 - 0.29 * bevel, 45, c],
        [r - bevel, 0.394, 90, c],
        [0.159, 0.394, 90, c],
        [0.142, 0.396, 90, edge, 0.7],
        [0.132, 0.402, 8, c, 0.8],
        [0.132, 0.479, 0, c],
        [0.129, 0.488, 30, c],
        [0.12, 0.492, 78, c],
        [0, 0.492, 90, c],
      ],
      white ? 0.33 : 0.65,
      shape,
    )
  },
}
