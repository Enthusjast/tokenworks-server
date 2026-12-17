// 五段与中国科大有关的场景。坐标系是 192×108 的遮罩画布：
// 颜色 rgb(半径, 不透明度, 0)，半径 255 表示圆点直径等于两个格子，不透明度 255 表示最实。
// 画布每帧先涂黑，所以 globalAlpha 会同时缩小圆点和降低不透明度，用来做淡入淡出。

const TAU = Math.PI * 2
const W = 192
const H = 108

const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value))
/** p 在 [a, b] 上线性走过 0→1。 */
const ramp = (p, a, b) => clamp((p - a) / (b - a))
const smooth = x => x * x * (3 - 2 * x)
const easeOut = x => 1 - (1 - x) ** 3
const easeIn = x => x ** 3
const easeInOut = x => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2)
const lerp = (a, b, t) => a + (b - a) * t
/** 进入 [a, a+rise] 渐显，[b-fall, b] 渐隐。 */
const window_ = (p, a, b, rise, fall) => smooth(ramp(p, a, a + rise)) * (1 - smooth(ramp(p, b - fall, b)))

function ink(g, size, alpha) {
  const color = `rgb(${Math.round(clamp(size, 0, 255))},${Math.round(clamp(alpha, 0, 255))},0)`
  g.fillStyle = color
  g.strokeStyle = color
}

function dot(g, x, y, r) {
  g.beginPath()
  g.arc(x, y, Math.max(0, r), 0, TAU)
  g.fill()
}

function line(g, x1, y1, x2, y2) {
  g.beginPath()
  g.moveTo(x1, y1)
  g.lineTo(x2, y2)
  g.stroke()
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath()
  g.moveTo(x + r, y)
  g.arcTo(x + w, y, x + w, y + h, r)
  g.arcTo(x + w, y + h, x, y + h, r)
  g.arcTo(x, y + h, x, y, r)
  g.arcTo(x, y, x + w, y, r)
  g.closePath()
}

const COMMON = [
  '红专并进', '理实交融', 'iħ∂ψ/∂t = Ĥψ', '∇·E = ρ/ε₀', 'E = mc²', 'S = k ln W',
  'ΔxΔp ≥ ħ/2', 'e^{iπ} + 1 = 0', '∮B·dl = μ₀I', 'USTC 1958', '词元工坊',
]

// ── 合肥光源 · 光之眼。主角是瞳孔（储存环），三段式：
//    一、点亮：一个光脉冲沿直线加速器跑来，经注入线进环，第一圈把储存环“画”亮，环形大厅由内向外绽开；
//    二、汇聚：四周的粒子沿五条旋臂螺旋落向瞳孔，越近越快、越到后面越密，电子团的彗尾越拖越长直到连成整圈；
//    三、睁眼：粒子到齐的一瞬瞳孔一亮，一圈光波向外荡开——内圈的那一道减速成为眼睑，光束线像虹膜一样缓缓旋转着展开。
//    之后静静停一拍再淡出，标语：追光者，逐日人。
//    画法上尽量用明暗渐变而不是平涂（半色调靠圆点大小的渐变才好看），线条有粗细，运动有秩序。
//    圆点模式下看上去的浓淡 ≈ 不透明度 × 圆点半径²，所以柔光用小而淡的点，虹膜用大而实的点，虹膜才是最浓的一层。
//    深浅两种外观：深色下墨是光（暗底上的亮点），瞳仁留黑、高光是亮点；浅色下墨是墨（白底上的深色），
//    瞳仁用最浓的墨、高光留白，否则会像一张底片。其余部分两种外观共用：虹膜比眼白浓，深色下是发光的虹膜，浅色下是深色的虹膜。
//    视角按航拍效果图：从正前方斜俯视地面（环约压成 3:4），近大远小；瞳孔中心对准首页标题，标语从瞳孔里浮出。 ──
const VIEW = { cx: 96, cy: 54, yaw: -0.04, pitch: 0.8, focal: 260, scale: 1 }
const EYE = { width: 88, upper: 60, lower: 50, start: 36 }
const IRIS = { inner: 14, outer: 28, ring: 30.2, road: 33.4 }
const SITE = {
  booster: { x: 41, y: -1, r: 4.2 },
  linac: { x1: 23, x2: 70, y: 40.5, half: 2.6 },
  inject: [17.6, 24.5],
}
/** 地面上的同心圆与辐条（园区的环路）：离瞳孔越远越淡。 */
const GROUND_RINGS = [44, 58, 76, 98, 124]
const INJECT_ANGLE = Math.atan2(SITE.inject[1], SITE.inject[0])
const easeOutExpo = x => (x >= 1 ? 1 : 1 - 2 ** (-10 * x))

/** 地面坐标（原点在瞳孔中心）→ 画布坐标，第三个值是该处的缩放，用来按远近缩放点的大小。 */
function project(x, y) {
  const cos = Math.cos(VIEW.yaw)
  const sin = Math.sin(VIEW.yaw)
  const x1 = x * cos - y * sin
  const y1 = x * sin + y * cos
  const depth = -y1 * Math.sin(VIEW.pitch)
  const k = VIEW.focal / (VIEW.focal + depth) * VIEW.scale
  return [VIEW.cx + x1 * k, VIEW.cy + y1 * Math.cos(VIEW.pitch) * k, k]
}

function trace(g, points, begin = true) {
  if (begin) g.beginPath()
  points.forEach(([x, y], index) => {
    const [px, py] = project(x, y)
    if (index === 0) g.moveTo(px, py)
    else g.lineTo(px, py)
  })
}

function ringPoints(radius, from = 0, to = TAU, steps = 72) {
  return Array.from({ length: steps + 1 }, (_, k) => {
    const a = from + (to - from) * k / steps
    return [radius * Math.cos(a), radius * Math.sin(a)]
  })
}

/** 眼形：从包住储存环的圆（open=0）拉成两角尖的杏仁形（open=1），上眼睑的弧比下眼睑高一些。t 从外眼角起，sin t < 0 的一半是上眼睑。 */
function eyePoints(open, scale = 1, from = 0, to = TAU, steps = 96) {
  return Array.from({ length: steps + 1 }, (_, k) => {
    const t = from + (to - from) * k / steps
    const sin = Math.sin(t)
    const x = lerp(EYE.start * Math.cos(t), EYE.width * Math.cos(t), open)
    const y = lerp(EYE.start * sin, (sin < 0 ? EYE.upper : EYE.lower) * sin * Math.abs(sin) ** 0.82, open)
    return [x * scale, y * scale]
  })
}

function groundLine(g, x1, y1, x2, y2) {
  const [a, b] = project(x1, y1)
  const [c, d] = project(x2, y2)
  line(g, a, b, c, d)
}

function groundDot(g, x, y, radius) {
  const [px, py, k] = project(x, y)
  dot(g, px, py, radius * k)
}

/** 沿一串地面上的点描线，线宽随位置变化（两头细中间粗），用来画有笔锋的眼睑。 */
function strokeTapered(g, points, width) {
  const projected = points.map(([x, y]) => project(x, y))
  g.lineCap = 'round'
  for (let i = 0; i < projected.length - 1; i++) {
    g.lineWidth = width((i + 0.5) / (projected.length - 1))
    line(g, projected[i][0], projected[i][1], projected[i + 1][0], projected[i + 1][1])
  }
  g.lineCap = 'butt'
}

/** 在地面上作画：用瞳孔中心处的局部线性变换近似透视，给贴地的渐变光晕用。 */
function onGround(g, paint) {
  const [x0, y0] = project(0, 0)
  const [x1, y1] = project(1, 0)
  const [x2, y2] = project(0, 1)
  g.save()
  g.transform(x1 - x0, y1 - y0, x2 - x0, y2 - y0, x0, y0)
  paint()
  g.restore()
}

/** 以原点为心的径向渐变圆盘；stops 是 [位置, 圆点半径, 不透明度]。 */
function glow(g, inner, outer, stops) {
  const gradient = g.createRadialGradient(0, 0, inner, 0, 0, outer)
  for (const [offset, size, alpha] of stops) gradient.addColorStop(offset, `rgb(${Math.round(size)},${Math.round(alpha)},0)`)
  g.fillStyle = gradient
  g.beginPath()
  g.arc(0, 0, outer, 0, TAU)
  g.fill()
}

