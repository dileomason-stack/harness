// The 3D brain. Everything in it is real:
//   - the glowing core = your code and notes: each file is a clump of points (one per ~20 lines),
//     grouped into a lobe per project; brain notes sit in the bright center
//   - the wireframe shell = the boundary, with each project's anchor point and label on it
//   - the colored cubes outside = your chats and agents
//   - a beam fires from a chat/agent to the exact file or note it touches (READ, SEARCH, WRITE, LOAD)
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js'
import { ACTION_COLOR, actorColor } from './colors'
import type { Actor, Graph, LogEntry } from './types'

export interface BrainHandle {
  fire: (entry: LogEntry) => void
  /** Fly the camera to a project, file, note or chat and highlight it. False if it isn't on the map. */
  focus: (id: string) => boolean
  /** Drop the highlight and fly back out to the whole map. */
  reset: () => void
}

/** Something you can hover and click on the map. */
export interface Pick {
  kind: 'project' | 'file' | 'note' | 'actor'
  id: string
  label: string
  sub: string // second line of the hover card
  project?: string
  path?: string
  actor?: Actor
}
interface PickAt extends Pick { pos: THREE.Vector3; radius: number }
const VERB: Record<string, string> = { READ: 'read', SEARCH: 'searched', WRITE: 'edited', LOAD: 'loaded', RUN: 'ran', WEB: 'looked up', TOOL: 'used' }
const shortTarget = (t: string) => { const s = t.split('  in ')[0]; const i = s.lastIndexOf('/'); return i > 0 && i < s.length - 1 ? s.slice(i + 1) : s }
/** "harness edited Sidebar.tsx" */
export function describe(e: LogEntry, withWho = true) {
  const what = e.action === 'RUN' ? 'ran a command' : e.action === 'WEB' ? 'looked something up online'
    : e.action === 'TOOL' ? `used ${e.tool.replace(/^mcp__\w+?__/, '').replace(/_/g, ' ')}` : `${VERB[e.action] ?? 'used'} ${shortTarget(e.target)}`
  const text = `${withWho ? e.actor_label + ' ' : ''}${what}`
  return text.length > 60 ? text.slice(0, 59) + '…' : text
}
function ago(ts: string) {
  const m = Math.round((Date.now() - new Date(ts).getTime()) / 60000)
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`
}
/** How a project should look on the map: red = something failed, orange = needs you, green = working, faded = quiet. */
export interface Attention { level: 'error' | 'needs' | 'working' | 'quiet'; why: string[] }
const ATTN_COLOR: Record<Attention['level'], string> = { error: '#ff5d5d', needs: '#fb8a3c', working: '#4ade80', quiet: '#7dd3fc' }
const HINT: Record<Pick['kind'], string> = {
  project: 'click to open its chat', file: 'click to open its project chat', note: 'click to read it in Brain', actor: 'click to open it',
}

const R = 10 // shell radius

// Same layout every time: a seeded random number generator.
function rng(seed: number) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
function gauss(rand: () => number) {
  return Math.sqrt(-2 * Math.log(rand() + 1e-9)) * Math.cos(2 * Math.PI * rand())
}
function fibonacciDir(i: number, n: number) {
  const y = 1 - ((i + 0.5) / n) * 2
  const r = Math.sqrt(1 - y * y)
  const phi = i * Math.PI * (3 - Math.sqrt(5))
  return new THREE.Vector3(Math.cos(phi) * r, y, Math.sin(phi) * r)
}
function dotTexture() {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')!
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32)
  grad.addColorStop(0, 'rgba(255,255,255,1)')
  grad.addColorStop(0.25, 'rgba(255,255,255,0.8)')
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 64, 64)
  return new THREE.CanvasTexture(c)
}
function label(text: string, color: string, className = '') {
  const el = document.createElement('div')
  el.textContent = text
  el.className = `brain-label ${className}`
  el.style.color = color
  return new CSS2DObject(el)
}

interface Effect {
  update: (t: number) => boolean // return false when finished
  dispose: () => void
}

export const BrainSphere = forwardRef<BrainHandle, { graph: Graph | null; actors: Actor[]; lowPower: boolean; log?: LogEntry[]; attention?: Record<string, Attention>; onPick?: (p: Pick) => void }>(
  function BrainSphere({ graph, actors, lowPower, log, attention, onPick }, ref) {
    const mount = useRef<HTMLDivElement>(null)
    const pickRef = useRef(onPick)
    pickRef.current = onPick
    const logRef = useRef(log)
    logRef.current = log
    const attnRef = useRef(attention)
    attnRef.current = attention
    const api = useRef<{
      scene: THREE.Scene
      positions: Map<string, THREE.Vector3>
      actorGroup: THREE.Group
      actorPos: Map<string, THREE.Vector3>
      actorPicks: PickAt[]
      effects: Effect[]
      captions: Map<string, { el: HTMLElement; obj: CSS2DObject; born: number }>
      paintProjects: (attn: Record<string, Attention> | undefined) => void
      focus: (id: string) => boolean
      reset: () => void
      dot: THREE.Texture
      setLowPower: (on: boolean) => void
    } | null>(null)

    // ---- Build the scene once per graph ----
    useEffect(() => {
      const el = mount.current
      if (!el || !graph) return
      const rand = rng(42)
      const dot = dotTexture()
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 500)
      camera.position.set(0, 5, 40)

      const renderer = new THREE.WebGLRenderer({ antialias: true })
      renderer.setClearColor(new THREE.Color(0x000000), 1)
      el.appendChild(renderer.domElement)
      const labels = new CSS2DRenderer()
      labels.domElement.className = 'brain-labels'
      el.appendChild(labels.domElement)

      const controls = new OrbitControls(camera, renderer.domElement)
      controls.enableDamping = true
      controls.autoRotate = true
      controls.autoRotateSpeed = 0.35
      controls.minDistance = 12
      controls.maxDistance = 70
      controls.enablePan = false

      const composer = new EffectComposer(renderer)
      composer.addPass(new RenderPass(scene, camera))
      const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.75, 0.4, 0.18)
      composer.addPass(bloom)
      composer.addPass(new OutputPass())

      const world = new THREE.Group()
      scene.add(world)
      const positions = new Map<string, THREE.Vector3>()
      const picks: PickAt[] = []
      const projLabel = new Map<string, HTMLElement>()
      const projAnchor = new Map<string, THREE.Vector3>()
      const projRanges = new Map<string, [number, number][]>() // [first point, count] in the core points

      // Nebula glow far behind, for depth.
      for (const [color, x, y, z, s] of [[0x1d4ed8, -30, 10, -60, 70], [0x7c3aed, 35, -15, -70, 60], [0x0e7490, 0, -25, -40, 50]] as const) {
        const m = new THREE.SpriteMaterial({ map: dot, color, transparent: true, opacity: 0.07, depthWrite: false, blending: THREE.AdditiveBlending })
        const s2 = new THREE.Sprite(m)
        s2.position.set(x, y, z)
        s2.scale.setScalar(s)
        scene.add(s2)
      }

      // Projects: one direction each, anchor on the shell, lobe in the core.
      const projects = graph.nodes.filter((n) => n.kind === 'project')
      const dirOf = new Map<string, THREE.Vector3>()
      const anchors: THREE.Vector3[] = []
      projects.forEach((p, i) => {
        const dir = fibonacciDir(i, projects.length)
        dirOf.set(p.project!, dir)
        const anchor = dir.clone().multiplyScalar(R)
        anchors.push(anchor)
        // Beams aimed at a whole project land in its cluster inside the core, not on the shell.
        positions.set(p.id, dir.clone().multiplyScalar(R * 0.42))
        const files = graph.nodes.filter((n) => n.kind === 'file' && n.project === p.project)
        const lines = files.reduce((s, n) => s + (n.lines ?? 0), 0)
        picks.push({ kind: 'project', id: p.id, label: p.label, project: p.project!, pos: anchor.clone().multiplyScalar(1.07), radius: 22,
          sub: `project · ${files.length} files · ${lines.toLocaleString()} lines` })
        const l = label(p.label, '#7dd3fc', 'brain-label-project')
        projLabel.set(p.project!, l.element)
        projAnchor.set(p.project!, anchor.clone())
        l.position.copy(anchor.clone().multiplyScalar(1.07))
        world.add(l)
      })

      // Core points: files as clumps, notes in the center.
      const pts: number[] = []
      const cols: number[] = []
      const sizes: number[] = []
      const filaments: number[] = []
      const cyan = new THREE.Color('#3ee8ff')
      const teal = new THREE.Color('#2dd4bf')
      const ice = new THREE.Color('#bff7ff')
      for (const n of graph.nodes) {
        if (n.kind === 'file' && n.project) {
          const dir = dirOf.get(n.project) ?? new THREE.Vector3(0, 1, 0)
          const lobe = dir.clone().multiplyScalar(R * 0.42)
          const center = lobe.clone().add(new THREE.Vector3(gauss(rand), gauss(rand), gauss(rand)).multiplyScalar(R * 0.15))
          positions.set(n.id, center)
          picks.push({ kind: 'file', id: n.id, label: n.label, project: n.project, path: n.path, pos: center, radius: 9,
            sub: `${n.project}/${n.path} · ${(n.lines ?? 0).toLocaleString()} lines` })
          filaments.push(center.x, center.y, center.z, lobe.x * 0.4, lobe.y * 0.4, lobe.z * 0.4)
          const count = Math.min(80, Math.max(2, Math.ceil((n.lines ?? 20) / 12)))
          const spread = 0.25 + Math.min(1.1, count / 50)
          const c = cyan.clone().lerp(teal, rand() * 0.6)
          const ranges = projRanges.get(n.project) ?? []
          ranges.push([pts.length / 3, count]); projRanges.set(n.project, ranges)
          for (let k = 0; k < count; k++) {
            pts.push(center.x + gauss(rand) * spread, center.y + gauss(rand) * spread, center.z + gauss(rand) * spread)
            const b = 0.22 + rand() * 0.38
            cols.push(c.r * b, c.g * b, c.b * b)
            sizes.push(0.18)
          }
        } else if (n.kind === 'note') {
          const p = new THREE.Vector3(gauss(rand), gauss(rand), gauss(rand)).multiplyScalar(R * 0.08)
          positions.set(n.id, p)
          picks.push({ kind: 'note', id: n.id, label: n.label, path: n.path, pos: p, radius: 10, sub: `brain note · ${n.path}` })
          for (let k = 0; k < 12; k++) {
            pts.push(p.x + gauss(rand) * 0.3, p.y + gauss(rand) * 0.3, p.z + gauss(rand) * 0.3)
            cols.push(ice.r, ice.g, ice.b)
            sizes.push(0.3)
          }
        }
      }
      // Faint dust filling the core so it reads as one brain.
      for (let k = 0; k < 900; k++) {
        const v = new THREE.Vector3(gauss(rand), gauss(rand), gauss(rand)).multiplyScalar(R * 0.2)
        pts.push(v.x, v.y, v.z)
        const b = 0.06 + rand() * 0.12
        cols.push(cyan.r * b, cyan.g * b, cyan.b * b)
        sizes.push(0.12)
      }
      const coreGeo = new THREE.BufferGeometry()
      coreGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
      coreGeo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3))
      const coreMat = new THREE.PointsMaterial({ size: 0.17, map: dot, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true })
      world.add(new THREE.Points(coreGeo, coreMat))
      const baseCols = Float32Array.from(cols)

      // Paint each project by what it needs: label color, its lobe tinted (or dimmed when quiet), and a glow on its
      // anchor that pulses when it needs you.
      const halos = new Map<string, THREE.Sprite>()
      let pulsing: THREE.Sprite[] = []
      const paintProjects = (attn: Record<string, Attention> | undefined) => {
        const colAttr = coreGeo.getAttribute('color') as THREE.BufferAttribute
        pulsing = []
        for (const [name, el] of projLabel) {
          const a = attn?.[name]
          const color = a ? ATTN_COLOR[a.level] : '#7dd3fc'
          el.style.color = color
          el.style.opacity = a?.level === 'quiet' ? '0.3' : a ? '1' : ''
          el.style.fontWeight = a && a.level !== 'quiet' ? '700' : ''
          const tint = new THREE.Color(color)
          for (const [start, count] of projRanges.get(name) ?? []) {
            for (let k = start; k < start + count; k++) {
              const r = baseCols[k * 3], g = baseCols[k * 3 + 1], b = baseCols[k * 3 + 2]
              if (a?.level === 'quiet') colAttr.setXYZ(k, r * 0.35, g * 0.35, b * 0.35)
              else if (a) { const lum = Math.max(r, g, b) * 1.3; colAttr.setXYZ(k, r * 0.4 + tint.r * lum * 0.6, g * 0.4 + tint.g * lum * 0.6, b * 0.4 + tint.b * lum * 0.6) }
              else colAttr.setXYZ(k, r, g, b)
            }
          }
          let halo = halos.get(name)
          if (a && a.level !== 'quiet') {
            if (!halo) {
              halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: dot, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }))
              halo.position.copy(projAnchor.get(name)!)
              world.add(halo); halos.set(name, halo)
            }
            halo.material.color.set(color)
            halo.material.opacity = 0.6
            halo.scale.setScalar(a.level === 'working' ? 2.2 : 3)
            halo.visible = true
            if (a.level !== 'working') pulsing.push(halo)
          } else if (halo) halo.visible = false
        }
        colAttr.needsUpdate = true
      }

      const filGeo = new THREE.BufferGeometry()
      filGeo.setAttribute('position', new THREE.Float32BufferAttribute(filaments, 3))
      world.add(new THREE.LineSegments(filGeo, new THREE.LineBasicMaterial({ color: 0x2dd4bf, transparent: true, opacity: 0.12, blending: THREE.AdditiveBlending, depthWrite: false })))

      // Wiki links between notes: brighter threads in the center.
      const wiki: number[] = []
      for (const link of graph.links) {
        if (link.kind !== 'wiki') continue
        const a = positions.get(link.source), b = positions.get(link.target)
        if (a && b) wiki.push(a.x, a.y, a.z, b.x, b.y, b.z)
      }
      const wikiGeo = new THREE.BufferGeometry()
      wikiGeo.setAttribute('position', new THREE.Float32BufferAttribute(wiki, 3))
      world.add(new THREE.LineSegments(wikiGeo, new THREE.LineBasicMaterial({ color: 0xbff7ff, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending })))

      // The shell: points on the sphere, each joined to its nearest neighbors.
      const shell: THREE.Vector3[] = []
      for (let i = 0; i < 700; i++) shell.push(fibonacciDir(i, 700).multiplyScalar(R * (0.97 + rand() * 0.07)).add(new THREE.Vector3(gauss(rand), gauss(rand), gauss(rand)).multiplyScalar(0.18)))
      const shellLines: number[] = []
      for (let i = 0; i < shell.length; i++) {
        const near = shell.map((p, j) => [p.distanceToSquared(shell[i]), j] as const).sort((a, b) => a[0] - b[0]).slice(1, 4)
        for (const [, j] of near) if (j > i) shellLines.push(shell[i].x, shell[i].y, shell[i].z, shell[j].x, shell[j].y, shell[j].z)
      }
      const shellGeo = new THREE.BufferGeometry()
      shellGeo.setAttribute('position', new THREE.Float32BufferAttribute(shellLines, 3))
      world.add(new THREE.LineSegments(shellGeo, new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.28, blending: THREE.AdditiveBlending, depthWrite: false })))
      const shellPts = new THREE.BufferGeometry().setFromPoints(shell)
      world.add(new THREE.Points(shellPts, new THREE.PointsMaterial({ size: 0.16, map: dot, color: 0x67e8f9, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending })))
      // Project anchors glow on the shell.
      const anchorGeo = new THREE.BufferGeometry().setFromPoints(anchors)
      world.add(new THREE.Points(anchorGeo, new THREE.PointsMaterial({ size: 0.7, map: dot, color: 0x7dd3fc, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })))

      const actorGroup = new THREE.Group()
      world.add(actorGroup)
      const effects: Effect[] = []

      // ---- Hover and click ----
      // Everything is checked in screen space: the nearest thing within its radius (in pixels) wins,
      // and chats/agents/projects win over the small dots when they overlap.
      const tip = document.createElement('div')
      tip.className = 'brain-tip'
      tip.style.display = 'none'
      el.appendChild(tip)
      const ringMat = new THREE.SpriteMaterial({ map: dot, color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending })
      const ring = new THREE.Sprite(ringMat)
      ring.visible = false
      world.add(ring)
      let hovered: PickAt | null = null
      let focused: PickAt | null = null // what search flew to: stays highlighted until reset
      const v = new THREE.Vector3()
      const pickAt = (cx: number, cy: number): PickAt | null => {
        const r = renderer.domElement.getBoundingClientRect()
        const x = cx - r.left, y = cy - r.top
        let best: PickAt | null = null, bestScore = Infinity
        for (const p of [...(api.current?.actorPicks ?? []), ...picks]) {
          v.copy(p.pos).project(camera)
          if (v.z > 1) continue
          const sx = (v.x + 1) / 2 * r.width, sy = (1 - v.y) / 2 * r.height
          const d = Math.hypot(sx - x, sy - y)
          if (d > p.radius) continue
          const score = d - (p.kind === 'actor' ? 30 : p.kind === 'project' ? 20 : 0)
          if (score < bestScore) { best = p; bestScore = score }
        }
        return best
      }
      const show = (p: PickAt | null, cx = 0, cy = 0) => {
        hovered = p
        controls.autoRotate = !p && !focused
        renderer.domElement.style.cursor = p ? 'pointer' : ''
        ring.visible = !!p
        if (!p) { tip.style.display = 'none'; return }
        ring.position.copy(p.pos)
        ring.scale.setScalar(p.kind === 'file' || p.kind === 'note' ? 1.6 : 2.6)
        const r = el.getBoundingClientRect()
        tip.innerHTML = ''
        const t = document.createElement('div'); t.className = 'brain-tip-title'; t.textContent = p.label
        const s = document.createElement('div'); s.className = 'brain-tip-sub'; s.textContent = p.sub
        // What happened here lately (from the access log), newest first.
        const touches = (e: LogEntry) => p.kind === 'actor' ? e.actor === p.id
          : p.kind === 'project' ? e.project === p.project && (e.node === p.id || e.node.startsWith(`file:${p.project}/`))
          : e.node === p.id
        const recent = (logRef.current ?? []).filter(touches).slice(-4).reverse()
        const acts = document.createElement('div'); acts.className = 'brain-tip-acts'
        for (const e of recent) {
          const row = document.createElement('div')
          const dotEl = document.createElement('span'); dotEl.style.color = ACTION_COLOR[e.action] ?? '#fff'; dotEl.textContent = '● '
          row.append(dotEl, `${describe(e, p.kind !== 'actor')} · ${ago(e.ts)}`)
          acts.append(row)
        }
        const h = document.createElement('div'); h.className = 'brain-tip-hint'; h.textContent = HINT[p.kind]
        const attn = p.kind === 'project' && p.project ? attnRef.current?.[p.project] : undefined
        const whyEl = document.createElement('div'); whyEl.className = 'brain-tip-why'
        if (attn) { whyEl.style.color = ATTN_COLOR[attn.level]; whyEl.textContent = attn.why.join(' · ') }
        tip.append(t, s, ...(attn ? [whyEl] : []), ...(recent.length ? [acts] : []), h)
        tip.style.display = 'block'
        const left = Math.min(cx - r.left + 14, r.width - 270)
        tip.style.left = `${Math.max(8, left)}px`
        tip.style.top = `${Math.max(8, cy - r.top + 14)}px`
      }
      let down: { x: number; y: number } | null = null
      const onMove = (e: PointerEvent) => {
        if (e.buttons) { if (hovered) show(null); return } // dragging: just rotate
        show(pickAt(e.clientX, e.clientY), e.clientX, e.clientY)
      }
      const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY } }
      const onUp = (e: PointerEvent) => {
        const moved = down ? Math.hypot(e.clientX - down.x, e.clientY - down.y) : 99
        down = null
        if (moved > 5) return
        const p = pickAt(e.clientX, e.clientY)
        if (p) { const { pos: _pos, radius: _r, ...pick } = p; pickRef.current?.(pick) } // eslint-disable-line @typescript-eslint/no-unused-vars
      }
      const onLeave = () => show(null)
      const canvas = renderer.domElement
      canvas.addEventListener('pointermove', onMove)
      canvas.addEventListener('pointerdown', onDown)
      canvas.addEventListener('pointerup', onUp)
      canvas.addEventListener('pointerleave', onLeave)

      // ---- Search: fly to something and highlight it ----
      const markerMat = new THREE.SpriteMaterial({ map: dot, color: 0xffffff, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending })
      const marker = new THREE.Sprite(markerMat)
      marker.visible = false
      world.add(marker)
      const found = label('', '#ffffff', 'brain-found')
      found.visible = false
      world.add(found)
      let fly: { cam0: THREE.Vector3; cam1: THREE.Vector3; tgt0: THREE.Vector3; tgt1: THREE.Vector3; start: number; done?: () => void } | null = null
      const flyTo = (target: THREE.Vector3, cam: THREE.Vector3, done?: () => void) => {
        fly = { cam0: camera.position.clone(), cam1: cam, tgt0: controls.target.clone(), tgt1: target.clone(), start: performance.now(), done }
      }
      const focus = (id: string) => {
        const p = [...(api.current?.actorPicks ?? []), ...picks].find((x) => x.id === id)
        if (!p) return false
        focused = p
        controls.autoRotate = false
        show(null)
        // Look at it from outside: along its direction from the center (notes sit in the center, so keep the current side).
        const dir = p.pos.length() > 1 ? p.pos.clone().normalize() : camera.position.clone().sub(controls.target).normalize()
        const cam = p.pos.clone().add(dir.multiplyScalar(p.kind === 'file' || p.kind === 'note' ? 12.5 : 15))
        const color = p.kind === 'actor' && p.actor ? actorColor(p.actor.id) : p.kind === 'note' ? '#bff7ff' : '#ffffff'
        markerMat.color.set(color)
        marker.position.copy(p.pos)
        marker.visible = true
        found.element.textContent = p.label
        found.element.style.color = color
        found.position.copy(p.pos).add(new THREE.Vector3(0, p.kind === 'file' || p.kind === 'note' ? 0.9 : 1.4, 0))
        found.visible = true
        flyTo(p.pos, cam, () => {
          // Open its hover card where it landed, so "click to open" is right there.
          if (focused !== p) return
          const r = renderer.domElement.getBoundingClientRect()
          v.copy(p.pos).project(camera)
          show(p, r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height)
        })
        return true
      }
      const reset = () => {
        if (!focused) return
        focused = null
        marker.visible = false
        found.visible = false
        show(null)
        const dir = camera.position.clone().sub(controls.target).normalize()
        flyTo(new THREE.Vector3(), dir.multiplyScalar(40.5), () => { controls.autoRotate = !hovered })
      }

      // ---- Render loop ----
      let frame = 0
      let running = true
      const resize = () => {
        const w = el.clientWidth, h = el.clientHeight
        renderer.setSize(w, h)
        labels.setSize(w, h)
        composer.setSize(w, h)
        camera.aspect = w / Math.max(h, 1)
        camera.updateProjectionMatrix()
      }
      const ro = new ResizeObserver(resize)
      ro.observe(el)
      resize()

      const setLowPower = (on: boolean) => {
        renderer.setPixelRatio(on ? 1 : Math.min(window.devicePixelRatio, 2))
        bloom.enabled = !on
        resize()
      }
      setLowPower(lowPower)

      const loop = (t: number) => {
        frame = requestAnimationFrame(loop)
        if (!running) return
        if (fly) {
          const k = Math.min(1, Math.max(0, (t - fly.start) / 1000))
          const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2 // ease in-out
          camera.position.lerpVectors(fly.cam0, fly.cam1, e)
          controls.target.lerpVectors(fly.tgt0, fly.tgt1, e)
          if (k >= 1) { const done = fly.done; fly = null; done?.() }
        }
        controls.update()
        if (focused) {
          const pulse = 0.5 + 0.5 * Math.sin(t / 200)
          const base = focused.kind === 'file' || focused.kind === 'note' ? 1.4 : 2.4
          marker.scale.setScalar(base + pulse * base * 0.8)
          markerMat.opacity = 0.55 + pulse * 0.45
        }
        const beat = 0.45 + 0.4 * Math.sin(t / 260)
        for (const h of pulsing) { h.material.opacity = beat; h.scale.setScalar(2.6 + beat * 1.4) }
        for (let i = effects.length - 1; i >= 0; i--) {
          if (!effects[i].update(t)) {
            effects[i].dispose()
            effects.splice(i, 1)
          }
        }
        composer.render()
        labels.render(scene, camera)
      }
      frame = requestAnimationFrame(loop)
      const onVis = () => { running = !document.hidden } // pause when the tab is hidden: saves battery
      document.addEventListener('visibilitychange', onVis)

      api.current = { scene: world as unknown as THREE.Scene, positions, actorGroup, actorPos: new Map(), actorPicks: [], effects, captions: new Map(), paintProjects, focus, reset, dot, setLowPower }
      paintProjects(attnRef.current)

      return () => {
        cancelAnimationFrame(frame)
        document.removeEventListener('visibilitychange', onVis)
        canvas.removeEventListener('pointermove', onMove)
        canvas.removeEventListener('pointerdown', onDown)
        canvas.removeEventListener('pointerup', onUp)
        canvas.removeEventListener('pointerleave', onLeave)
        ro.disconnect()
        controls.dispose()
        scene.traverse((o) => {
          const m = o as THREE.Mesh
          m.geometry?.dispose()
          const mat = m.material as THREE.Material | undefined
          mat?.dispose?.()
        })
        composer.dispose()
        renderer.dispose()
        el.innerHTML = ''
        api.current = null
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [graph])

    useEffect(() => { api.current?.setLowPower(lowPower) }, [lowPower])
    useEffect(() => { api.current?.paintProjects(attention) }, [attention])

    // ---- Chats and agents: colored cubes outside the shell ----
    useEffect(() => {
      const a = api.current
      if (!a) return
      for (const child of [...a.actorGroup.children]) {
        a.actorGroup.remove(child)
        if (child instanceof CSS2DObject) child.element.remove()
      }
      a.actorPos.clear()
      a.actorPicks = []
      actors.forEach((actor, i) => {
        const dir = fibonacciDir(i * 3 + 1, Math.max(actors.length * 3, 8))
        const pos = dir.multiplyScalar(R * 1.32)
        a.actorPos.set(actor.id, pos)
        const kindName = actor.kind === 'agent' ? 'agent' : actor.kind === 'chat' ? 'Ask chat' : 'Claude Code chat'
        a.actorPicks.push({ kind: 'actor', id: actor.id, label: actor.label, project: actor.project, actor, pos: pos.clone(), radius: 22,
          sub: `${kindName} · ${actor.status}${actor.topic && actor.topic !== actor.label ? ` · "${actor.topic}"` : ''}` })
        const color = actorColor(actor.id)
        const active = actor.status === 'working' || actor.status === 'running'
        const cube = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.45, 0.45), new THREE.MeshBasicMaterial({ color }))
        cube.position.copy(pos)
        a.actorGroup.add(cube)
        const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: a.dot, color, transparent: true, opacity: active ? 0.75 : 0.35, depthWrite: false, blending: THREE.AdditiveBlending }))
        glow.position.copy(pos)
        glow.scale.setScalar(active ? 1.9 : 1.2)
        a.actorGroup.add(glow)
        const text = actor.label.length > 18 ? actor.label.slice(0, 17) + '…' : actor.label
        const l = label(text.toUpperCase(), color, 'brain-label-actor')
        l.position.copy(pos.clone().add(new THREE.Vector3(0, -0.9, 0)))
        a.actorGroup.add(l)
      })
    }, [actors, graph])

    // ---- Beams ----
    useImperativeHandle(ref, () => ({
      focus: (id: string) => api.current?.focus(id) ?? false,
      reset: () => api.current?.reset(),
      fire(entry: LogEntry) {
        const a = api.current
        if (!a) return
        // Chats/agents not drawn on the sphere still fire, from their direction just outside it.
        let from = a.actorPos.get(entry.actor)
        if (!from) {
          let h = 0
          for (let i = 0; i < entry.actor.length; i++) h = (h * 31 + entry.actor.charCodeAt(i)) >>> 0
          from = fibonacciDir(h % 97, 97).multiplyScalar(R * 1.6)
        }
        const to = a.positions.get(entry.node) ?? a.positions.get(`project:${entry.project}`) ?? new THREE.Vector3()
        const color = new THREE.Color(entry.action === 'READ' || entry.action === 'SEARCH' ? actorColor(entry.actor) : ACTION_COLOR[entry.action] ?? '#ffffff')
        // A slightly curved path, bending toward the center like the reference.
        const mid = from.clone().add(to).multiplyScalar(0.5).multiplyScalar(0.45)
        const curve = new THREE.QuadraticBezierCurve3(from.clone(), mid, to.clone())
        const geo = new THREE.BufferGeometry().setFromPoints(curve.getPoints(32))
        const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false })
        const line = new THREE.Line(geo, mat)
        const spark = new THREE.Sprite(new THREE.SpriteMaterial({ map: a.dot, color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }))
        spark.scale.setScalar(1.0)
        const flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: a.dot, color, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }))
        flash.position.copy(to)
        a.scene.add(line, spark, flash)
        // A short caption where the beam lands: "harness edited Sidebar.tsx". One per spot (a newer one replaces it), at most 3 on screen.
        const key = entry.node || entry.project
        const old = a.captions.get(key)
        if (old) { old.obj.removeFromParent(); old.el.remove(); a.captions.delete(key) }
        if (a.captions.size >= 3) {
          const [oldestKey, oldest] = [...a.captions.entries()].sort((x, y) => x[1].born - y[1].born)[0]
          oldest.obj.removeFromParent(); oldest.el.remove(); a.captions.delete(oldestKey)
        }
        const cap = label(describe(entry), new THREE.Color(color).getStyle(), 'brain-caption')
        cap.position.copy(to).add(new THREE.Vector3(0, 0.9, 0))
        a.scene.add(cap)
        const capInfo = { el: cap.element, obj: cap, born: performance.now() }
        a.captions.set(key, capInfo)
        a.effects.push({
          update: (t) => {
            if (a.captions.get(key) !== capInfo) return false
            const age = (t - capInfo.born) / 1000
            cap.element.style.opacity = String(age < 0.3 ? age / 0.3 : age < 2.6 ? 1 : Math.max(0, 1 - (age - 2.6) / 0.6))
            return age < 3.2
          },
          dispose: () => {
            if (a.captions.get(key) === capInfo) a.captions.delete(key)
            cap.removeFromParent(); cap.element.remove()
          },
        })
        const start = performance.now()
        a.effects.push({
          update: (t) => {
            const age = (t - start) / 1000
            const travel = Math.min(1, age / 0.45)
            spark.position.copy(curve.getPoint(travel))
            spark.material.opacity = age < 0.45 ? 1 : Math.max(0, 1 - (age - 0.45) * 4)
            mat.opacity = age < 0.45 ? travel * 0.9 : Math.max(0, 0.9 - (age - 0.45) * 0.6)
            const f = Math.max(0, age - 0.4)
            flash.material.opacity = f > 0 ? Math.max(0, 1 - f * 1.6) : 0
            flash.scale.setScalar(1 + f * 4)
            return age < 2
          },
          dispose: () => {
            a.scene.remove(line, spark, flash)
            geo.dispose(); mat.dispose(); spark.material.dispose(); flash.material.dispose()
          },
        })
      },
    }))

    return <div ref={mount} className="relative h-full w-full overflow-hidden" />
  },
)
