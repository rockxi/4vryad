import { box, outline, type Parts, type Path } from './parts.ts'

const colors = [0xff3c48, 0xffb51f, 0x18e1a0, 0x28afff, 0xb575ff]
const edge = 0xa5b0ba
const deck = 0x505961
const shadow = 0x10151a
const orange = 0xff721f
const screw = outline(1, 1, 24)
const socket = outline(6, 0.1, 2)

function fastener(parts: Parts, x: number, z: number) {
  parts.add(
    x,
    z,
    [
      [0.089, 0.001, 90, deck],
      [0.082, 0.002, 135, edge],
      [0.073, 0.002, 135, shadow],
      [0.066, 0.003, 40, shadow],
      [0.058, 0.009, 45, edge],
      [0.052, 0.011, 90, 0x929da7],
      [0, 0.011, 90, 0x687380],
    ],
    0.4,
    screw,
  )
  parts.add(
    x,
    z,
    [
      [0.037, 0.012, 135, edge],
      [0.03, 0.013, 125, shadow],
      [0, 0.013, 90, 0x08090a],
    ],
    0.15,
    socket,
  )
}

export const industrialBoard = {
  palette: colors,
  body(parts: Parts) {
    // A bevelled steel face plate over the stepped base and orange gasket.
    parts.add(
      0,
      0,
      [
        [0.19, -0.39, -90, shadow],
        [0.259, -0.38, -44, 0x333940],
        [0.299, -0.337, -27, 0x434b54],
        [0.3, -0.304, 0, 0x40454b],
        [0.292, -0.296, 45, 0x768390],
        [0.287, -0.29, 0, 0x111718],
        [0.287, -0.267, 0, shadow],
        [0.305, -0.26, -30, edge],
        [0.312, -0.25, 0, deck],
        [0.312, -0.172, 0, 0x616970],
        [0.299, -0.16, 44, edge],
        [0.287, -0.159, 0, shadow],
        [0.287, -0.154, 0, orange, 0.65],
        [0.287, -0.127, 0, orange],
        [0.287, -0.121, 0, shadow],
        [0.312, -0.115, -38, 0x69717a],
        [0.32, -0.104, -16, 0x7b868f],
        [0.32, -0.056, 0, deck],
        [0.317, -0.046, 41, edge],
        [0.277, -0.008, 48, 0xbcc6cd],
        [0.27, -0.004, 78, edge],
        [0.264, 0, 90, deck],
        [0.236, 0, 90, deck],
        [0.228, -0.007, 145, shadow],
        [0.218, -0.007, 40, shadow],
        [0.21, 0, 65, edge],
        [0.204, 0, 90, deck],
      ],
      0.54,
      box,
      2.32,
      2.43,
    )
    for (const x of [-2.406, 2.406]) {
      for (const z of [-2.496, 2.496]) fastener(parts, x, z)
    }
  },
  cell(parts: Parts, x: number, z: number, column: number) {
    const hue = colors[column]
    parts.add(
      x,
      z,
      [
        [0.447, 0.001, 90, deck],
        [0.434, 0.002, 122, edge],
        [0.422, 0.003, 126, shadow],
        [0.404, 0.003, 60, 0x050809],
        [0.396, 0.009, 42, edge],
        [0.388, 0.016, 53, 0xd0d5d8],
        [0.381, 0.018, 85, shadow],
        [0.375, 0.019, 48, hue, 0.7],
        [0.368, 0.024, 64, hue],
        [0.327, 0.024, 90, hue],
        [0.319, 0.021, 126, hue, 0.8],
        [0.316, 0.016, 160, hue, 0.44],
        [0.312, 0.004, 160, 0x08090a],
        [0.298, 0.004, 90, shadow],
        [0.276, 0.018, 65, 0x505963],
        [0.254, 0.025, 90, 0x606a73],
        [0, 0.025, 90, 0x757f88],
      ],
      0.24,
    )
  },
}

export function industrialPiece(parts: Parts, shape: Path, white: boolean, r: number, b: number) {
  const face = white ? 0xe4e9ec : 0x1f2327
  const rim = white ? 0xf4f6fa : 0x575d63
  const groove = white ? 0x656e77 : 0x08090a
  const bevel = 0.009 + b * 0.56
  // One closed profile so both tool grooves and the inset rim also survive STL export.
  parts.add(
    0,
    0,
    [
      [0, 0, -90, groove],
      [r - bevel, 0, -90, groove],
      [r - bevel * 0.84, 0.003, -46, rim],
      [r, bevel, -31, face],
      [r, bevel + 0.005, 0, face],
      [r, 0.082, 0, face],
      [r - 0.009, 0.091, 42, rim],
      [r - 0.009, 0.1, 0, groove],
      [r, 0.108, -44, groove],
      [r, 0.116, 0, face],
      [r, 0.288, 0, face],
      [r - 0.009, 0.297, 42, rim],
      [r - 0.009, 0.306, 0, groove],
      [r, 0.314, -44, groove],
      [r, 0.322, 0, face],
      [r, 0.4 - bevel, 0, face],
      [r - bevel * 0.1, 0.4 - bevel * 0.72, 36, rim],
      [r - bevel * 0.86, 0.4 - bevel * 0.08, 56, rim],
      [r - bevel, 0.402, 90, rim],
      [r - bevel - 0.01, 0.402, 90, face],
      [r - bevel - 0.019, 0.394, 138, groove],
      [r - bevel - 0.028, 0.401, 45, rim],
      [r - bevel - 0.032, 0.402, 90, face],
      [0, 0.402, 90, face],
    ],
    white ? 0.8 : 0.12,
    shape,
  )
}