const lightSource = {
  id: 'light-source',
  name: { zh: '合肥光源', en: 'Hefei Light Source' },
  slogan: { zh: '追光者，逐日人', en: 'Chase the light, pursue the sun' },
  durationMs: 7800,
  // 只用圆点：这一段靠渐变、细线和小粒子，换成文字填充就只剩一个眼睛形状的字块。
  fills: ['dots'],
  // 标语只在播完后出现，文字填充里不放标语里的词。
  phrases: [...COMMON, '合肥光源', 'NSRL', 'HALF', '同步辐射', 'P = e²cγ⁴/6πε₀ρ²', 'E = γmc²', 'λ = hc/E'],
  setup(random) {
    // 汇聚的粒子：分在五条旋臂上，到达时间越往后越密（渐强），0.595 前全部落进储存环。
    const count = 110
    const particles = Array.from({ length: count }, (_, index) => {
      const arrive = 0.25 + 0.345 * Math.sqrt((index + random()) / count)
      return {
        arrive,
        start: Math.max(0.12, arrive - 0.15 - random() * 0.1),
        angle: (index % 5) * TAU / 5 + (random() - 0.5) * 0.9,
        radius: 70 + random() * 55,
        swirl: 1.9 + random() * 0.8,
        size: random() < 0.12 ? 1.5 + random() * 0.4 : 0.6 + random() * 0.5,
      }
    })
    return { particles }
  },
  draw(g, p, { particles }, view) {
    const dark = view?.dark !== false
    const arrived = particles.filter(item => p >= item.arrive).length / particles.length
    const site = smooth(ramp(p, 0, 0.06))
    const lids = smooth(ramp(p, 0.6, 0.625))
    const open = easeOutExpo(ramp(p, 0.6, 0.84))
    const wave = ramp(p, 0.6, 0.92)
    const waveRadius = lerp(IRIS.road, 175, easeOut(wave))

    // 0. 地面：同心环路和辐条，远处渐淡；汇聚时有一道道向内收的暗涌，光波荡过时逐圈亮一下。
    const ground = smooth(ramp(p, 0.02, 0.2))
    g.lineWidth = 0.6
    GROUND_RINGS.forEach((radius, index) => {
      const far = 1 - index / GROUND_RINGS.length
      const suction = 0.72 + 0.28 * Math.sin(radius * 0.16 + p * 46)
      const hit = wave > 0 && wave < 1 ? Math.max(0, 1 - Math.abs(radius - waveRadius) / 16) : 0
      g.globalAlpha = clamp(ground * (0.3 + 0.7 * far) * suction + hit * 0.8)
      ink(g, 105, 62 + 150 * hit)
      trace(g, ringPoints(radius, 0, TAU, 96))
      g.stroke()
    })
    for (let k = 0; k < 16; k++) {
      const a = k * TAU / 16 + 0.2
      for (const [from, to, level] of [[40, 66, 0.55], [66, 100, 0.32], [100, 140, 0.14]]) {
        g.globalAlpha = ground * level
        ink(g, 100, 62)
        groundLine(g, Math.cos(a) * from, Math.sin(a) * from, Math.cos(a) * to, Math.sin(a) * to)
      }
    }
    if (wave > 0 && wave < 1) {
      g.globalAlpha = (1 - wave) ** 2 * 0.7
      ink(g, 120, 200)
      g.lineWidth = 1
      trace(g, ringPoints(waveRadius, 0, TAU, 96))
      g.stroke()
    }
    g.globalAlpha = 1

    // 1. 眼睛里面：眼白是一层从瞳孔向眼角淡下去的光；光束线沿储存环切线展开，像虹膜一样整体缓缓旋转。
    if (lids > 0) {
      g.save()
      trace(g, eyePoints(open))
      g.clip()
      g.globalAlpha = lids
      onGround(g, () => glow(g, IRIS.road, 94, [[0, 140, 78], [0.4, 118, 40], [1, 90, 6]]))
      const spin = p * 0.9
      g.lineWidth = 0.8
      for (let i = 0; i < 24; i++) {
        const phi = i * TAU / 24 + spin
        const grow = easeOut(ramp(p, 0.66 + i * 0.004, 0.86 + i * 0.004))
        if (grow <= 0) continue
        const x = Math.cos(phi) * IRIS.ring
        const y = Math.sin(phi) * IRIS.ring
        const tx = -Math.sin(phi)
        const ty = Math.cos(phi)
        const length = 96 * grow
        // 一条光束线分四段画，越往外越淡。
        for (let k = 0; k < 4; k++) {
          g.globalAlpha = lids * [1, 0.7, 0.42, 0.2][k]
          ink(g, 112, 175)
          groundLine(g, x + tx * length * k / 4, y + ty * length * k / 4, x + tx * length * (k + 1) / 4, y + ty * length * (k + 1) / 4)
        }
        // 每条线上一粒光子匀速向外，彼此错开半拍。
        const photon = (p * 2.4 + i * 0.37) % 1
        g.globalAlpha = lids * smooth(ramp(p, 0.76, 0.84)) * (1 - photon)
        ink(g, 235, 255)
        groundDot(g, x + tx * 96 * photon, y + ty * 96 * photon, 1.1)
      }
      g.restore()
      g.globalAlpha = 1
    }

    // 2. 园区：直线加速器是两道细线，注入线接到储存环；右侧是增强器小环。注入完成后退到背景里。
    const quiet = 1 - 0.55 * smooth(ramp(p, 0.1, 0.24))
    const { linac, booster } = SITE
    g.globalAlpha = site * quiet
    ink(g, 110, 130)
    g.lineWidth = 0.7
    groundLine(g, linac.x1, linac.y - linac.half, linac.x2, linac.y - linac.half)
    groundLine(g, linac.x1, linac.y + linac.half, linac.x2, linac.y + linac.half)
    for (let x = linac.x1; x <= linac.x2 + 0.01; x += (linac.x2 - linac.x1) / 8) groundLine(g, x, linac.y - linac.half, x, linac.y + linac.half)
    groundLine(g, linac.x1, linac.y, SITE.inject[0], SITE.inject[1])
    trace(g, ringPoints(booster.r, 0, TAU, 36).map(([x, y]) => [x + booster.x, y + booster.y]))
    g.stroke()
    groundLine(g, IRIS.road, booster.y, booster.x - booster.r, booster.y)
    ink(g, 200, 235)
    groundDot(g, booster.x + Math.cos(p * 30) * booster.r, booster.y + Math.sin(p * 30) * booster.r, 1)
    g.globalAlpha = 1
    // 光脉冲：沿加速器跑来（身后留下一段亮线），再顺注入线进环。
    if (p >= 0.015 && p < 0.1) {
      const run = easeIn(ramp(p, 0.015, 0.075))
      const turn = smooth(ramp(p, 0.075, 0.1))
      const x = turn > 0 ? lerp(linac.x1, SITE.inject[0], turn) : lerp(linac.x2, linac.x1, run)
      const y = turn > 0 ? lerp(linac.y, SITE.inject[1], turn) : linac.y
      if (turn === 0) {
        for (let k = 0; k < 4; k++) {
          const from = lerp(x, linac.x2, k / 4 * 0.6)
          const to = lerp(x, linac.x2, (k + 1) / 4 * 0.6)
          g.globalAlpha = [0.9, 0.6, 0.35, 0.15][k]
          ink(g, 140, 220)
          g.lineWidth = 1.1
          groundLine(g, from, linac.y, to, linac.y)
        }
      }
      g.globalAlpha = 1
      ink(g, 255, 255)
      groundDot(g, x, y, 2.2)
    }

    // 3. 储存环外的光晕：粒子落进来越多越亮。
    const bloom = easeOut(ramp(p, 0.12, 0.3))
    if (bloom > 0) {
      // 眼睛睁开后由眼白那层光接替，这层退掉，免得两层叠起来比虹膜还浓。
      g.globalAlpha = bloom * (0.12 + 0.36 * arrived) * (1 - lids)
      g.globalCompositeOperation = 'lighter'
      onGround(g, () => glow(g, IRIS.inner, 52, [[0, 205, 125], [0.45, 175, 62], [1, 120, 0]]))
      g.globalCompositeOperation = 'source-over'
      g.globalAlpha = 1
    }

    // 4. 环形大厅（虹膜）：由内向外绽开，外缘亮、内缘暗；条纹长短相间、缓缓转动。略有一点高度。瞳仁是深色的，里面一道细环。
    if (bloom > 0) {
      const outer = lerp(IRIS.inner + 0.5, IRIS.outer, bloom)
      const band = () => {
        trace(g, ringPoints(outer))
        g.closePath()
        trace(g, ringPoints(IRIS.inner).reverse(), false)
        g.closePath()
      }
      ink(g, 0, 0)
      trace(g, ringPoints(outer + 0.6))
      g.fill()
      g.save()
      g.translate(0, 2.2)
      ink(g, 75, 80)
      trace(g, ringPoints(outer))
      g.fill()
      g.restore()
      ink(g, 0, 0)
      trace(g, ringPoints(IRIS.inner))
      g.fill()
      g.save()
      band()
      g.clip('evenodd')
      const lit = 165 + 75 * arrived
      onGround(g, () => glow(g, IRIS.inner, IRIS.outer, [[0, 150, 125], [0.55, 180, lit * 0.82], [1, 208, lit]]))
      g.restore()
      if (!dark) {
        // 浅色外观：瞳仁是最浓的墨，粒子落进来越多越浓。
        g.save()
        trace(g, ringPoints(IRIS.inner - 0.5))
        g.clip()
        g.globalAlpha = bloom * (0.25 + 0.75 * arrived)
        onGround(g, () => glow(g, 0, IRIS.inner, [[0, 218, 240], [0.7, 195, 205], [1, 168, 150]]))
        g.restore()
      }
      const turn = p * 1.1
      // 条纹只压暗一些而不是挖空：圆点的格子分不清太细的黑线，挖空了反而显得虹膜发白。
      g.lineWidth = 0.6
      ink(g, 105, 84)
      for (let k = 0; k < 48; k++) {
        const a = k * TAU / 48 + turn
        const from = k % 2 === 0 ? IRIS.inner + 0.8 : (IRIS.inner + IRIS.outer) / 2
        if (from >= outer - 0.6) continue
        groundLine(g, Math.cos(a) * from, Math.sin(a) * from, Math.cos(a) * (outer - 0.6), Math.sin(a) * (outer - 0.6))
      }
      g.globalAlpha = bloom
      // 瞳仁里的两道细环：深色外观是亮线，浅色外观在浓墨里留白。
      if (dark) ink(g, 125, 200)
      else ink(g, 0, 0)
      g.lineWidth = 0.7
      trace(g, ringPoints(IRIS.inner - 2.4))
      g.stroke()
      if (dark) ink(g, 100, 80)
      else ink(g, 150, 110)
      trace(g, ringPoints(IRIS.inner - 7))
      g.stroke()
      ink(g, 100, 92)
      g.lineWidth = 0.6
      trace(g, ringPoints(IRIS.road))
      g.stroke()
      g.globalAlpha = 1
    }

    // 5. 储存环与电子团：电子团注入后的第一圈把环画亮；之后越转越快，彗尾越拖越长，直到连成整圈。
    g.globalAlpha = site * 0.5
    ink(g, 105, 70)
    g.lineWidth = 0.8
    trace(g, ringPoints(IRIS.ring))
    g.stroke()
    g.globalAlpha = 1
    if (p >= 0.1) {
      const q = p - 0.1
      const laps = 6 * q + 20 * q * q
      const head = INJECT_ANGLE + laps * TAU
      ink(g, 150, 250)
      g.lineWidth = 1.5
      trace(g, ringPoints(IRIS.ring, INJECT_ANGLE, INJECT_ANGLE + Math.min(1, laps) * TAU, Math.max(2, Math.round(72 * Math.min(1, laps)))))
      g.stroke()
      const tail = lerp(0.5, TAU, smooth(ramp(p, 0.2, 0.56)))
      for (let k = 72; k >= 0; k--) {
        const f = 1 - k / 72
        const a = head - tail * k / 72
        g.globalAlpha = f * f
        ink(g, 150 + 105 * f, 255)
        groundDot(g, Math.cos(a) * IRIS.ring, Math.sin(a) * IRIS.ring, 0.6 + 2 * f * f)
      }
      g.globalAlpha = 1
    }

    // 6. 汇聚的粒子：对数螺线向内，越近转得越快、越亮，各拖一小段渐细的尾迹，落进储存环时轻轻一闪。
    for (const item of particles) {
      if (p < item.start || p > item.arrive + 0.03) continue
      const span = Math.log(item.radius / IRIS.ring)
      const at = u => {
        const e = easeIn(clamp(u))
        const radius = item.radius * (IRIS.ring / item.radius) ** e
        const a = item.angle + item.swirl * e * span
        return [Math.cos(a) * radius, Math.sin(a) * radius]
      }
      const u = (p - item.start) / (item.arrive - item.start)
      if (u <= 1) {
        const appear = smooth(clamp(u / 0.2))
        for (let k = 5; k >= 0; k--) {
          const [x, y] = at(u - k * 0.03)
          const f = 1 - k / 6
          g.globalAlpha = appear * (0.35 + 0.65 * u) * f
          ink(g, 150 + 105 * u, 255)
          groundDot(g, x, y, item.size * (0.75 + 0.5 * u) * (0.4 + 0.6 * f))
        }
      } else {
        const flash = 1 - (p - item.arrive) / 0.03
        const [x, y] = at(1)
        g.globalAlpha = flash * 0.9
        ink(g, 255, 255)
        groundDot(g, x, y, 1.2 + flash)
      }
    }
    g.globalAlpha = 1

    // 7. 眼睑：光波里最内的一道减速成为眼睛的轮廓，刚出现时最亮。有笔锋——眼角细、中间粗，上眼睑重、下眼睑轻，上方再跟一道淡淡的褶。
    if (lids > 0) {
      const birth = 1 + 0.7 * (1 - ramp(p, 0.6, 0.72))
      const swell = s => Math.sin(Math.PI * s)
      g.globalAlpha = lids
      ink(g, 165, 255)
      strokeTapered(g, eyePoints(open, 1, Math.PI, TAU, 64), s => (0.8 + 1.8 * swell(s)) * birth)
      ink(g, 130, 195)
      strokeTapered(g, eyePoints(open, 1, 0, Math.PI, 64), s => (0.5 + 0.8 * swell(s)) * birth)
      g.globalAlpha = lids * smooth(ramp(p, 0.72, 0.86))
      ink(g, 105, 100)
      strokeTapered(g, eyePoints(open, 1.17, Math.PI + 0.5, TAU - 0.5, 48), s => 0.3 + 0.6 * swell(s))
      g.globalAlpha = 1
    }

    // 8. 瞳孔里的高光：一点主光、一点副光，加一弯反光，眼睛就活了。
    const glint = smooth(ramp(p, 0.7, 0.8))
    if (glint > 0) {
      g.globalAlpha = glint
      // 深色外观高光是亮点；浅色外观高光是浓墨里的留白。
      if (dark) ink(g, 255, 255)
      else ink(g, 0, 0)
      groundDot(g, -5.5, -5.5, 2.8)
      groundDot(g, 4.6, 4.8, 1.1)
      if (dark) ink(g, 130, 170)
      g.lineWidth = 0.9
      trace(g, ringPoints(IRIS.inner - 4.6, Math.PI * 1.08, Math.PI * 1.42, 16))
      g.stroke()
      g.globalAlpha = 1
    }

    // 9. 粒子到齐的一瞬，瞳孔一亮：快起慢落。
    const flare = smooth(ramp(p, 0.575, 0.61)) * (1 - easeOut(ramp(p, 0.612, 0.72)))
    if (flare > 0) {
      // 浅色外观里这一下是一团墨，收着点，不要糊成一块。
      g.globalAlpha = flare * (dark ? 1 : 0.72)
      g.globalCompositeOperation = 'lighter'
      onGround(g, () => glow(g, 0, 54, [[0, 255, 255], [0.36, 238, 200], [0.7, 185, 66], [1, 120, 0]]))
      g.globalCompositeOperation = 'source-over'
      g.globalAlpha = 1
    }
  },
}

