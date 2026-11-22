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

export const BrainSphere = forwardRef<BrainHandle, { graph: Graph | null; actors: Actor[]; lowPower: boolean }>(
  function BrainSphere({ graph, actors, lowPower }, ref) {
    const mount = useRef<HTMLDivElement>(null)
    const api = useRef<{
      scene: THREE.Scene
      positions: Map<string, THREE.Vector3>
      actorGroup: THREE.Group
      actorPos: Map<string, THREE.Vector3>
      effects: Effect[]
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
        const l = label(p.label, '#7dd3fc', 'brain-label-project')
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
          filaments.push(center.x, center.y, center.z, lobe.x * 0.4, lobe.y * 0.4, lobe.z * 0.4)
          const count = Math.min(80, Math.max(2, Math.ceil((n.lines ?? 20) / 12)))
          const spread = 0.25 + Math.min(1.1, count / 50)
          const c = cyan.clone().lerp(teal, rand() * 0.6)
          for (let k = 0; k < count; k++) {
            pts.push(center.x + gauss(rand) * spread, center.y + gauss(rand) * spread, center.z + gauss(rand) * spread)
            const b = 0.22 + rand() * 0.38
            cols.push(c.r * b, c.g * b, c.b * b)
            sizes.push(0.18)
          }
        } else if (n.kind === 'note') {
          const p = new THREE.Vector3(gauss(rand), gauss(rand), gauss(rand)).multiplyScalar(R * 0.08)
          positions.set(n.id, p)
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
        controls.update()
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

      api.current = { scene: world as unknown as THREE.Scene, positions, actorGroup, actorPos: new Map(), effects, dot, setLowPower }

      return () => {
        cancelAnimationFrame(frame)
        document.removeEventListener('visibilitychange', onVis)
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

    // ---- Chats and agents: colored cubes outside the shell ----
    useEffect(() => {
      const a = api.current
      if (!a) return
      for (const child of [...a.actorGroup.children]) {
        a.actorGroup.remove(child)
        if (child instanceof CSS2DObject) child.element.remove()
      }
      a.actorPos.clear()
      actors.forEach((actor, i) => {
        const dir = fibonacciDir(i * 3 + 1, Math.max(actors.length * 3, 8))
        const pos = dir.multiplyScalar(R * 1.32)
        a.actorPos.set(actor.id, pos)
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
