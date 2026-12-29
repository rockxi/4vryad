import {
  CanvasTexture,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  ShaderMaterial,
  SRGBColorSpace,
} from 'three'

import { finishes } from './finishes.ts'
import { industrialBoard } from './industrial.ts'
import type { Skin } from './skins.ts'

// The board is always horizontal and the pieces are always stacked. Project
// each occupied column onto the surface analytically, widening the penumbra
// as the distance from the occluder grows. No shadow maps or extra passes.
export function studio(skin: Skin = 'classic') {
  return new ShaderMaterial({
    uniforms: {
      towers: { value: new Float32Array(25 * 3) },
      count: { value: 0 },
      radius: { value: 0.31 },
      ringColors: {
        value: industrialBoard.palette.flatMap((rgb) =>
          [rgb >> 16, (rgb >> 8) & 255, rgb & 255].map((v) => v / 255),
        ),
      },
    },
    vertexShader: `
      attribute vec4 paint;
      varying vec4 finish;
      varying vec3 p, n, local;
      void main() {
        finish = paint;
        local = position;
        n = mat3(modelMatrix) * normal;
        vec4 world = modelMatrix * vec4(position, 1.0);
        p = world.xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: `
      varying vec4 finish;
      varying vec3 p, n, local;
      uniform vec3 towers[25];
      uniform int count;
      uniform float radius;
      uniform vec3 ringColors[5];

      float visibility() {
        float light = 1.0;
        vec2 slope = vec2(0.47, 0.32);
        for (int i = 0; i < 25; i++) {
          if (i >= count) break;
          vec2 d = p.xz - towers[i].xy;
          float h = towers[i].z - p.y;
          if (h <= 0.0 || dot(d, d) > 3.7) continue;
          float distanceToEdge = length(d) - radius;
          if (distanceToEdge < 0.05 && p.y > 0.045) continue;
          float t = clamp(dot(d, slope) / dot(slope, slope), 0.0, h);
          float penumbra = 0.07 + 0.28 * t;
          float shadow = 1.0 - smoothstep(-penumbra, penumbra, length(d - t * slope) - radius);
          float ao = exp(-10.0 * max(distanceToEdge, 0.0));
          light *= 1.0 - (0.32 * ao + shadow * 0.24 / (1.0 + 0.64 * t)) * smoothstep(0.0, 0.12, h);
        }
        return max(0.34, light);
      }

      void main() {
        // All paint swatches and studio response curves are authored in sRGB.
        vec3 N = normalize(n), V = normalize(cameraPosition - p);
        vec3 R = reflect(-V, N);
        vec3 L = normalize(vec3(-0.47, 1.0, -0.32));
        float key = max(dot(N, L), 0.0);
        float sky = 0.5 + 0.5 * N.y;
        float rim = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0);
        float bright = clamp(0.51 - p.x * 0.12 - p.z * 0.09, 0.0, 1.0);
        vec3 fill = mix(vec3(0.56, 0.64, 0.77), vec3(0.72, 0.77, 0.84), sky);
        vec3 color = finish.rgb * (fill + key * vec3(0.255, 0.222, 0.162));
        color *= mix(vec3(0.945, 0.968, 1.0), vec3(1.04, 1.028, 1.008), bright);
        float left = max(0.0, dot(R, normalize(vec3(-0.56, -0.84, -0.07))));
        float right = max(0.0, dot(R, normalize(vec3(0.57, -0.84, -0.04))));
        float softbox = max(0.0, dot(R, normalize(vec3(-0.26, 0.82, -0.48))));
        float sheen = 0.45 * pow(left, 36.0) + 0.29 * pow(right, 70.0)
                    + 0.17 * pow(softbox, 6.0) + 0.55 * pow(max(dot(R, L), 0.0), 30.0);
        color += vec3(0.85, 0.93, 1.0) * (finish.a * sheen + (0.14 + finish.a * 0.4) * rim);
        if (finish.a > 0.6) {
          // A broad studio strip reflected on the graphite lids.
          float strip = dot(local.xz, vec2(-1.3, -2.1)) - R.x * 0.28;
          color += vec3(0.13, 0.14, 0.16) * smoothstep(-0.3, 0.78, strip) * sky * sky;
        }
        bool chip = p.y - local.y > .02;
        ${finishes[skin]}
        float vis = visibility();
        color *= mix(vec3(0.83, 0.91, 1.0), vec3(1.0), vis) * vis;
        gl_FragColor = vec4(color, 1.0);
      }
    `,
  })
}

export function decorations(skin: Skin = 'classic') {
  if (skin === 'clean') return null
  const plane = document.createElement('canvas')
  plane.width = 2048
  plane.height = 140
  const ctx = plane.getContext('2d')!
  ctx.scale(plane.width / 5, plane.height / 0.34)
  ctx.translate(2.5, -2.28)
  ctx.textBaseline = 'middle'
  if (skin === 'classic') {
    ctx.fillStyle = '#7892b8'
    ctx.font = '900 0.185px Arial, sans-serif'
    ctx.fillText('4 В РЯД', -2.35, 2.46)
    ctx.font = 'bold 0.09px Arial, sans-serif'
    ctx.fillStyle = '#536c8e'
    ctx.textAlign = 'center'
    for (let i = 0; i < 4; i++) ctx.fillText(['I', 'II', 'III', '2P'][i], 0.69 + i * 0.37, 2.51)
    ctx.lineCap = 'round'
    ctx.lineWidth = 0.016
    ctx.strokeStyle = '#ffe3eb'
    ctx.beginPath()
    ctx.arc(2.265, 2.445, 0.066, -Math.PI * 0.32, Math.PI * 1.32)
    ctx.moveTo(2.265, 2.37)
    ctx.lineTo(2.265, 2.436)
    ctx.stroke()
  } else if (skin === 'industrial') {
    ctx.save()
    ctx.scale(0.01, 0.01)
    ctx.font = '900 17px Arial, sans-serif'
    ctx.fillStyle = '#161a1d'
    ctx.fillText('4 В РЯД', -220, 247.8)
    ctx.fillStyle = '#d5dce1'
    ctx.fillText('4 В РЯД', -220, 246.5)
    ctx.restore()
    ctx.fillStyle = '#d5dce1'
    for (let i = 0; i <= 40; i++) {
      const height = i % 5 ? 0.04 : 0.092
      ctx.fillRect(-1.295 + i * 0.067, 2.5 - height, 0.011, height)
    }
    ctx.fillStyle = '#ff7829'
    ctx.transform(1, 0, -0.48, 1, 1.18, 0)
    for (let i = 0; i < 4; i++) ctx.fillRect(1.59 + 0.152 * i, 2.381, 0.095, 0.155)
  } else if (skin === 'cyber') {
    ctx.font = '900 .157px monospace'
    ctx.fillStyle = '#79fcff'
    ctx.fillText('4 // В РЯД', -2.18, 2.44)
    ctx.fillStyle = '#3c6782'
    ctx.fillRect(-0.82, 2.42, 2.1, 0.016)
    ctx.fillStyle = '#18eeff'
    ctx.fillRect(-0.82, 2.42, 0.45, 0.016)
    ctx.transform(1, 0, -0.38, 1, 0.95, 0)
    for (let i = 0; i < 7; i++) {
      ctx.fillStyle = i < 4 ? '#f337a3' : '#56325b'
      ctx.fillRect(1.41 + 0.12 * i, 2.37, 0.078, 0.142)
    }
  } else if (skin === 'construct') {
    ctx.fillStyle = '#fff4df'
    ctx.font = '1000 .245px Arial, sans-serif'
    ctx.fillText('4 В РЯД', -2.41, 2.52)
    ctx.fillStyle = '#e02816'
    for (let i = 0; i < 4; i++) {
      ctx.beginPath()
      ctx.arc(0.25 + i * 0.225, 2.497, 0.085, 0, Math.PI * 2)
      ctx.fill()
    }
  } else if (skin === 'nordic') {
    ctx.fillStyle = '#865c37'
    ctx.font = 'bold .168px Georgia,serif'
    ctx.textAlign = 'center'
    ctx.fillText('4 в ряд', 0, 2.44)
    for (let i = -1; i < 2; i += 2) {
      ctx.fillRect(0.41 * i, 2.435, 0.8 * i, 0.009)
    }
  } else {
    ctx.fillStyle = '#1b428c'
    ctx.font = '1000 .225px Arial, sans-serif'
    ctx.fillText('4 В РЯД', -2.35, 2.51)
  }
  const texture = new CanvasTexture(plane)
  texture.colorSpace = SRGBColorSpace
  texture.anisotropy = 4
  const mesh = new Mesh(
    new PlaneGeometry(5, 0.34),
    new MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }),
  )
  mesh.position.set(0, skin === 'classic' ? 0.058 : skin === 'bricks' ? -0.04 : 0.002, 2.45)
  mesh.rotation.x = -Math.PI / 2
  return mesh
}