// ── 樱花 · 词元成花：主角是画面中央的一朵花。花瓣就是词元（token）：一片一片随风汇聚成一朵五瓣樱花，
//    五片花瓣再像逐个生成的词元那样，依次落成词元工坊标志的五个方块——字母 T（It Works / Token Works）。
//    三段：一、花开（0–24%）：两枝樱花从左右上角探进来，花沿枝条由根到梢次第开放；
//    二、花舞（到 60%）：风起，花瓣离枝，沿同一方向的螺线向中央汇聚，由疏到密、由慢到快；中央的花苞越聚越大、越转越快；
//    三、成花成词（60% 起）：花瓣到齐的一瞬，花苞绽开成一朵大樱花（全片唯一的高潮：一亮、一圈花瓣荡开）；
//    停半拍后，五片花瓣按“左、中、右、干、末”的顺序旋落成五个方块，最后落下的是最亮的那一格（正在生成的词元）。
//    花心对准标题上方一点，T 整个落在输入框上沿之上。深浅两种外观共用一套浓淡，只有方块的轻重次序按标志在亮底、暗底上的观感对调。 ──
const BLOOM = { cx: 96, cy: 48, petal: 20, hub: 2.2 }
const TOKEN = { side: 14, pitch: 16, corner: 3.1 }
/** 标志的五格（相对花心）：横梁三格、竖干一格、末尾一格；后两个数是深色、浅色外观下的浓度。接手的花瓣见 PETAL_OF。 */
const TOKENS = [[-1, -1, 225, 225], [0, -1, 225, 225], [1, -1, 225, 225], [0, 0, 205, 255], [0, 1, 255, 190]]
/** 第 k 格由哪一片花瓣落成：花瓣 0 朝上，顺时针依次是右上、右下、左下、左上。 */
const PETAL_OF = [4, 0, 1, 3, 2]
const OUTLINE = 48

function cubicAt(a, b, c, d, t) {
  const u = 1 - t
  return [0, 1].map(i => u * u * u * a[i] + 3 * u * u * t * b[i] + 3 * u * t * t * c[i] + t * t * t * d[i])
}

/** 樱花花瓣的轮廓：长度为 1，基部在下、瓣尖朝上，尖端有一个缺口；坐标相对花瓣中心（基部在 (0, 0.56)）。从基部沿右缘到缺口，再沿左缘回来。 */
const PETAL = (() => {
  const half = []
  for (let k = 0; k < 17; k++) half.push(cubicAt([0, 0], [0.2, -0.1], [0.6, -0.56], [0.33, -0.92], k / 17))
  for (let k = 0; k <= 7; k++) half.push(cubicAt([0.33, -0.92], [0.25, -1.02], [0.07, -1.0], [0, -0.93], k / 7))
  const right = half.slice(0, OUTLINE / 2 + 1)
  const left = right.slice(1, -1).reverse().map(([x, y]) => [-x, y])
  return [...right, ...left].map(([x, y]) => [x, y + 0.56])
})()
/** 小花和飞舞的花瓣用的简化轮廓。 */
const PETAL_SMALL = PETAL.filter((_, index) => index % 3 === 0)

/** 圆角方块的轮廓：边长为 1，点数、起点（底边中点）和走向与花瓣轮廓一一对应，两者逐点插值就是花瓣变方块。 */
const SQUARE = (() => {
  const r = TOKEN.corner / TOKEN.side
  const flat = 0.5 - r
  const arc = Math.PI * r / 2
  const total = 2 * flat + 2 * arc + (1 - 2 * r)
  const at = s => {
    if (s <= flat) return [s, 0.5]
    s -= flat
    if (s <= arc) return [flat + r * Math.sin(s / r), 0.5 - r + r * Math.cos(s / r)]
    s -= arc
    if (s <= 1 - 2 * r) return [0.5, 0.5 - r - s]
    s -= 1 - 2 * r
    if (s <= arc) return [flat + r * Math.cos(s / r), -0.5 + r - r * Math.sin(s / r)]
    return [flat - (s - arc), -0.5]
  }
  const right = Array.from({ length: OUTLINE / 2 + 1 }, (_, k) => at(total * k / (OUTLINE / 2)))
  const left = right.slice(1, -1).reverse().map(([x, y]) => [-x, y])
  return [...right, ...left]
})()

function tracePoints(g, points, sx, sy = sx) {
  g.beginPath()
  for (const [x, y] of points) g.lineTo(x * sx, y * sy)
  g.closePath()
}

const quadAt = (a, b, c, t) => [0, 1].map(i => (1 - t) ** 2 * a[i] + 2 * (1 - t) * t * b[i] + t * t * c[i])
/** easeOut 的反函数：枝条长到 t 处时的进度，用来让花在枝条长到之后才开。 */
const reach = (from, to, t) => from + (to - from) * (1 - (1 - t) ** (1 / 3))

/** 两枝樱花：主枝是三次曲线，小枝是从主枝 at 处分出去的二次曲线；blossoms 里是花在枝上的位置（0–1）。 */
const BRANCHES = [
  {
    curve: [[-6, 11], [20, 6], [38, 23], [63, 20]], width: 3.1, from: 0, to: 0.2, blossoms: [0.1, 0.24, 0.4, 0.52, 0.66, 0.8, 0.92, 1],
    twigs: [
      { at: 0.28, via: [18, 25], end: [30, 34], blossoms: [0.45, 0.78, 1] },
      { at: 0.55, via: [41, 13], end: [52, 8], blossoms: [0.55, 1] },
      { at: 0.8, via: [51, 29], end: [59, 35], blossoms: [0.6, 1] },
    ],
  },
  {
    curve: [[198, 20], [172, 30], [152, 11], [127, 17]], width: 2.6, from: 0.05, to: 0.23, blossoms: [0.2, 0.42, 0.58, 0.8, 1],
    twigs: [
      { at: 0.35, via: [170, 32], end: [161, 40], blossoms: [0.6, 1] },
      { at: 0.65, via: [147, 11], end: [140, 8], blossoms: [0.6, 1] },
    ],
  },
]
const TWIG_SPAN = 0.07

/** 枝上的花：位置、大小、朝向固定（构图是定好的），只有飞舞的花瓣随种子变化。 */
const BLOSSOMS = (() => {
  const list = []
  let seed = 20
  const noise = () => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
  const add = (x, y, open, tip) => {
    const side = list.length % 2 === 0 ? 1 : -1
    const px = x + (noise() - 0.5) * 2.4
    const py = y + side * (tip ? 0 : 1.6 + noise() * 1.6)
    list.push({
      x: px, y: py, radius: (tip ? 4.4 : 3.3) + noise() * 1.3, turn: noise() * TAU,
      open: open + 0.025 + noise() * 0.05, far: Math.hypot(px - BLOOM.cx, py - BLOOM.cy),
    })
  }
  for (const branch of BRANCHES) {
    for (const t of branch.blossoms) add(...cubicAt(...branch.curve, t), reach(branch.from, branch.to, t), t === 1)
    for (const twig of branch.twigs) {
      const root = cubicAt(...branch.curve, twig.at)
      const start = reach(branch.from, branch.to, twig.at)
      for (const s of twig.blossoms) add(...quadAt(root, twig.via, twig.end, s), reach(start, start + TWIG_SPAN, s), s === 1)
    }
  }
  return list
})()

/** 画面边缘的淡出：窗口比场景的画布宽（或高）时，探出画面的枝条和飘出去的花瓣是渐渐隐去的，不会被齐齐切断。 */
const edge = (x, y) => smooth(ramp(x, 0, 22)) * smooth(ramp(W - x, 0, 22)) * smooth(ramp(y, 0, 7)) * smooth(ramp(H - y, 0, 12))

/** 沿采样点描一段有笔锋的线：宽度从 from 渐细到 to，只画到 grow 处；alpha 是整体的不透明度。 */
function strokeBranch(g, pointAt, grow, from, to, alpha) {
  if (grow <= 0) return
  const steps = 28
  g.lineCap = 'round'
  let last = pointAt(0)
  for (let k = 1; k <= steps; k++) {
    const t = k / steps * grow
    const next = pointAt(t)
    g.lineWidth = lerp(from, to, t)
    g.globalAlpha = alpha * edge(next[0], next[1])
    line(g, last[0], last[1], next[0], next[1])
    last = next
  }
  g.lineCap = 'butt'
}

/** 一朵五瓣小花：open 是开放程度，花心留一点空再点一粒花蕊。 */
function blossom(g, x, y, radius, turn, open) {
  g.save()
  g.translate(x, y)
  g.rotate(turn)
  for (let k = 0; k < 5; k++) {
    g.rotate(TAU / 5)
    g.save()
    g.translate(0, -radius * (0.16 + 0.56 * 0.84))
    tracePoints(g, PETAL_SMALL, radius * 0.84 * (0.55 + 0.45 * open), radius * 0.84)
    g.fill()
    g.restore()
  }
  g.restore()
}

const sakura = {
  id: 'sakura',
  name: { zh: '樱花', en: 'Cherry Blossoms' },
  // It Works 双关 Token Works（负责人定的写法：首字母大写，不单独强调 T）。
  slogan: { zh: '词元成花，It Works', en: 'Tokens in bloom. It Works.' },
  durationMs: 8000,
  // 只用圆点：花瓣、枝条都是小而细的形状，换成文字就看不出来了。
  fills: ['dots'],
  phrases: [...COMMON, '樱花', '科大樱花', '樱花大道', 'Cerasus', 'token', 'next token'],
  setup(random) {
    // 汇聚的花瓣：各从一朵已经开了的花上离枝，到达时间越往后越密，0.58 前全部落进花苞。
    const count = 96
    const petals = Array.from({ length: count }, (_, index) => {
      const arrive = 0.24 + 0.34 * Math.sqrt((index + random()) / count)
      const ready = BLOSSOMS.filter(item => item.open + 0.05 <= arrive - 0.13)
      const source = ready.length > 0 ? ready[Math.floor(random() * ready.length)] : BLOSSOMS[0]
      const x = source.x + (random() - 0.5) * 3 - BLOOM.cx
      const y = source.y + (random() - 0.5) * 3 - BLOOM.cy
      return {
        arrive,
        start: Math.max(source.open + 0.05, arrive - 0.17 - random() * 0.1),
        radius: Math.hypot(x, y),
        angle: Math.atan2(y, x),
        swirl: 0.75 + random() * 0.5,
        size: 2.5 + random() * 1.7,
        turn: random() * TAU,
        spin: (random() < 0.5 ? -1 : 1) * (1.2 + random() * 1.6),
        flip: random() * TAU,
        sway: random() * TAU,
      }
    })
    // 绽开时荡出去的一圈花瓣。
    const burst = Array.from({ length: 30 }, (_, index) => ({
      angle: index * TAU / 30 + (random() - 0.5) * 0.16,
      reach: 46 + random() * 62,
      size: 2.6 + random() * 1.8,
      turn: random() * TAU,
      spin: (random() < 0.5 ? -1 : 1) * (1 + random() * 2),
      flip: random() * TAU,
    }))
    // 远近不同的几片闲花，自始至终缓缓斜落，定格的那一拍画面才是活的。
    const drift = Array.from({ length: 9 }, (_, index) => ({
      x: (index + random()) / 9 * (W + 60) - 50,
      y: -12 - random() * 30,
      fall: 70 + random() * 50,
      size: 2.6 + random() * 2.6,
      turn: random() * TAU,
      spin: (random() < 0.5 ? -1 : 1) * (0.6 + random()),
      flip: random() * TAU,
      sway: random() * TAU,
    }))
    return { petals, burst, drift }
  },
  draw(g, p, { petals, burst, drift }, view) {
    const dark = view?.dark !== false
    const { cx, cy } = BLOOM
    const arrived = petals.filter(item => p >= item.arrive).length / petals.length
    const bloom = easeOutExpo(ramp(p, 0.6, 0.72))
    const wave = ramp(p, 0.6, 0.9)
    const waveRadius = lerp(12, 150, easeOut(wave))
    const PEEL = { from: 0.66, step: 0.024, span: 0.085 }
    const peel = k => easeInOut(ramp(p, PEEL.from + k * PEEL.step, PEEL.from + k * PEEL.step + PEEL.span))
    const settled = smooth(ramp(p, PEEL.from, PEEL.from + 4 * PEEL.step + PEEL.span))

    /** 画一片飞着的花瓣：翻转用压扁宽度来表现。 */
    const flying = (x, y, size, turn, flip) => {
      g.save()
      g.translate(x, y)
      g.rotate(turn)
      tracePoints(g, PETAL_SMALL, size * (0.3 + 0.7 * Math.abs(Math.cos(flip))), size)
      g.fill()
      g.restore()
    }

    // 0. 花心四周的柔光：花瓣落进来越多越亮；成了方块之后收成淡淡的一圈。
    const halo = smooth(ramp(p, 0.22, 0.34))
    if (halo > 0) {
      g.save()
      g.translate(cx, cy)
      g.globalAlpha = halo * (0.2 + 0.5 * arrived) * (1 - 0.55 * settled) * (dark ? 1 : 0.8)
      glow(g, 0, lerp(22, 40, bloom), [[0, 178, 96], [0.5, 142, 40], [1, 96, 0]])
      g.restore()
      g.globalAlpha = 1
    }

    // 1. 枝条：由根到梢长出来，根粗梢细；风起之后退到背景里。
    const quiet = 1 - 0.4 * smooth(ramp(p, 0.4, 0.6))
    for (const branch of BRANCHES) {
      const grow = easeOut(ramp(p, branch.from, branch.to))
      ink(g, 150, 235)
      strokeBranch(g, t => cubicAt(...branch.curve, t), grow, branch.width, 0.7, quiet)
      for (const twig of branch.twigs) {
        const start = reach(branch.from, branch.to, twig.at)
        const root = cubicAt(...branch.curve, twig.at)
        ink(g, 135, 215)
        strokeBranch(g, s => quadAt(root, twig.via, twig.end, s), easeOut(ramp(p, start, start + TWIG_SPAN)), lerp(branch.width, 0.7, twig.at) * 0.62, 0.45, quiet)
      }
    }

    // 2. 枝上的花：先是一粒花苞，再弹开成五瓣；光波荡过时轻轻一亮。
    for (const item of BLOSSOMS) {
      const bud = smooth(ramp(p, item.open - 0.05, item.open))
      if (bud <= 0) continue
      const t = ramp(p, item.open, item.open + 0.09)
      const open = t <= 0 ? 0 : 1 + 2.2 * (t - 1) ** 3 + 1.2 * (t - 1) ** 2
      const hit = wave > 0 && wave < 1 ? Math.max(0, 1 - Math.abs(item.far - waveRadius) / 16) : 0
      const sway = Math.sin(p * 20 + item.turn) * 0.05 * smooth(ramp(p, 0.3, 0.45))
      g.globalAlpha = clamp(bud * (0.6 + 0.4 * quiet) + hit * 0.3) * edge(item.x, item.y)
      if (open <= 0.02) {
        ink(g, 175, 230)
        dot(g, item.x, item.y, 0.9 * bud)
        continue
      }
      ink(g, 178 + 50 * hit, 220 + 35 * hit)
      blossom(g, item.x, item.y, item.radius * (0.25 + 0.75 * open) * (1 + 0.16 * hit), item.turn + sway + (1 - open) * 0.8, open)
      ink(g, 255, 255)
      dot(g, item.x, item.y, item.radius * 0.17 * open)
    }
    g.globalAlpha = 1

    // 3. 闲花：缓缓斜落。
    const idle = smooth(ramp(p, 0.26, 0.42))
    if (idle > 0) {
      for (const item of drift) {
        const q = p - 0.26
        const x = item.x + q * 62 + Math.sin(item.sway + p * 9) * 5
        const y = item.y + q * item.fall * 1.6
        g.globalAlpha = idle * (0.3 + 0.07 * item.size) * edge(x, y)
        ink(g, 150, 170)
        flying(x, y, item.size, item.turn + item.spin * p * 6, item.flip + p * 13)
      }
      g.globalAlpha = 1
    }

    // 4. 汇聚的花瓣：对数螺线向内，同向旋转，越近越快；离枝时先飘一下，身后拖两片渐淡的残影。
    for (const item of petals) {
      if (p < item.start || p > item.arrive + 0.025) continue
      const span = Math.log(item.radius / 3)
      const at = u => {
        const e = clamp(u) ** 2.2
        const radius = item.radius * (3 / item.radius) ** e
        const a = item.angle + item.swirl * e * span
        const loose = (1 - e) * smooth(clamp(u * 4))
        return [
          cx + Math.cos(a) * radius + Math.sin(item.sway + u * 9) * 2.4 * loose,
          cy + Math.sin(a) * radius + 5 * loose * Math.sin(Math.PI * clamp(u * 1.4)),
        ]
      }
      const u = (p - item.start) / (item.arrive - item.start)
      if (u <= 1) {
        const appear = smooth(clamp(u / 0.14))
        for (let k = 2; k >= 0; k--) {
          const v = u - k * 0.04
          if (v < 0) continue
          const [x, y] = at(v)
          g.globalAlpha = appear * [1, 0.42, 0.18][k]
          ink(g, 172 + 70 * u, 205 + 50 * u)
          flying(x, y, item.size * (1 - 0.3 * u * u), item.turn + item.spin * v * 7, item.flip + v * 11)
        }
      } else {
        const flash = 1 - (p - item.arrive) / 0.025
        g.globalAlpha = flash * 0.85
        ink(g, 255, 255)
        dot(g, cx, cy, 2 + 2.5 * (1 - flash))
      }
    }
    g.globalAlpha = 1

    // 5. 花苞与大樱花。转动：花瓣落进来越多转得越快，绽开时很快停住，停在一瓣朝上。
    const first = petals.reduce((least, item) => Math.min(least, item.arrive), 1)
    const born = smooth(ramp(p, first, first + 0.04))
    if (born > 0) {
      const ACCEL = 86
      const spinAt = q => {
        const s = Math.min(q, 0.6) - 0.22
        const rush = s > 0 ? ACCEL * s ** 3 : 0
        return q <= 0.6 ? rush : rush + 3 * ACCEL * 0.38 ** 2 * 0.022 * (1 - Math.exp(-(q - 0.6) / 0.022))
      }
      const facing = spinAt(p) - spinAt(2) - Math.PI / 2
      const scale = lerp(lerp(0.2, 0.44, Math.sqrt(arrived)) * born, 1, bloom)
      // 花苞：五瓣收拢叠成一团，绽开时向外舒展。
      const wide = lerp(0.86, 1, bloom)
      const spread = lerp(0.3, 0.56, bloom)
      const length = BLOOM.petal * scale
      const hub = BLOOM.hub * scale
      const stamen = bloom * (1 - smooth(ramp(p, PEEL.from - 0.01, PEEL.from + 0.05)))

      // 花瓣的浓淡以花心为中心：基部淡一些（衬出花蕊），中段最浓，瓣尖略收。
      const body = g.createRadialGradient(cx, cy, 0, cx, cy, hub + length)
      const lit = 0.72 + 0.28 * Math.max(arrived * (1 - bloom), bloom)
      for (const [offset, size, alpha] of [[0, 150, 165], [0.34, 228, 250], [0.8, 214, 240], [1, 186, 214]]) {
        body.addColorStop(offset, `rgb(${Math.round(size * (0.86 + 0.14 * lit))},${Math.round(alpha * lit)},0)`)
      }

      for (let k = 0; k < 5; k++) {
        const petal = PETAL_OF[k]
        const m = peel(k)
        const theta = facing + petal * TAU / 5
        const [bx, by, darkInk, lightInk] = TOKENS[k]
        // 位置在极坐标里插值，花瓣是绕着花心旋落到格子上的；竖干那一格就在花心，角度不变、半径收到零。
        const endRadius = Math.hypot(bx, by) * TOKEN.pitch
        let endTheta = endRadius === 0 ? theta + 0.9 : Math.atan2(by, bx)
        endTheta += Math.round((theta - endTheta) / TAU) * TAU
        const radius = lerp(hub + spread * length, endRadius, m)
        const angle = lerp(theta, endTheta, m)
        // 朝向转到最近的一个直角上（方块转 90° 还是它自己）。
        const turn = theta + Math.PI / 2
        const rotate = lerp(turn, Math.round(turn / (Math.PI / 2)) * (Math.PI / 2), m)
        const swell = 1 + 0.1 * Math.sin(Math.PI * m)
        const x = cx + Math.cos(angle) * radius
        const y = cy + Math.sin(angle) * radius
        g.save()
        g.translate(x, y)
        g.rotate(rotate)
        g.beginPath()
        for (let i = 0; i < PETAL.length; i++) {
          g.lineTo(
            lerp(PETAL[i][0] * length * wide, SQUARE[i][0] * TOKEN.side, m) * swell,
            lerp(PETAL[i][1] * length, SQUARE[i][1] * TOKEN.side, m) * swell,
          )
        }
        g.closePath()
        g.restore()
        // 路径留在原处，回到画布坐标再填色：渐变按画布坐标算，不跟着花瓣转。
        g.globalAlpha = born
        g.fillStyle = body
        g.fill()
        if (m > 0) {
          const level = dark ? darkInk : lightInk
          const face = g.createLinearGradient(0, y - TOKEN.side / 2, 0, y + TOKEN.side / 2)
          face.addColorStop(0, `rgb(${Math.round(level * 0.9)},${level},0)`)
          face.addColorStop(1, `rgb(${level},${level},0)`)
          g.globalAlpha = born * m
          g.fillStyle = face
          g.fill()
        }
      }
      g.globalAlpha = 1

      // 花蕊：十根细丝，丝端各一粒；花瓣旋落时收起。
      if (stamen > 0) {
        g.globalAlpha = stamen
        for (let k = 0; k < 10; k++) {
          const a = facing + (k + 0.5) * TAU / 10
          const far = (k % 2 === 0 ? 0.36 : 0.27) * BLOOM.petal * bloom
          ink(g, 150, 235)
          g.lineWidth = 0.6
          line(g, cx + Math.cos(a) * hub * 0.6, cy + Math.sin(a) * hub * 0.6, cx + Math.cos(a) * far, cy + Math.sin(a) * far)
          ink(g, 255, 255)
          dot(g, cx + Math.cos(a) * far, cy + Math.sin(a) * far, 1.05)
        }
        dot(g, cx, cy, 1.5)
        g.globalAlpha = 1
      }

      // 最后一格落定时，轮廓向外荡一下：这是正在生成的那个词元。
      const tick = ramp(p, PEEL.from + 4 * PEEL.step + PEEL.span - 0.015, PEEL.from + 4 * PEEL.step + PEEL.span + 0.07)
      if (tick > 0 && tick < 1) {
        const grow = TOKEN.side * (1 + 0.7 * easeOut(tick))
        g.globalAlpha = (1 - tick) ** 2 * 0.8
        ink(g, 130, 210)
        g.lineWidth = 0.9
        roundRect(g, cx - grow / 2, cy + TOKEN.pitch - grow / 2, grow, grow, TOKEN.corner * grow / TOKEN.side)
        g.stroke()
        g.globalAlpha = 1
      }
    }

    // 6. 绽开时荡出去的一圈花瓣：快出慢收，边飞边转边淡。
    if (wave > 0 && wave < 1) {
      const out = easeOut(ramp(p, 0.6, 0.86))
      for (const item of burst) {
        const radius = 13 + item.reach * out
        const a = item.angle + 0.5 * out
        g.globalAlpha = smooth(ramp(p, 0.6, 0.625)) * (1 - smooth(ramp(p, 0.68, 0.86))) * edge(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius)
        ink(g, 205, 235)
        flying(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius, item.size, item.turn + item.spin * out * 5, item.flip + out * 9)
      }
      g.globalAlpha = 1
    }

    // 7. 花瓣到齐的一瞬，花心一亮：快起慢落。
    const flare = smooth(ramp(p, 0.585, 0.615)) * (1 - easeOut(ramp(p, 0.618, 0.72)))
    if (flare > 0) {
      g.save()
      g.translate(cx, cy)
      // 浅色外观里这一下是一团墨，收着点。
      g.globalAlpha = flare * (dark ? 0.8 : 0.55)
      g.globalCompositeOperation = 'lighter'
      glow(g, 0, 36, [[0, 255, 255], [0.3, 205, 150], [0.62, 120, 44], [1, 50, 0]])
      g.globalCompositeOperation = 'source-over'
      g.restore()
      g.globalAlpha = 1
    }
  },
}

// ── 墨子号 · 千里纠缠：主角是卫星。构图照《科学》2017 年 6 月 16 日那期的封面：卫星在上方，从斜上方看过去，
//    两翼左低右高地斜着展开；星体下方两台望远镜各发一束光，落到下方弧形的地球上；标语浮现在两束光之间的地球表面上。
//    三段：一、入轨（0–22%）：银河与地球的弧光亮起，卫星收着两翼从左上方滑到画面上方正中；
//    二、对准（到 60%）：太阳翼由内向外一节节展开；两座地面站亮起信标，信标光向上找到卫星，
//    望远镜随之转向各自的地面站；信标上的光点越跑越快，星体里的纠缠源越来越亮；
//    三、分发（60% 起）：对准的一瞬纠缠源一亮（全片唯一的高潮），两束光同时射向两座地面站，落地处各荡开一圈；
//    之后成对的光子同时出发、同时到达，两座地面站同时一闪——相隔千里，步调一致。
//    两束光和地面站都落在输入框上沿之上。深浅两种外观共用一套浓淡，只有星体的受光面和背光面对调。 ──
const SAT = { x: 96, y: 22, scale: 0.85 }
/** 卫星的斜视坐标：a 沿两翼（右高左低 13°），b 朝向观察者（投影成向右下），h 竖直向下；与封面图上太阳翼的平行四边形一致。 */
const SAT_U = [0.9744, -0.225]
const SAT_V = [0.342, 0.94]
const satPoint = (a, b, h = 0) => [a * SAT_U[0] + b * SAT_V[0], a * SAT_U[1] + b * SAT_V[1] + h]
const SAT_WING = { root: 13, length: 14, gap: 1.5, half: 5.5, level: 3.2 }
const SAT_BODY = { half: 11, depth: 6, height: 6.5 }
/** 两台望远镜：挂在星体下方，左小右大；长度和两端的宽度。 */
const SAT_SCOPES = [
  { mount: satPoint(-4.5, 4, 6.5), length: 7, width: [2.4, 3.2] },
  { mount: satPoint(5.5, 4, 6.5), length: 8.5, width: [3.2, 4.4] },
]
const EARTH = { x: 96, y: 306, r: 262 }
/** 两座地面站：在地球表面上、输入框上沿之上，左边那座略远略低（与封面一样不完全对称）。 */
const STATIONS = [[57, 67.5], [137, 65.5]]
const MILKY = { x: 96, y: 27, angle: -0.44, half: 18 }

/** 夜面上的城市灯光：位置固定，几簇聚在一起。 */
const CITY_LIGHTS = (() => {
  const list = []
  let seed = 7
  const noise = () => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
  for (const [angle, depth, count] of [[-0.3, 10, 9], [-0.2, 7, 12], [-0.085, 15, 13], [0.02, 5, 8], [0.11, 9, 12], [0.235, 13, 10], [0.31, 6, 7]]) {
    for (let k = 0; k < count; k++) {
      const a = angle + (noise() + noise() - 1) * 0.034
      const radius = EARTH.r - depth - (noise() + noise() - 1) * 4.5
      list.push({ x: EARTH.x + Math.sin(a) * radius, y: EARTH.y - Math.cos(a) * radius, size: 0.35 + noise() ** 2 * 0.55, ink: 175 + noise() * 80, phase: noise() * TAU })
    }
  }
  return list
})()

/** 画面四边的渐隐：把已经画好的内容向边缘压暗到没有（两个通道一起乘），铺满画面的底图（星空、地球）用它收边。 */
function vignette(g, left, right, top, bottom) {
  const strip = (x0, y0, x1, y1, x, y, w, h) => {
    const fade = g.createLinearGradient(x0, y0, x1, y1)
    fade.addColorStop(0, 'rgb(0,0,0)')
    fade.addColorStop(1, 'rgb(255,255,0)')
    g.fillStyle = fade
    g.fillRect(x, y, w, h)
  }
  g.globalAlpha = 1
  g.globalCompositeOperation = 'multiply'
  strip(0, 0, left, 0, 0, 0, left, H)
  strip(W, 0, W - right, 0, W - right, 0, right, H)
  strip(0, 0, 0, top, 0, 0, W, top)
  strip(0, H, 0, H - bottom, 0, H - bottom, W, bottom)
  g.globalCompositeOperation = 'source-over'
}

const micius = {
  id: 'micius',
  name: { zh: '墨子号', en: 'Micius' },
  slogan: { zh: '千里纠缠，星地同心', en: 'Entangled across a thousand miles, space and ground as one' },
  durationMs: 8000,
  // 只用圆点：星空、光束和卫星的细部都是小而细的形状。
  fills: ['dots'],
  phrases: [...COMMON, '墨子号 2016', '|Φ⁺⟩ = (|HH⟩+|VV⟩)/√2', 'QKD', '1200 km', 'Bell test', '星地量子通信', 'Micius'],
  setup(random) {
    // 星空：一多半的星聚在斜穿画面的银河带里，其余散在各处；地球挡住的地方不放。
    const stars = []
    const cos = Math.cos(MILKY.angle)
    const sin = Math.sin(MILKY.angle)
    for (let tries = 0; tries < 1200 && stars.length < 230; tries++) {
      let x = random() * W
      let y = random() * 66
      if (random() < 0.62) {
        const along = (random() - 0.5) * 240
        const off = (random() + random() + random() - 1.5) * 15
        x = MILKY.x + along * cos - off * sin
        y = MILKY.y + along * sin + off * cos
      }
      if (x < 1 || x > W - 1 || y < 1 || Math.hypot(x - EARTH.x, y - EARTH.y) < EARTH.r + 3) continue
      const bright = random() ** 3
      stars.push({ x, y, size: 0.36 + bright * 0.8, ink: 120 + bright * 120, phase: random() * TAU, speed: 8 + random() * 16 })
    }
    return { stars }
  },
  draw(g, p, { stars }, view) {
    const dark = view?.dark !== false
    const sky = smooth(ramp(p, 0, 0.12))
    const rise = smooth(ramp(p, 0, 0.1))
    const fire = 0.6
    const landed = 0.665

    // 0. 银河：一条斜穿画面的光带，沿带有明有暗；星星各自闪烁。
    g.save()
    g.translate(MILKY.x, MILKY.y)
    g.rotate(MILKY.angle)
    const across = g.createLinearGradient(0, -MILKY.half, 0, MILKY.half)
    for (const [offset, size, alpha] of [[0, 70, 0], [0.32, 92, 8], [0.5, 124, 66], [0.68, 92, 8], [1, 70, 0]]) across.addColorStop(offset, `rgb(${size},${alpha},0)`)
    g.globalAlpha = sky
    g.fillStyle = across
    g.fillRect(-130, -MILKY.half, 260, MILKY.half * 2)
    g.globalAlpha = 1
    g.globalCompositeOperation = 'multiply'
    const along = g.createLinearGradient(-130, 0, 130, 0)
    for (const [offset, level] of [[0, 70], [0.2, 235], [0.36, 130], [0.52, 255], [0.7, 150], [0.86, 225], [1, 80]]) along.addColorStop(offset, `rgb(${level},${level},0)`)
    g.fillStyle = along
    g.fillRect(-130, -MILKY.half, 260, MILKY.half * 2)
    g.globalCompositeOperation = 'source-over'
    g.restore()
    for (const star of stars) {
      g.globalAlpha = sky * (0.62 + 0.38 * Math.sin(star.phase + p * star.speed))
      ink(g, star.ink, 255)
      dot(g, star.x, star.y, star.size)
    }

    // 1. 地球：越靠近弧形的边缘越亮（大气），右边是昼半球略亮，左边夜面上有几簇城市灯光；边缘外是一圈薄薄的大气光。
    g.save()
    g.beginPath()
    g.arc(EARTH.x, EARTH.y, EARTH.r, 0, TAU)
    g.clip()
    // 只亮靠近边缘的一圈（约 32 个单位厚），再往下渐隐：下面反正被输入框挡住，圆点少画一些也省开销。
    const land = g.createRadialGradient(EARTH.x, EARTH.y, EARTH.r - 32, EARTH.x, EARTH.y, EARTH.r)
    for (const [offset, size, alpha] of [[0, 92, 0], [0.4, 108, 38], [0.74, 136, 96], [0.945, 186, 190], [1, 222, 238]]) land.addColorStop(offset, `rgb(${size},${alpha},0)`)
    g.globalAlpha = rise
    g.fillStyle = land
    g.fillRect(0, EARTH.y - EARTH.r - 1, W, H)
    g.globalAlpha = 1
    g.globalCompositeOperation = 'multiply'
    const daylight = g.createLinearGradient(0, 0, W, 0)
    daylight.addColorStop(0, 'rgb(170,170,0)')
    daylight.addColorStop(0.55, 'rgb(215,215,0)')
    daylight.addColorStop(1, 'rgb(255,255,0)')
    g.fillStyle = daylight
    g.fillRect(0, EARTH.y - EARTH.r - 1, W, H)
    g.globalCompositeOperation = 'source-over'
    for (const light of CITY_LIGHTS) {
      g.globalAlpha = rise * (0.6 + 0.4 * Math.sin(light.phase + p * 11))
      ink(g, light.ink, 255)
      dot(g, light.x, light.y, light.size)
    }
    g.restore()
    g.globalAlpha = rise
    g.globalCompositeOperation = 'lighter'
    const air = g.createRadialGradient(EARTH.x, EARTH.y, EARTH.r, EARTH.x, EARTH.y, EARTH.r + 7)
    for (const [offset, size, alpha] of [[0, 150, 92], [0.35, 112, 36], [1, 60, 0]]) air.addColorStop(offset, `rgb(${size},${alpha},0)`)
    g.fillStyle = air
    g.beginPath()
    g.arc(EARTH.x, EARTH.y, EARTH.r + 7, 0, TAU)
    g.arc(EARTH.x, EARTH.y, EARTH.r, 0, TAU, true)
    g.fill('evenodd')
    g.globalCompositeOperation = 'source-over'
    // 地球边缘那道亮线：正上方最亮最粗，向两侧渐细渐淡。
    ink(g, 228, 250)
    for (let s = 0; s < 40; s++) {
      const mid = (s + 0.5) / 40 * 2 - 1
      g.globalAlpha = rise * (1 - 0.55 * mid * mid)
      g.lineWidth = 1.1 - 0.5 * mid * mid
      g.beginPath()
      g.arc(EARTH.x, EARTH.y, EARTH.r - 0.3, -Math.PI / 2 + (s / 40 * 2 - 1) * 0.4, -Math.PI / 2 + ((s + 1) / 40 * 2 - 1) * 0.4 + 0.001)
      g.stroke()
    }
    vignette(g, 22, 22, 5, 12)

    // 卫星的位置：从左上方沿一道弧线滑进来、由小变大，就位后轻轻浮动。
    const approach = easeOut(ramp(p, 0.02, 0.22))
    const float = smooth(ramp(p, 0.22, 0.34))
    const k = SAT.scale * lerp(0.42, 1, approach)
    const ox = lerp(46, SAT.x, approach)
    const oy = lerp(11, SAT.y, easeInOut(ramp(p, 0.02, 0.22))) + Math.sin(p * 7.5) * 0.5 * float
    const lean = Math.sin(p * 5 + 1) * 0.012 * float + 0.1 * (1 - approach)
    const leanCos = Math.cos(lean)
    const leanSin = Math.sin(lean)
    const place = ([x, y]) => [ox + (x * leanCos - y * leanSin) * k, oy + (x * leanSin + y * leanCos) * k]
    const shape = points => {
      g.beginPath()
      for (const point of points) {
        const [x, y] = place(point)
        g.lineTo(x, y)
      }
      g.closePath()
    }
    const appear = smooth(ramp(p, 0.02, 0.1))

    // 望远镜：先朝正下方，信标光找到卫星后转向各自的地面站。mouths 是镜口，光束从这里出发。
    const aim = easeInOut(ramp(p, 0.36, 0.48))
    const scopes = SAT_SCOPES.map((scope, index) => {
      const mount = place(scope.mount)
      const dx = STATIONS[index][0] - mount[0]
      const dy = STATIONS[index][1] - mount[1]
      const far = Math.hypot(dx, dy)
      const ax = lerp(0, dx / far, aim)
      const ay = lerp(1, dy / far, aim)
      const unit = Math.hypot(ax, ay)
      const dir = [ax / unit, ay / unit]
      const mouth = [mount[0] + dir[0] * scope.length * k, mount[1] + dir[1] * scope.length * k]
      return { mount, dir, mouth, width: scope.width, station: STATIONS[index] }
    })
    const between = (from, to, t) => [lerp(from[0], to[0], t), lerp(from[1], to[1], t)]

    // 2. 地面站与信标：地面站亮起，一道细细的信标光向上找到卫星；光点沿信标向上跑，越跑越快。
    const wake = smooth(ramp(p, 0.27, 0.33))
    const seek = easeInOut(ramp(p, 0.3, 0.42))
    const q = Math.max(0, Math.min(p, fire) - 0.42)
    const beat = 6 * q + 110 * q * q
    const fired = smooth(ramp(p, fire, fire + 0.04))
    const spot = (x, y, radius, alpha, stops) => {
      if (alpha <= 0) return
      g.save()
      g.translate(x, y)
      g.scale(1, 0.45)
      g.globalAlpha = clamp(alpha)
      g.globalCompositeOperation = 'lighter'
      glow(g, 0, radius, stops)
      g.restore()
      g.globalCompositeOperation = 'source-over'
    }
    /** 成对的光子：第 j 对的出发时刻；飞行时间两边相同，所以同时到达。 */
    const PAIR = { first: 0.68, every: 0.045, flight: 0.06 }
    let arrival = 0
    for (let j = 0; j < 8; j++) {
      const since = p - (PAIR.first + j * PAIR.every + PAIR.flight)
      if (since >= 0 && since < 0.04) arrival = Math.max(arrival, 1 - since / 0.04)
    }
    for (const scope of scopes) {
      const [x, y] = scope.station
      spot(x, y, 6 + 2 * arrival, wake * (0.45 + 0.25 * ramp(p, 0.42, fire) + 0.3 * fired + 0.35 * arrival), [[0, 215, 190], [0.45, 160, 80], [1, 80, 0]])
      g.globalAlpha = wake
      ink(g, 255, 255)
      dot(g, x, y, 0.9 + 0.5 * arrival)
      if (seek > 0 && fired < 1) {
        g.lineWidth = 0.8
        for (let s = 0; s < 6; s++) {
          const from = between(scope.station, scope.mouth, seek * s / 6)
          const to = between(scope.station, scope.mouth, seek * (s + 1) / 6)
          g.globalAlpha = wake * (1 - fired) * lerp(0.95, 0.45, s / 5)
          ink(g, 132, 180)
          line(g, from[0], from[1], to[0], to[1])
        }
        if (q > 0) {
          for (let j = 0; j < 3; j++) {
            const f = (beat + j / 3) % 1
            const [tx, ty] = between(scope.station, scope.mouth, f)
            g.globalAlpha = (1 - fired) * Math.sin(Math.PI * f) ** 0.6
            ink(g, 235, 255)
            dot(g, tx, ty, 1.05)
          }
        }
      }
    }
    g.globalAlpha = 1

    // 3. 两束光：对准的一瞬同时射出，镜口处细、落地处宽，外面裹一层柔光；到达后稳定下来。
    const front = easeOut(ramp(p, fire, landed))
    if (front > 0) {
      const steady = 1 - 0.18 * smooth(ramp(p, landed, landed + 0.1))
      for (const scope of scopes) {
        const tip = between(scope.mouth, scope.station, front)
        const nx = -scope.dir[1]
        const ny = scope.dir[0]
        const cone = (near, far) => {
          g.beginPath()
          g.moveTo(scope.mouth[0] + nx * near, scope.mouth[1] + ny * near)
          g.lineTo(tip[0] + nx * far, tip[1] + ny * far)
          g.lineTo(tip[0] - nx * far, tip[1] - ny * far)
          g.lineTo(scope.mouth[0] - nx * near, scope.mouth[1] - ny * near)
          g.closePath()
          g.fill()
        }
        const far = lerp(0.6, 1.6, front)
        g.globalAlpha = 0.55 * steady
        ink(g, 122, 84)
        cone(1, far * 2)
        g.globalAlpha = steady
        ink(g, 176, 226)
        cone(0.5, far)
        if (front < 1) {
          ink(g, 255, 255)
          dot(g, tip[0], tip[1], 1.9)
        }
      }
      g.globalAlpha = 1
    }

    // 4. 卫星。先画远处的右翼和望远镜，再画星体，最后是近处的左翼。
    const wing = side => {
      let cursor = SAT_WING.root
      const first = easeOut(ramp(p, 0.21, 0.29))
      if (first <= 0) return
      g.globalAlpha = appear
      ink(g, 150, 215)
      g.lineWidth = Math.max(0.7, 0.9 * k)
      const hinge = place(satPoint(side * SAT_BODY.half, 0, SAT_WING.level))
      for (const b of [-SAT_WING.half * 0.7, SAT_WING.half * 0.7]) {
        const end = place(satPoint(side * lerp(SAT_BODY.half, SAT_WING.root, first), b * first, SAT_WING.level))
        line(g, hinge[0], hinge[1], end[0], end[1])
      }
      for (let j = 0; j < 3; j++) {
        const open = easeOut(ramp(p, 0.21 + j * 0.05, 0.29 + j * 0.05))
        if (open <= 0) break
        const a0 = side * cursor
        const a1 = side * (cursor + (SAT_WING.length - SAT_WING.gap) * open)
        const corners = [satPoint(a0, -SAT_WING.half, SAT_WING.level), satPoint(a1, -SAT_WING.half, SAT_WING.level), satPoint(a1, SAT_WING.half, SAT_WING.level), satPoint(a0, SAT_WING.half, SAT_WING.level)]
        shape(corners)
        // 每一节从后缘到前缘由亮到暗，像斜着受光的电池板。
        const [x0, y0] = place(corners[0])
        const [x1, y1] = place(corners[3])
        const sheen = g.createLinearGradient(x0, y0, x1, y1)
        sheen.addColorStop(0, 'rgb(222,244,0)')
        sheen.addColorStop(1, 'rgb(172,204,0)')
        g.fillStyle = sheen
        g.fill()
        // 中间一道缝只压暗一些：太细的挖空线圆点分不清。
        if (open >= 1) {
          const from = place(satPoint(a0, 0, SAT_WING.level))
          const to = place(satPoint(a1, 0, SAT_WING.level))
          ink(g, 150, 150)
          g.lineWidth = 0.7
          line(g, from[0], from[1], to[0], to[1])
        }
        cursor += SAT_WING.length * open
      }
    }
    wing(1)
    for (const scope of scopes) {
      const nx = -scope.dir[1] * k / 2
      const ny = scope.dir[0] * k / 2
      g.globalAlpha = appear
      ink(g, 178, 215)
      g.beginPath()
      g.moveTo(scope.mount[0] + nx * scope.width[0], scope.mount[1] + ny * scope.width[0])
      g.lineTo(scope.mouth[0] + nx * scope.width[1], scope.mouth[1] + ny * scope.width[1])
      g.lineTo(scope.mouth[0] - nx * scope.width[1], scope.mouth[1] - ny * scope.width[1])
      g.lineTo(scope.mount[0] - nx * scope.width[0], scope.mount[1] - ny * scope.width[0])
      g.closePath()
      g.fill()
    }
    const { half, depth, height } = SAT_BODY
    // 星体三个面：顶面受光，正面半明，侧面背光。浅色外观里受光面墨最淡、背光面墨最浓。
    const faces = [
      [[satPoint(-half, -depth), satPoint(-half, depth), satPoint(-half, depth, height), satPoint(-half, -depth, height)], dark ? [118, 150] : [246, 255]],
      [[satPoint(-half, depth), satPoint(half, depth), satPoint(half, depth, height), satPoint(-half, depth, height)], dark ? [160, 190] : [222, 242]],
      [[satPoint(-half, -depth), satPoint(half, -depth), satPoint(half, depth), satPoint(-half, depth)], dark ? [240, 255] : [150, 172]],
    ]
    for (const [points, [size, alpha]] of faces) {
      g.globalAlpha = appear
      shape(points)
      // 每个面从后上到前下略有明暗变化，不是一块平涂。
      const [x0, y0] = place(points[0])
      const [x1, y1] = place(points[2])
      const facet = g.createLinearGradient(x0, y0, x1, y1)
      facet.addColorStop(0, `rgb(${size},${alpha},0)`)
      facet.addColorStop(1, `rgb(${Math.round(size * 0.86)},${Math.round(alpha * 0.9)},0)`)
      g.fillStyle = facet
      g.fill()
    }
    // 顶上两根天线。
    g.globalAlpha = appear
    ink(g, 150, 215)
    g.lineWidth = 0.7
    for (const [a, b, tall] of [[-7, -4, 5.5], [7.5, -3.5, 4]]) {
      const foot = place(satPoint(a, b))
      const top = place(satPoint(a, b, -tall))
      line(g, foot[0], foot[1], top[0], top[1])
    }
    wing(-1)

    // 纠缠源：星体正面的一个窗口，对准之前越来越亮、跳得越来越快；镜口也跟着亮起来。
    const source = place(satPoint(1.5, depth, height * 0.52))
    const charge = ramp(p, 0.44, fire)
    const throb = 0.72 + 0.28 * Math.sin(beat * TAU)
    g.globalAlpha = appear
    ink(g, 0, 0)
    dot(g, source[0], source[1], 1.7 * k)
    if (charge > 0) {
      const level = p < fire ? charge * throb : 0.75
      g.save()
      g.translate(source[0], source[1])
      g.globalAlpha = level * 0.85
      g.globalCompositeOperation = 'lighter'
      glow(g, 0, 3 + 4 * charge, [[0, 255, 255], [0.4, 190, 130], [1, 70, 0]])
      g.restore()
      g.globalCompositeOperation = 'source-over'
      g.globalAlpha = level
      ink(g, 255, 255)
      dot(g, source[0], source[1], 1.2 * k)
      for (const scope of scopes) dot(g, scope.mouth[0], scope.mouth[1], 1.1 * k * (0.6 + 0.4 * charge))
    }
    g.globalAlpha = 1

    // 5. 成对的光子：两边同时出发、同时到达；到达时两座地面站同时一闪，各荡开一小圈。
    if (p >= landed) {
      const ring = (x, y, radius, alpha, width) => {
        if (alpha <= 0) return
        g.globalAlpha = clamp(alpha)
        g.lineWidth = width
        g.beginPath()
        g.ellipse(x, y, radius, radius * 0.42, 0, 0, TAU)
        g.stroke()
      }
      for (const scope of scopes) {
        const [x, y] = scope.station
        ink(g, 150, 215)
        for (const delay of [0, 0.035]) {
          const spread = ramp(p, landed + delay, landed + delay + 0.16)
          if (spread > 0 && spread < 1) ring(x, y, 3 + 22 * easeOut(spread), (1 - spread) ** 2 * (delay === 0 ? 0.9 : 0.5), 0.9)
        }
        for (let j = 0; j < 8; j++) {
          const leave = PAIR.first + j * PAIR.every
          const f = (p - leave) / PAIR.flight
          if (f > 0 && f < 1) {
            for (let tail = 2; tail >= 0; tail--) {
              const [px, py] = between(scope.mouth, scope.station, Math.max(0, f - tail * 0.05))
              g.globalAlpha = [1, 0.45, 0.2][tail]
              ink(g, 255, 255)
              dot(g, px, py, 1.25 - tail * 0.25)
            }
          }
          const since = p - leave - PAIR.flight
          if (since > 0 && since < 0.07) {
            ink(g, 140, 200)
            ring(x, y, 2.5 + 8 * easeOut(since / 0.07), (1 - since / 0.07) * 0.55, 0.7)
          }
        }
      }
      g.globalAlpha = 1
    }

    // 6. 对准的一瞬，纠缠源一亮：快起慢落。
    const flare = smooth(ramp(p, fire - 0.015, fire + 0.012)) * (1 - easeOut(ramp(p, fire + 0.014, fire + 0.11)))
    if (flare > 0) {
      g.save()
      g.translate(source[0], source[1])
      // 浅色外观里这一下是一团墨，收着点。
      g.globalAlpha = flare * (dark ? 0.85 : 0.58)
      g.globalCompositeOperation = 'lighter'
      glow(g, 0, 26, [[0, 255, 255], [0.3, 205, 150], [0.62, 120, 44], [1, 50, 0]])
      g.restore()
      g.globalCompositeOperation = 'source-over'
      g.globalAlpha = 1
    }
  },
}

// ── 九章 · 光量子计算原型机：主角是光学平台中央的干涉仪。角度照实验室的照片：从斜上方俯视整张平台，
//    两排光源一左一右斜着排开，光路向中央汇聚；后方是扇形排开的探测器阵列（五块面板、一百个通道，对应九章的 100 个模式）。
//    三段：一、上电（0–24%）：平台的孔阵浮现，泵浦光沿两排光源由远到近逐个点亮，探测器面板由中间向两边立起；
//    二、干涉（到 60%）：光子沿光路一拨拨射进干涉仪，越来越快；干涉仪里的光路网络从两头向中间逐层亮起；
//    三、取样（60% 起）：网络亮满的一瞬干涉仪一亮（全片唯一的高潮），光子沿光纤冲向探测器，一百个通道里亮起一组；
//    随后一组接一组地换（每一组是一次取样），最后停在一组上。每组亮 43 个通道，是九章平均探测到的光子数。
//    深浅两种外观共用一套浓淡，只有干涉仪的受光面和背光面对调。 ──
const TABLE = { cx: 96, cy: 57, focal: 240, sin: 0.69, cos: 0.72, scale: 1.15 }
/** 平台上的点（x 向右、z 向远处、h 向上）→ 画布坐标，第三个值是该处的缩放。 */
function onTable(x, z, h = 0) {
  const k = TABLE.focal / (TABLE.focal + z * TABLE.scale * TABLE.sin) * TABLE.scale
  return [TABLE.cx + x * k, TABLE.cy - (z * TABLE.cos + h) * k, k]
}
const CHIP = { half: 14, depth: 8, height: 5 }
/** 两排光源，每排十个，从远处的外侧斜着排到近处的内侧；target 是它射进干涉仪侧面的位置。 */
const SOURCES = [-1, 1].flatMap(side => Array.from({ length: 10 }, (_, index) => {
  const t = index / 9
  return { side, index, x: side * lerp(78, 38, t), z: lerp(34, -12, t), target: [side * CHIP.half, lerp(6, -6, t), 2.5] }
}))
/** 五块探测器面板：以干涉仪后方为圆心扇形排开，都朝着干涉仪；每块 5 列 4 行共 20 个通道。 */
const PANELS = Array.from({ length: 5 }, (_, index) => {
  const angle = (index - 2) * 0.47
  const x = 49 * Math.sin(angle)
  const z = -2 + 49 * Math.cos(angle)
  const tx = Math.cos(angle) * 11
  const tz = -Math.sin(angle) * 11
  return { index, from: [x - tx, z - tz], to: [x + tx, z + tz], foot: [x, z], height: 15, feed: [(index - 2) * 5, CHIP.depth, 2.5] }
})
const SAMPLING = { fire: 0.6, first: 0.655, every: 0.035, count: 5, clicks: 0.43 }

const jiuzhang = {
  id: 'jiuzhang',
  name: { zh: '九章', en: 'Jiuzhang' },
  slogan: { zh: '二百秒，六亿年', en: '200 seconds, 600 million years' },
  durationMs: 8000,
  // 只用圆点：孔阵、光路和探测器通道都是小点和细线。
  fills: ['dots'],
  phrases: [...COMMON, '九章 2020', 'Gaussian boson sampling', '100 modes', '76 photons', 'Hafnian', '玻色取样', '光量子计算'],
  setup(random) {
    return { salt: random() * 1000 }
  },
  draw(g, p, { salt }, view) {
    const dark = view?.dark !== false
    const { fire, first, every, count, clicks } = SAMPLING
    const stroke = (from, to) => line(g, from[0], from[1], to[0], to[1])
    const face = points => {
      g.beginPath()
      for (const [x, y] of points) g.lineTo(x, y)
      g.closePath()
    }
    // 光子的节拍：干涉阶段越来越快，取样开始后保持匀速。
    const q = Math.max(0, Math.min(p, fire) - 0.22)
    const beat = 5 * q + 60 * q * q + Math.max(0, p - fire) * 26
    // 当前是第几次取样；每换一组的瞬间整面探测器闪一下。
    const sample = p < first ? -1 : Math.min(count - 1, Math.floor((p - first) / every))
    const fresh = sample < 0 ? 0 : 1 - ramp(p - (first + sample * every), 0, 0.03)
    const clicked = port => {
      if (sample < 0) return false
      const noise = Math.sin((port + 1) * 12.9898 + sample * 78.233 + salt) * 43758.5453
      return noise - Math.floor(noise) < clicks
    }

    // 0. 光学平台的孔阵：近大远小，离中央越远越淡。
    const table = smooth(ramp(p, 0, 0.1))
    ink(g, 118, 150)
    for (let z = -32; z <= 88; z += 8) {
      for (let x = -136; x <= 136; x += 8) {
        const [sx, sy, k] = onTable(x, z)
        if (sx < 0 || sx > W || sy < 0 || sy > H) continue
        g.globalAlpha = table * edge(sx, sy) * (1 - Math.min(1, Math.hypot(x, z * 1.4) / 150)) * 0.9
        dot(g, sx, sy, 0.5 * k)
      }
    }

    // 1. 探测器面板：由中间向两边立起；没亮的通道是小点，亮了的通道又大又实，外面带一圈柔光。
    for (const panel of PANELS) {
      const up = easeOut(ramp(p, 0.08 + Math.abs(panel.index - 2) * 0.035, 0.2 + Math.abs(panel.index - 2) * 0.035))
      if (up <= 0) continue
      const tall = panel.height * up
      const corners = [onTable(...panel.from), onTable(...panel.to), onTable(...panel.to, tall), onTable(...panel.from, tall)]
      g.globalAlpha = up * 0.9
      ink(g, 104, 72)
      face(corners)
      g.fill()
      ink(g, 142, 200)
      g.lineWidth = 0.8
      face(corners)
      g.stroke()
      for (let row = 0; row < 4; row++) {
        for (let col = 0; col < 5; col++) {
          const u = (col + 0.5) / 5
          const [sx, sy, k] = onTable(lerp(panel.from[0], panel.to[0], u), lerp(panel.from[1], panel.to[1], u), tall * (row + 0.6) / 4.2)
          if (clicked(panel.index * 20 + row * 5 + col)) {
            g.globalAlpha = 0.5 + 0.3 * fresh
            ink(g, 150, 96)
            dot(g, sx, sy, (2.3 + 0.7 * fresh) * k)
            g.globalAlpha = 1
            ink(g, 255, 255)
            dot(g, sx, sy, (1.45 + 0.3 * fresh) * k)
          } else {
            g.globalAlpha = up * 0.85
            ink(g, 122, 160)
            dot(g, sx, sy, 0.7 * k)
          }
        }
      }
    }
    g.globalAlpha = 1

    // 2. 光纤：从干涉仪背面垂到台面，再接到每块面板脚下；每次取样时亮一下，第一次有光子沿着它冲过去。
    const wired = smooth(ramp(p, 0.2, 0.3))
    const rush = ramp(p, fire, first)
    for (const panel of PANELS) {
      const start = onTable(...panel.feed)
      const mid = onTable(lerp(panel.feed[0], panel.foot[0], 0.45), lerp(panel.feed[1], panel.foot[1], 0.45))
      const end = onTable(...panel.foot)
      const path = t => (t < 0.45 ? [lerp(start[0], mid[0], t / 0.45), lerp(start[1], mid[1], t / 0.45)] : [lerp(mid[0], end[0], (t - 0.45) / 0.55), lerp(mid[1], end[1], (t - 0.45) / 0.55)])
      g.globalAlpha = wired * (0.65 + 0.35 * fresh)
      ink(g, 124 + 60 * fresh, 150 + 100 * fresh)
      g.lineWidth = 0.7
      stroke(start, mid)
      stroke(mid, end)
      if (rush > 0 && rush < 1) {
        for (let j = 0; j < 3; j++) {
          const t = easeOut(rush) - j * 0.09
          if (t <= 0) continue
          g.globalAlpha = [1, 0.5, 0.25][j]
          ink(g, 255, 255)
          dot(g, ...path(Math.min(1, t)), 1.2 - j * 0.25)
        }
      }
    }
    g.globalAlpha = 1

    // 3. 两排光源：泵浦光沿每一排由远到近跑过去，跑到哪个点亮哪个；每个光源一道光路射向干涉仪的侧面，一左一右两把扇子。
    for (const source of SOURCES) {
      const lit = smooth(ramp(p, 0.05 + source.index * 0.015, 0.09 + source.index * 0.015))
      const foot = onTable(source.x, source.z)
      const top = onTable(source.x, source.z, 4.5)
      const target = onTable(...source.target)
      if (source.index > 0 && lit > 0) {
        const previous = SOURCES[source.index - 1 + (source.side > 0 ? 10 : 0)]
        g.globalAlpha = lit * 0.6
        ink(g, 110, 110)
        g.lineWidth = 0.6
        stroke(onTable(previous.x, previous.z), foot)
      }
      const shown = edge(foot[0], foot[1])
      g.globalAlpha = (0.45 + 0.55 * lit) * shown
      ink(g, 150, 200)
      g.lineWidth = 1.5 * top[2]
      stroke(foot, top)
      if (lit <= 0) continue
      g.globalAlpha = lit * (0.55 + 0.35 * ramp(p, 0.22, fire))
      ink(g, 128, 165)
      g.lineWidth = 0.7
      stroke(top, target)
      g.globalAlpha = lit
      ink(g, 240, 255)
      dot(g, top[0], top[1], 1.05 * top[2])
      if (q > 0) {
        const f = (beat + source.index * 0.37) % 1
        g.globalAlpha = Math.sin(Math.PI * f) ** 0.5
        ink(g, 255, 255)
        dot(g, lerp(top[0], target[0], f), lerp(top[1], target[1], f), 1.15)
      }
    }
    g.globalAlpha = 1

    // 4. 干涉仪：一块扁平的盒子，顶面上六条光路来回交叉；网络从两头向中间逐层亮起，亮满就是高潮。
    const { half, depth, height } = CHIP
    const built = smooth(ramp(p, 0.02, 0.12))
    const mesh = ramp(p, 0.26, 0.58)
    const top = [onTable(-half, depth, height), onTable(half, depth, height), onTable(half, -depth, height), onTable(-half, -depth, height)]
    const front = [onTable(-half, -depth, height), onTable(half, -depth, height), onTable(half, -depth), onTable(-half, -depth)]
    // 浅色外观里受光的顶面墨淡、背光的正面墨浓。
    g.globalAlpha = built
    ink(g, ...(dark ? [128, 150] : [232, 245]))
    face(front)
    g.fill()
    const glowing = p < fire ? 0.3 * mesh : 0.45
    ink(g, ...(dark ? [150 + 60 * glowing, 150 + 70 * glowing] : [128, 120 + 60 * glowing]))
    face(top)
    g.fill()
    g.lineWidth = 0.7
    for (let lane = 0; lane < 6; lane++) {
      for (let step = 0; step < 8; step++) {
        const reached = 1 - Math.abs(step - 3.5) / 4
        const on = p >= fire ? 1 : smooth(clamp((mesh - (1 - reached) * 0.8) / 0.2))
        const zAt = s => (lane - 2.5) * 2.4 + ((s + lane) % 2 === 0 ? -1.1 : 1.1)
        const from = onTable(-half + step * half / 4, zAt(step), height)
        const to = onTable(-half + (step + 1) * half / 4, zAt(step + 1), height)
        const pulse = 0.75 + 0.25 * Math.sin(beat * TAU + step * 0.9 + lane)
        g.globalAlpha = built * (0.3 + 0.7 * on * pulse)
        ink(g, 150 + 100 * on, 150 + 105 * on)
        stroke(from, to)
      }
    }
    g.globalAlpha = 1

    // 5. 网络亮满的一瞬，干涉仪一亮：快起慢落。
    const flare = smooth(ramp(p, fire - 0.015, fire + 0.012)) * (1 - easeOut(ramp(p, fire + 0.014, fire + 0.11)))
    if (flare > 0) {
      const [sx, sy] = onTable(0, 0, height)
      g.save()
      g.translate(sx, sy)
      g.scale(1, 0.7)
      // 浅色外观里这一下是一团墨，收着点。
      g.globalAlpha = flare * (dark ? 0.85 : 0.58)
      g.globalCompositeOperation = 'lighter'
      glow(g, 0, 30, [[0, 255, 255], [0.3, 205, 150], [0.62, 120, 44], [1, 50, 0]])
      g.restore()
      g.globalCompositeOperation = 'source-over'
      g.globalAlpha = 1
    }
  },
}

// ── 瀚海星云（科大 BBS）：瀚海是星海，不是大海——整个画面是宇宙。主角是画面中央的星云。
//    三段：一、瀚海（0–22%）：一片漆黑里星星由少到多亮起来，铺满整个画面，缓缓漂移；
//    二、汇聚（到 60%）：四面八方的星沿同一方向的螺线向中央流去，越来越多、越来越快，
//    在中央聚成一团越转越快的光；
//    三、星云（60% 起）：星到齐的一瞬那团光一亮（全片唯一的高潮），舒展成旋涡状的星云（两条旋臂各绕一圈多，盘面里散着淡淡的星，中心最亮）；
//    之后星云缓缓转着，四周留下的星照旧闪烁，停一拍。
//    星云整个在输入框上沿之上，标语从星云中心浮现。深浅两种外观共用一套浓淡。 ──
// wind 是旋臂从中心到边缘转过的角度：约一圈又四分之一。只转半圈的话两条臂连起来是一个字母 S，不像星系。
const NEBULA = { x: 96, y: 40, radius: 42, flat: 0.52, tilt: -0.28, folded: 0.14, wind: 7.8 }
/** 旋臂上半径比例 t 处的角度：里面绕得紧、外面舒展（近似对数螺线）。 */
const armAngle = t => NEBULA.wind * t ** 0.62
/** 星云盘面上的点（半径、角度）→ 画布坐标：盘面压扁再斜过来。 */
function onNebula(radius, angle, grown = 1) {
  const x = Math.cos(angle) * radius * grown
  const y = Math.sin(angle) * radius * grown * NEBULA.flat
  return [NEBULA.x + x * Math.cos(NEBULA.tilt) - y * Math.sin(NEBULA.tilt), NEBULA.y + x * Math.sin(NEBULA.tilt) + y * Math.cos(NEBULA.tilt)]
}

const hanhai = {
  id: 'hanhai',
  name: { zh: '瀚海星云', en: 'Hanhai Nebula' },
  slogan: { zh: '承瀚海之辽阔，比星云之光华', en: 'Vast as the sea of stars, bright as the nebula' },
  durationMs: 8000,
  // 只用圆点：满天都是小星点。
  fills: ['dots'],
  phrases: [...COMMON, '瀚海星云', 'bbs.ustc.edu.cn', 'BBS', '1996', '十大', '精华区', '版面'],
  setup(random) {
    // 汇进星云的星：起初散在整个画面上，后来落到两条旋臂上。旋臂有宽度，越靠里越散，中心是一团。
    // 六成在旋臂上，四成散在整个盘面里（暗一些、小一些）：盘面有星，旋臂只是其中更亮更密的部分。
    const stars = Array.from({ length: 380 }, (_, index) => {
      const t = random() ** 0.8
      const disc = random() < 0.4
      const arrive = 0.26 + 0.33 * Math.sqrt((index + random()) / 380)
      const fromX = random() * W
      const fromY = random() * 84
      return {
        radius: clamp(0.05 + 0.95 * t + (random() - 0.5) * 0.1, 0.02, 1) * NEBULA.radius,
        angle: disc ? random() * TAU : (index % 2) * Math.PI + armAngle(t) + (random() + random() + random() - 1.5) * (0.5 - 0.3 * t),
        size: disc ? 0.35 + random() ** 3 * 0.45 : 0.45 + random() ** 3 * 0.95,
        ink: disc ? 125 + random() * 60 : 170 + random() * 85,
        phase: random() * TAU,
        born: random() * 0.2,
        arrive,
        start: arrive - 0.2 - random() * 0.08,
        fromRadius: Math.hypot(fromX - NEBULA.x, fromY - NEBULA.y),
        fromAngle: Math.atan2(fromY - NEBULA.y, fromX - NEBULA.x),
      }
    })
    // 留在四周的星：不动，只闪。
    const sky = Array.from({ length: 150 }, () => ({ x: random() * W, y: random() * 92, size: 0.3 + random() ** 3 * 0.75, ink: 120 + random() * 110, phase: random() * TAU, speed: 8 + random() * 14, born: random() * 0.22 }))
    return { stars, sky }
  },
  draw(g, p, { stars, sky }, view) {
    const dark = view?.dark !== false
    const fire = 0.6
    const arrived = stars.filter(item => p >= item.arrive).length / stars.length
    const unfurl = easeOutExpo(ramp(p, fire, 0.78))
    const grown = lerp(NEBULA.folded, 1, unfurl)
    // 转动：星聚得越多转得越快，舒展开以后慢下来。
    const spin = 7 * Math.max(0, Math.min(p, fire) - 0.24) ** 2 + 0.8 * Math.max(0, p - fire)
    const drift = p * 5

    // 0. 留在四周的星：由少到多亮起来，缓缓漂移。
    for (const star of sky) {
      const x = (star.x + drift * (0.3 + star.size)) % W
      g.globalAlpha = smooth(ramp(p, star.born, star.born + 0.06)) * (0.55 + 0.45 * Math.sin(star.phase + p * star.speed)) * edge(x, star.y)
      ink(g, star.ink, 240)
      dot(g, x, star.y, star.size)
    }

    // 1. 星云的底光：先是一小团，舒展时铺成斜着的一片；再沿两条旋臂铺一串柔光，旋臂才看得清。
    const core = smooth(ramp(p, 0.28, 0.4))
    if (core > 0) {
      g.save()
      g.translate(NEBULA.x, NEBULA.y)
      g.rotate(NEBULA.tilt)
      g.scale(1, lerp(0.85, NEBULA.flat + 0.1, unfurl))
      g.globalAlpha = core * (0.35 + 0.5 * arrived) * (dark ? 1 : 0.8)
      glow(g, 0, lerp(8, NEBULA.radius * 0.9, unfurl), [[0, 240, 215], [0.14, 200, 120], [0.5, 132, 34], [1, 80, 0]])
      g.restore()
      if (unfurl > 0) {
        g.globalCompositeOperation = 'lighter'
        for (let arm = 0; arm < 2; arm++) {
          for (let k = 4; k < 34; k++) {
            const t = k / 34
            const [x, y] = onNebula(t * NEBULA.radius, arm * Math.PI + armAngle(t) + spin * (1.25 - t * 0.6), grown)
            g.save()
            g.translate(x, y)
            g.globalAlpha = unfurl * (0.5 - 0.3 * t) * (dark ? 1 : 0.8)
            glow(g, 0, 4.6 - 1.6 * t, [[0, 70, 54], [0.5, 54, 22], [1, 34, 0]])
            g.restore()
          }
        }
        g.globalCompositeOperation = 'source-over'
      }
      g.globalAlpha = 1
    }

    // 2. 汇聚的星：起初和别的星一样散在各处；轮到它时沿对数螺线流向中央（同向旋转，越近越快，拖一小段尾迹），
    //    到了以后先挤在中央那一团里，舒展时落到旋臂上自己的位置。
    for (const star of stars) {
      const twinkle = 0.7 + 0.3 * Math.sin(star.phase + p * 18)
      const angle = star.angle + spin * (1.25 - star.radius / NEBULA.radius * 0.6)
      const [tx, ty] = onNebula(star.radius, angle, grown)
      if (p >= star.arrive) {
        g.globalAlpha = twinkle
        ink(g, star.ink, 255)
        dot(g, tx, ty, star.size)
        continue
      }
      const u = clamp((p - star.start) / (star.arrive - star.start))
      const e = u ** 2.2
      const span = Math.log(star.fromRadius / 3)
      const at = v => {
        const f = clamp(v) ** 2.2
        const radius = star.fromRadius * (3 / Math.max(3.01, star.fromRadius)) ** f
        const a = star.fromAngle + 1.1 * f * span
        return [NEBULA.x + Math.cos(a) * radius + drift * (1 - f), NEBULA.y + Math.sin(a) * radius]
      }
      const shown = smooth(ramp(p, star.born, star.born + 0.06))
      for (let tail = u > 0 ? 3 : 0; tail >= 0; tail--) {
        const [x, y] = at(u - tail * 0.035)
        // 快到的时候向它在那一团里的位置靠过去，免得落点跳一下。
        const near = smooth(clamp((u - 0.8) / 0.2))
        const px = lerp(x, tx, near)
        const py = lerp(y, ty, near)
        g.globalAlpha = shown * [1, 0.5, 0.28, 0.12][tail] * (u > 0 ? 1 : 0.55 + 0.45 * Math.sin(star.phase + p * 12)) * edge(px, py)
        ink(g, lerp(star.ink - 30, 255, e), 240 + 15 * e)
        dot(g, px, py, (star.size + 0.2 * e) * (1 - tail * 0.18))
      }
    }
    g.globalAlpha = 1

    // 3. 星到齐的一瞬，那团光一亮：快起慢落。
    const flare = smooth(ramp(p, fire - 0.015, fire + 0.012)) * (1 - easeOut(ramp(p, fire + 0.014, fire + 0.12)))
    if (flare > 0) {
      g.save()
      g.translate(NEBULA.x, NEBULA.y)
      // 浅色外观里这一下是一团墨，收着点。
      g.globalAlpha = flare * (dark ? 0.85 : 0.58)
      g.globalCompositeOperation = 'lighter'
      glow(g, 0, 32, [[0, 255, 255], [0.3, 205, 150], [0.62, 120, 44], [1, 50, 0]])
      g.restore()
      g.globalCompositeOperation = 'source-over'
      g.globalAlpha = 1
    }
  },
}

/** 已定稿、随产品发布的场景：只有这些参与工作台的随机播放。 */
export const SCENES = [lightSource, sakura, micius, jiuzhang, hanhai]

/** 设计中的场景：只在预览页出现，定稿（配好标语）后移进 SCENES。 */
export const DRAFT_SCENES = []
