// Rendering system. One WebGL2 renderer, one HDR scene target, one black-hole layer target, a tiny bloom chain.
//   pass A  : sky cubemap + point stars + instanced bodies + grid/particles  -> rtA (colour + depth texture)
//   pass BH : screen-space quads, one Schwarzschild null-geodesic integrator per hole -> rtBH
//   bloom   : bright-pass (1/4 res) [+ separable blur]                      -> rtB1/rtB2
//   final   : tone-map + vignette + dither                                   -> canvas
import * as THREE from 'three';
import * as S from './shaders';
import type { PhysicsWorld } from './nbody';
import { G, starLuminosity } from './units';
import type { BodyMeta, PathData, QualityName, ViewMode } from './types';

export interface QualitySpec {
  scale: number;
  maxDpr: number;
  bhSteps: number;
  stepK: number;
  bhOct: number;
  bloom: 0 | 1 | 2;
  stars: number;
  dust: number;
  cube: number;
  grid: number;
  layers: number;
  sphereSeg: number;
  noiseOct: number;
  physBudget: number;
  maxSteps: number;
  bodyCap: number;
  beltScale: number;
  skyDensity: number;
}

export const QUALITY: Record<QualityName, QualitySpec> = {
  performance: { scale: 0.7, maxDpr: 1.5, bhSteps: 56, stepK: 0.24, bhOct: 2, bloom: 1, stars: 7000, dust: 700, cube: 256, grid: 96, layers: 1, sphereSeg: 20, noiseOct: 2, physBudget: 6, maxSteps: 40, bodyCap: 400, beltScale: 0.5, skyDensity: 0.8 },
  balanced: { scale: 0.88, maxDpr: 2, bhSteps: 80, stepK: 0.19, bhOct: 3, bloom: 2, stars: 15000, dust: 1500, cube: 512, grid: 128, layers: 1, sphereSeg: 28, noiseOct: 3, physBudget: 8, maxSteps: 80, bodyCap: 700, beltScale: 0.8, skyDensity: 1 },
  high: { scale: 1, maxDpr: 2, bhSteps: 110, stepK: 0.15, bhOct: 3, bloom: 2, stars: 26000, dust: 2500, cube: 512, grid: 160, layers: 3, sphereSeg: 36, noiseOct: 4, physBudget: 10, maxSteps: 150, bodyCap: 1100, beltScale: 1, skyDensity: 1 },
  ultra: { scale: 1, maxDpr: 2.5, bhSteps: 150, stepK: 0.11, bhOct: 4, bloom: 2, stars: 45000, dust: 4000, cube: 1024, grid: 224, layers: 3, sphereSeg: 48, noiseOct: 5, physBudget: 12, maxSteps: 250, bodyCap: 1600, beltScale: 1.5, skyDensity: 1.2 },
};

export function detectTier(gpu: string): QualityName {
  const ua = navigator.userAgent;
  const mobile = /Android|iPhone|iPad|Mobile/i.test(ua) || (navigator.maxTouchPoints > 1 && Math.min(screen.width, screen.height) < 900);
  const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? 4;
  const cores = navigator.hardwareConcurrency || 4;
  const g = gpu.toLowerCase();
  if (mobile) {
    if (/adreno \(?(3|4|5)\d\d|mali-(4|t|g3|g5[12])|powervr|swiftshader|llvmpipe/.test(g)) return 'performance';
    if (mem >= 6 && cores >= 8) return 'balanced';
    return 'performance';
  }
  if (/swiftshader|llvmpipe|software/.test(g)) return 'performance';
  if (/nvidia|radeon rx|geforce|rtx|apple m/.test(g)) return mem >= 8 ? 'ultra' : 'high';
  return mem >= 8 && cores >= 8 ? 'high' : 'balanced';
}

export interface RenderInput {
  world: PhysicsWorld;
  metas: Map<number, BodyMeta>;
  alpha: number;
  time: number;
  mode: ViewMode;
  showPaths: boolean;
  showInfluence: boolean;
  showVectors: boolean;
  effects: boolean;
  selectedId: number;
  gScale: number;
  extent: number;
  center: [number, number, number];
  camTarget: THREE.Vector3;
  camDist: number;
}

const ADD = { blending: THREE.AdditiveBlending, transparent: true, depthWrite: false } as const;

interface Inst {
  geo: THREE.InstancedBufferGeometry;
  arrs: Record<string, Float32Array>;
  attrs: Record<string, THREE.InstancedBufferAttribute>;
}
function makeInstanced(base: THREE.BufferGeometry, cap: number, specs: [string, number][]): Inst {
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.setAttribute('position', base.getAttribute('position'));
  const arrs: Record<string, Float32Array> = {};
  const attrs: Record<string, THREE.InstancedBufferAttribute> = {};
  for (const [n, s] of specs) {
    const a = new Float32Array(cap * s);
    const at = new THREE.InstancedBufferAttribute(a, s);
    at.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute(n, at);
    arrs[n] = a;
    attrs[n] = at;
  }
  geo.instanceCount = 0;
  return { geo, arrs, attrs };
}
function commit(inst: Inst, count: number) {
  inst.geo.instanceCount = count;
  for (const n in inst.attrs) {
    const at = inst.attrs[n];
    at.clearUpdateRanges();
    if (count > 0) at.addUpdateRange(0, count * at.itemSize);
    at.needsUpdate = count > 0;
  }
}

function fsTriangle() {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  return g;
}
function quad() {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MAX_BH = 6;
const MAX_COMETS = 16;
const TAIL_K = 140;
const MAX_SHELLS = 64;
const MAX_VEC = 160;
const MAX_FLASH = 12;
const PATH_BODIES = 48;
const PATH_PTS = 200;

const PLANET_COL: [number, number, number][] = [
  [0.7, 0.55, 0.4],
  [0.95, 0.75, 0.5],
  [0.55, 0.8, 1],
  [0.25, 0.55, 1],
];

export class Engine {
  canvas: HTMLCanvasElement;
  renderer: THREE.WebGLRenderer;
  camera = new THREE.PerspectiveCamera(50, 1, 0.01, 1e5);
  q: QualitySpec = QUALITY.balanced;
  qName: QualityName = 'balanced';
  scale = 1;
  pr = 1;
  cssW = 1;
  cssH = 1;
  w = 2;
  h = 2;
  hdr = true;
  gpu = 'unknown';
  time = 0;
  contextLost = false;

  rtA!: THREE.WebGLRenderTarget;
  rtBH!: THREE.WebGLRenderTarget;
  rtB1!: THREE.WebGLRenderTarget;
  rtB2!: THREE.WebGLRenderTarget;
  private sceneMain = new THREE.Scene();
  private sceneBH = new THREE.Scene();
  private sceneFS = new THREE.Scene();
  private fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private fsMesh: THREE.Mesh;
  private matBright: THREE.ShaderMaterial;
  private matBlur: THREE.ShaderMaterial;
  private matComp: THREE.ShaderMaterial;
  private bhDrawn = false;

  // sky
  private cubeRT: THREE.WebGLCubeRenderTarget | null = null;
  private bake: { rt: THREE.WebGLCubeRenderTarget; face: number; size: number } | null = null;
  private bakeScene = new THREE.Scene();
  private bakeMat: THREE.ShaderMaterial;
  private skyMat: THREE.ShaderMaterial;
  private starPoints!: THREE.Points;
  private starMat: THREE.ShaderMaterial;
  private dustPoints!: THREE.Points;
  private dustMat: THREE.ShaderMaterial;

  // shared uniform wrappers
  private common = {
    tScene: { value: null as THREE.Texture | null },
    tDepth: { value: null as THREE.Texture | null },
    tSky: { value: null as THREE.Texture | null },
    uRes: { value: new THREE.Vector2(2, 2) },
    uP00: { value: 1 },
    uP11: { value: 1 },
    uCamRot: { value: new THREE.Matrix3() },
    uNear: { value: 0.01 },
    uFar: { value: 1e5 },
    uTime: { value: 0 },
    uSteps: { value: 80 },
    uStepK: { value: 0.19 },
    uOct: { value: 3 },
    uHaze: { value: 1 },
  };
  private lightU = {
    uLightPos: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] },
    uLightCol: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] },
    uNL: { value: 0 },
  };
  private sphereU: Record<string, THREE.IUniform>;
  private rockU: Record<string, THREE.IUniform>;
  private glowU = { uGlowAng: { value: 0.02 } };
  private fabricU = {
    uN: { value: 0 },
    uBody: { value: Array.from({ length: 32 }, () => new THREE.Vector4()) },
    uEps: { value: new Array<number>(32).fill(1) },
    uDepth: { value: 1 },
    uPhi0: { value: 1 },
  };

  // geometry holders
  private sphere!: Inst;
  private sphereMesh!: THREE.Mesh;
  private rock!: Inst;
  private rockMesh!: THREE.Mesh;
  private glow!: Inst;
  private glowMesh!: THREE.Mesh;
  private flash!: Inst;
  private flashMesh!: THREE.Mesh;
  private shell!: Inst;
  private shellMesh!: THREE.Mesh;
  private tailPoints!: THREE.Points;
  private tailU = {
    uC0: { value: Array.from({ length: MAX_COMETS }, () => new THREE.Vector4()) },
    uC1: { value: Array.from({ length: MAX_COMETS }, () => new THREE.Vector4()) },
    uC2: { value: Array.from({ length: MAX_COMETS }, () => new THREE.Vector4()) },
    uTime: this.common.uTime,
    uPx: { value: 1000 },
  };
  private gridMesh!: THREE.Mesh;
  private gridMat: THREE.ShaderMaterial;
  private markPoints!: THREE.Points;
  private markPos = new Float32Array(128 * 3);
  private markCol = new Float32Array(128 * 4);
  private markKind = new Float32Array(128);
  private vecLines!: THREE.LineSegments;
  private vecPos = new Float32Array(MAX_VEC * 6);
  private vecCol = new Float32Array(MAX_VEC * 8);
  private pathLines!: THREE.LineSegments;
  private pathPos = new Float32Array(PATH_BODIES * PATH_PTS * 3);
  private pathCol = new Float32Array(PATH_BODIES * PATH_PTS * 4);
  private pathBodies = 0;
  private lastPaths: { data: PathData; colorOf: (id: number) => [number, number, number] } | null = null;
  private bhMeshes: THREE.Mesh[] = [];
  private bhMats: THREE.ShaderMaterial[] = [];
  private gridHalf = 10;
  private flashes: { x: number; y: number; z: number; size: number; t0: number; c: [number, number, number] }[] = [];

  // public per-frame outputs
  ipos = new Float32Array(3 * 2048);
  stats = { rendered: 0, particles: 0, bh: 0 };
  bhInfo: { x: number; y: number; z: number; r: number; id: number }[] = [];

  private _v = new THREE.Vector3();
  private lights: { x: number; y: number; z: number; lum: number; r: number; g: number; b: number; bh: boolean }[] = [];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
    const gl = this.renderer.getContext();
    if (!(typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext)) {
      throw new Error('WebGL2 is required');
    }
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) this.gpu = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL));
    this.hdr = this.renderer.extensions.has('EXT_color_buffer_float') || this.renderer.extensions.has('EXT_color_buffer_half_float');
    this.renderer.autoClear = false;
    this.renderer.info.autoReset = false;
    this.renderer.setClearColor(0x000000, 0);

    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.contextLost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.contextLost = false;
      this.rebuildTargets();
      this.queueBake(this.q.cube, true);
    });

    // ---- fullscreen / post
    const fsGeo = fsTriangle();
    const fsU = (extra: Record<string, THREE.IUniform>) => extra;
    this.matBright = new THREE.ShaderMaterial({ vertexShader: S.FS_VERT, fragmentShader: S.BRIGHT_FRAG, depthTest: false, depthWrite: false, uniforms: fsU({ tA: { value: null }, tBH: { value: null }, uTexel: { value: new THREE.Vector2() }, uThr: { value: 1 } }) });
    this.matBlur = new THREE.ShaderMaterial({ vertexShader: S.FS_VERT, fragmentShader: S.BLUR_FRAG, depthTest: false, depthWrite: false, uniforms: fsU({ tIn: { value: null }, uDir: { value: new THREE.Vector2() } }) });
    this.matComp = new THREE.ShaderMaterial({ vertexShader: S.FS_VERT, fragmentShader: S.COMPOSITE_FRAG, depthTest: false, depthWrite: false, uniforms: fsU({ tA: { value: null }, tBH: { value: null }, tBloom: { value: null }, uBloom: { value: 0.8 }, uExposure: { value: 1.0 }, uVig: { value: 0.4 } }) });
    this.fsMesh = new THREE.Mesh(fsGeo, this.matComp);
    this.fsMesh.frustumCulled = false;
    this.sceneFS.add(this.fsMesh);

    // ---- sky
    this.bakeMat = new THREE.ShaderMaterial({ vertexShader: S.FS_VERT, fragmentShader: S.SKY_BAKE_FRAG, depthTest: false, depthWrite: false, uniforms: { uFace: { value: 0 }, uSize: { value: 512 }, uDensity: { value: 1 } } });
    const bm = new THREE.Mesh(fsGeo, this.bakeMat);
    bm.frustumCulled = false;
    this.bakeScene.add(bm);
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: S.FS_VERT,
      fragmentShader: S.SKY_DISPLAY_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: { tSky: this.common.tSky, uCamRot: this.common.uCamRot, uP00: this.common.uP00 as THREE.IUniform, uP11: this.common.uP11 as THREE.IUniform, uBright: { value: 1 } },
    });
    const sky = new THREE.Mesh(fsGeo, this.skyMat);
    sky.frustumCulled = false;
    sky.renderOrder = -10;
    this.sceneMain.add(sky);

    this.starMat = new THREE.ShaderMaterial({ vertexShader: S.STARS_VERT, fragmentShader: S.STARS_FRAG, ...ADD, uniforms: { uPx: { value: 1 }, uBright: { value: 1 }, uTime: this.common.uTime } });
    this.dustMat = new THREE.ShaderMaterial({ vertexShader: S.DUST_VERT, fragmentShader: S.DUST_FRAG, ...ADD, uniforms: { uCenter: { value: new THREE.Vector3() }, uSize: { value: 10 }, uPx: { value: 1000 }, uAlpha: { value: 0.5 } } });

    // ---- bodies
    this.sphereU = { ...this.lightU, uMinAng: { value: 0.002 }, uTime: this.common.uTime, uOct: { value: 3 } };
    this.rockU = { ...this.lightU, uMinAng: this.sphereU.uMinAng };

    const q4 = quad();
    this.glow = makeInstanced(q4, 2048, [['gPos', 4], ['gCol', 4], ['gMisc', 2]]);
    this.glowMesh = new THREE.Mesh(this.glow.geo, new THREE.ShaderMaterial({ vertexShader: S.GLOW_VERT, fragmentShader: S.GLOW_FRAG, ...ADD, uniforms: this.glowU }));
    this.glowMesh.renderOrder = 3;
    this.flash = makeInstanced(q4, MAX_FLASH, [['gPos', 4], ['gCol', 4], ['gMisc', 2]]);
    this.flashMesh = new THREE.Mesh(this.flash.geo, new THREE.ShaderMaterial({ vertexShader: S.GLOW_VERT, fragmentShader: S.FLASH_FRAG, ...ADD, uniforms: this.glowU }));
    this.flashMesh.renderOrder = 6;

    this.rock = makeInstanced(this.makeRockGeo(), 2048, [['iPos', 4], ['iCol', 4], ['iMisc', 4]]);
    this.rockMesh = new THREE.Mesh(this.rock.geo, new THREE.ShaderMaterial({ vertexShader: S.ROCK_VERT, fragmentShader: S.ROCK_FRAG, uniforms: this.rockU }));
    this.shell = makeInstanced(new THREE.SphereGeometry(1, 28, 18), MAX_SHELLS, [['iPos', 4], ['iCol', 4]]);
    this.shellMesh = new THREE.Mesh(this.shell.geo, new THREE.ShaderMaterial({ vertexShader: S.SHELL_VERT, fragmentShader: S.SHELL_FRAG, ...ADD, side: THREE.DoubleSide, uniforms: {} }));
    this.shellMesh.renderOrder = 2;

    // comet tails
    const tg = new THREE.BufferGeometry();
    const info = new Float32Array(MAX_COMETS * TAIL_K * 4);
    const rnd4 = new Float32Array(MAX_COMETS * TAIL_K * 3);
    const r = rng(42);
    for (let c = 0; c < MAX_COMETS; c++)
      for (let k = 0; k < TAIL_K; k++) {
        const i = c * TAIL_K + k;
        info.set([c, r(), r(), r()], i * 4);
        const a = [r() * 2 - 1, r() * 2 - 1, r() * 2 - 1];
        rnd4.set(a, i * 3);
      }
    tg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_COMETS * TAIL_K * 3), 3));
    tg.setAttribute('aInfo', new THREE.BufferAttribute(info, 4));
    tg.setAttribute('aRnd', new THREE.BufferAttribute(rnd4, 3));
    tg.setDrawRange(0, 0);
    this.tailPoints = new THREE.Points(tg, new THREE.ShaderMaterial({ vertexShader: S.TAIL_VERT, fragmentShader: S.TAIL_FRAG, ...ADD, uniforms: this.tailU }));
    this.tailPoints.renderOrder = 4;

    // grid + markers
    this.gridMat = new THREE.ShaderMaterial({
      vertexShader: S.GRID_VERT,
      fragmentShader: S.GRID_FRAG,
      ...ADD,
      side: THREE.DoubleSide,
      uniforms: { ...this.fabricU, uHalf: { value: 10 }, uCenter: { value: new THREE.Vector3() }, uGap: { value: 1 }, uSpacing: { value: 1 }, uAlpha: { value: 1 } },
    });
    const mg = new THREE.BufferGeometry();
    mg.setAttribute('position', new THREE.BufferAttribute(this.markPos, 3).setUsage(THREE.DynamicDrawUsage));
    mg.setAttribute('aCol', new THREE.BufferAttribute(this.markCol, 4).setUsage(THREE.DynamicDrawUsage));
    mg.setAttribute('aKind', new THREE.BufferAttribute(this.markKind, 1).setUsage(THREE.DynamicDrawUsage));
    mg.setDrawRange(0, 0);
    this.markPoints = new THREE.Points(mg, new THREE.ShaderMaterial({ vertexShader: S.MARK_VERT, fragmentShader: S.MARK_FRAG, transparent: true, depthWrite: false, uniforms: { ...this.fabricU, uPx: this.tailU.uPx } }));
    this.markPoints.renderOrder = 7;

    // lines
    const lineMat = new THREE.ShaderMaterial({ vertexShader: S.LINE_VERT, fragmentShader: S.LINE_FRAG, ...ADD, uniforms: {} });
    const vg = new THREE.BufferGeometry();
    vg.setAttribute('position', new THREE.BufferAttribute(this.vecPos, 3).setUsage(THREE.DynamicDrawUsage));
    vg.setAttribute('aCol', new THREE.BufferAttribute(this.vecCol, 4).setUsage(THREE.DynamicDrawUsage));
    vg.setDrawRange(0, 0);
    this.vecLines = new THREE.LineSegments(vg, lineMat);
    this.vecLines.renderOrder = 5;
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(this.pathPos, 3).setUsage(THREE.DynamicDrawUsage));
    pg.setAttribute('aCol', new THREE.BufferAttribute(this.pathCol, 4).setUsage(THREE.DynamicDrawUsage));
    const idx = new Uint32Array(PATH_BODIES * (PATH_PTS - 1) * 2);
    let o = 0;
    for (let b = 0; b < PATH_BODIES; b++) for (let j = 0; j < PATH_PTS - 1; j++) idx[o++] = b * PATH_PTS + j, (idx[o++] = b * PATH_PTS + j + 1);
    pg.setIndex(new THREE.BufferAttribute(idx, 1));
    pg.setDrawRange(0, 0);
    this.pathLines = new THREE.LineSegments(pg, lineMat);
    this.pathLines.renderOrder = 5;

    // BH pool
    for (let i = 0; i < MAX_BH; i++) {
      const m = new THREE.ShaderMaterial({
        vertexShader: S.BH_VERT,
        fragmentShader: S.BH_FRAG,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        blending: THREE.CustomBlending,
        blendEquation: THREE.AddEquation,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.OneFactor,
        blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
        uniforms: {
          ...this.common,
          uBhPos: { value: new THREE.Vector3() },
          uRs: { value: 1 },
          uHalf: { value: 1 },
          uFull: { value: 0 },
          uAxis: { value: new THREE.Vector3(0, 1, 0) },
          uEx: { value: new THREE.Vector3(1, 0, 0) },
          uEy: { value: new THREE.Vector3(0, 0, 1) },
          uDiskOut: { value: 14 },
          uTemp: { value: 1 },
          uBoost: { value: 1 },
          uBcut: { value: 21 },
          uEdgeB: { value: 70 },
        },
      });
      const mesh = new THREE.Mesh(q4, m);
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.bhMeshes.push(mesh);
      this.bhMats.push(m);
      this.sceneBH.add(mesh);
    }

    this.sceneMain.add(this.dustPoints = new THREE.Points(new THREE.BufferGeometry(), this.dustMat));
    this.dustPoints.frustumCulled = false;
    this.sceneMain.add((this.starPoints = new THREE.Points(new THREE.BufferGeometry(), this.starMat)));
    this.starPoints.frustumCulled = false;
    this.starPoints.renderOrder = -9;
    this.dustPoints.renderOrder = 0.5;
    this.buildBodyMeshes();
    this.gridMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.gridMat);
    this.gridMesh.frustumCulled = false;
    this.gridMesh.renderOrder = 1;
    for (const o of [this.glowMesh, this.flashMesh, this.rockMesh, this.shellMesh, this.tailPoints, this.markPoints, this.vecLines, this.pathLines, this.gridMesh]) {
      o.frustumCulled = false;
      this.sceneMain.add(o);
    }
    this.camera.position.set(0, 2, 6);
    this.setQuality('balanced', true);
  }

  // ---------------------------------------------------------------- builders
  private makeRockGeo() {
    const g = new THREE.IcosahedronGeometry(1, 2);
    const p = g.getAttribute('position');
    const v = new THREE.Vector3();
    const rr = rng(7);
    const cache = new Map<string, number>();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      const key = `${v.x.toFixed(3)},${v.y.toFixed(3)},${v.z.toFixed(3)}`;
      let k = cache.get(key);
      if (k === undefined) {
        k = 0.72 + rr() * 0.4;
        cache.set(key, k);
      }
      v.normalize().multiplyScalar(k);
      p.setXYZ(i, v.x, v.y, v.z);
    }
    return g;
  }

  private buildBodyMeshes() {
    if (this.sphereMesh) {
      this.sceneMain.remove(this.sphereMesh);
      this.sphere.geo.dispose();
      (this.sphereMesh.material as THREE.Material).dispose();
    }
    const seg = this.q.sphereSeg;
    this.sphere = makeInstanced(new THREE.SphereGeometry(1, seg, Math.round(seg * 0.65)), 2048, [['iPos', 4], ['iCol', 4], ['iMisc', 4]]);
    this.sphereMesh = new THREE.Mesh(this.sphere.geo, new THREE.ShaderMaterial({ vertexShader: S.SPHERE_VERT, fragmentShader: S.SPHERE_FRAG, uniforms: this.sphereU }));
    this.sphereMesh.frustumCulled = false;
    this.sceneMain.add(this.sphereMesh);
  }

  private buildStars() {
    const n = this.q.stars;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const size = new Float32Array(n);
    const r = rng(2024);
    const G0 = new THREE.Vector3(0.35, 0.92, 0.18).normalize();
    const clusters: THREE.Vector3[] = [];
    for (let i = 0; i < 14; i++) clusters.push(new THREE.Vector3(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1).normalize());
    const v = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      const u = r();
      if (u < 0.12) {
        const c = clusters[Math.floor(r() * clusters.length)];
        v.set(r() - 0.5, r() - 0.5, r() - 0.5).multiplyScalar(0.12 + 0.1 * r()).add(c).normalize();
      } else if (u < 0.5) {
        v.set(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1).normalize();
        v.addScaledVector(G0, -v.dot(G0) * (0.55 + 0.4 * r())).normalize();
      } else v.set(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1).normalize();
      pos.set([v.x, v.y, v.z], i * 3);
      const m = Math.pow(r(), 7);
      size[i] = 1.0 + m * 2.6;
      const k = 0.25 + Math.pow(r(), 4) * 1.1 + m * 0.8;
      const t = r();
      const tint = [1 - 0.38 * t, 0.62 + 0.14 * t + 0.1 * (1 - t), 0.36 + 0.64 * t];
      col.set([tint[0] * k, tint[1] * k, tint[2] * k], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aCol', new THREE.BufferAttribute(col, 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    this.starPoints.geometry.dispose();
    this.starPoints.geometry = g;
  }

  private buildDust() {
    const n = this.q.dust;
    const pos = new Float32Array(n * 3);
    const r = rng(77);
    for (let i = 0; i < pos.length; i++) pos[i] = r();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.dustPoints.geometry.dispose();
    this.dustPoints.geometry = g;
  }

  private buildGrid() {
    const N = this.q.grid;
    const pos = new Float32Array((N + 1) * (N + 1) * 3);
    let k = 0;
    for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) pos.set([(i / N) * 2 - 1, 0, (j / N) * 2 - 1], k), (k += 3);
    const idx: number[] = [];
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        const a = j * (N + 1) + i;
        idx.push(a, a + 1, a + N + 1, a + 1, a + N + 2, a + N + 1);
      }
    const base = new THREE.BufferGeometry();
    base.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    base.setIndex(idx);
    const layers = this.q.layers === 3 ? [-1, 0, 1] : [0];
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = base.index;
    geo.setAttribute('position', base.getAttribute('position'));
    geo.setAttribute('iLayer', new THREE.InstancedBufferAttribute(new Float32Array(layers), 1));
    geo.instanceCount = layers.length;
    this.gridMesh.geometry.dispose();
    this.gridMesh.geometry = geo;
  }

  // ------------------------------------------------------------------ quality / size
  setQuality(name: QualityName, force = false) {
    if (!force && name === this.qName) return;
    this.qName = name;
    this.q = QUALITY[name];
    this.scale = this.q.scale;
    this.common.uSteps.value = this.q.bhSteps;
    this.common.uStepK.value = this.q.stepK;
    this.common.uOct.value = this.q.bhOct;
    this.sphereU.uOct.value = this.q.noiseOct;
    this.buildBodyMeshes();
    this.buildStars();
    this.buildDust();
    this.buildGrid();
    this.queueBake(this.q.cube, false);
    this.resize(this.cssW, this.cssH);
  }

  setScale(s: number) {
    const ns = Math.min(this.q.scale, Math.max(0.4, s));
    if (Math.abs(ns - this.scale) < 0.01) return;
    this.scale = ns;
    this.resize(this.cssW, this.cssH);
  }

  /** Secondary-workload throttle used by the adaptive governor (0 = full quality). */
  setAdaptLevel(level: number) {
    const f = [1, 0.6, 0.35, 0.2][Math.min(3, level)];
    this.starPoints.geometry.setDrawRange(0, Math.floor(this.q.stars * f));
    this.dustPoints.geometry.setDrawRange(0, Math.floor(this.q.dust * f));
    this.adaptBloom = level >= 2 ? 1 : this.q.bloom;
  }
  private adaptBloom: number = 2;

  resize(cssW: number, cssH: number) {
    this.cssW = Math.max(2, cssW);
    this.cssH = Math.max(2, cssH);
    this.pr = Math.min(window.devicePixelRatio || 1, this.q.maxDpr) * this.scale;
    this.renderer.setPixelRatio(this.pr);
    this.renderer.setSize(this.cssW, this.cssH, false);
    const v = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    if (v.x !== this.w || v.y !== this.h || !this.rtA) {
      this.w = v.x;
      this.h = v.y;
      this.rebuildTargets();
    }
    this.camera.aspect = this.cssW / this.cssH;
    this.camera.updateProjectionMatrix();
  }

  private rebuildTargets() {
    for (const t of [this.rtA, this.rtBH, this.rtB1, this.rtB2]) t?.dispose();
    const type = this.hdr ? THREE.HalfFloatType : THREE.UnsignedByteType;
    const depth = new THREE.DepthTexture(this.w, this.h);
    depth.format = THREE.DepthFormat;
    depth.type = THREE.UnsignedIntType;
    depth.minFilter = depth.magFilter = THREE.NearestFilter;
    this.rtA = new THREE.WebGLRenderTarget(this.w, this.h, { type, depthBuffer: true, depthTexture: depth, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
    this.rtBH = new THREE.WebGLRenderTarget(this.w, this.h, { type, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
    const div = this.q.bloom === 1 ? 6 : 4;
    const bw = Math.max(16, Math.floor(this.w / div));
    const bh = Math.max(16, Math.floor(this.h / div));
    this.rtB1 = new THREE.WebGLRenderTarget(bw, bh, { type, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
    this.rtB2 = new THREE.WebGLRenderTarget(bw, bh, { type, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
    this.common.tScene.value = this.rtA.texture;
    this.common.tDepth.value = this.rtA.depthTexture;
    this.common.uRes.value.set(this.w, this.h);
    this.bhDrawn = true; // force one clear of the BH layer
  }

  // ------------------------------------------------------------------ sky baking
  private queueBake(size: number, force: boolean) {
    if (!force && this.cubeRT && this.cubeRT.width === size && !this.bake) return;
    if (this.bake) {
      this.bake.rt.dispose();
      this.bake = null;
    }
    const rt = new THREE.WebGLCubeRenderTarget(size, { type: THREE.UnsignedByteType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
    this.bake = { rt, face: 0, size };
    if (!this.cubeRT || force) {
      this.cubeRT?.dispose();
      this.cubeRT = rt;
      this.common.tSky.value = rt.texture;
    }
  }

  private stepBake() {
    const b = this.bake;
    if (!b) return;
    this.bakeMat.uniforms.uFace.value = b.face;
    this.bakeMat.uniforms.uSize.value = b.size;
    this.bakeMat.uniforms.uDensity.value = this.q.skyDensity;
    this.renderer.setRenderTarget(b.rt, b.face);
    this.renderer.render(this.bakeScene, this.fsCam);
    b.face++;
    if (b.face >= 6) {
      if (this.cubeRT !== b.rt) {
        const old = this.cubeRT;
        this.cubeRT = b.rt;
        this.common.tSky.value = b.rt.texture;
        old?.dispose();
      }
      this.bake = null;
    }
  }
  get skyReady() {
    return !this.bake;
  }
  get bakeProgress() {
    return this.bake ? this.bake.face / 6 : 1;
  }

  // ------------------------------------------------------------------ events & paths
  addFlash(x: number, y: number, z: number, size: number, c: [number, number, number]) {
    if (this.flashes.length >= MAX_FLASH) this.flashes.shift();
    this.flashes.push({ x, y, z, size, t0: this.time, c });
  }

  setPaths(data: PathData | null, colorOf: (id: number) => [number, number, number], selectedId = -1) {
    if (!data) {
      this.pathLines.geometry.setDrawRange(0, 0);
      this.lastPaths = null;
      return;
    }
    this.lastPaths = { data, colorOf };
    const nb = Math.min(PATH_BODIES, data.ids.length);
    const P = data.pts;
    let drawn = 0;
    for (let bi = 0; bi < nb; bi++) {
      // skip bodies that essentially do not move (e.g. the dominant mass) – their "path" is just a lensed speck
      let ext = 0;
      for (let j = 1; j < data.counts[bi]; j += 8) {
        const o0 = bi * P * 3,
          o1 = (bi * P + j) * 3;
        ext = Math.max(ext, Math.hypot(data.data[o1] - data.data[o0], data.data[o1 + 1] - data.data[o0 + 1], data.data[o1 + 2] - data.data[o0 + 2]));
      }
      if (data.counts[bi] < 2 || ext < this.gridHalf * 0.02) continue;
      const b = drawn++;
      const cnt = Math.max(1, data.counts[bi]);
      const c = colorOf(data.ids[bi]);
      const sel = data.ids[bi] === selectedId;
      for (let j = 0; j < PATH_PTS; j++) {
        const src = Math.min(j, cnt - 1);
        const o = (b * PATH_PTS + j) * 3;
        const s = (bi * P + src) * 3;
        this.pathPos[o] = data.data[s];
        this.pathPos[o + 1] = data.data[s + 1];
        this.pathPos[o + 2] = data.data[s + 2];
        const f = j < cnt ? Math.pow(1 - j / cnt, 1.3) : 0;
        const co = (b * PATH_PTS + j) * 4;
        this.pathCol[co] = c[0];
        this.pathCol[co + 1] = c[1];
        this.pathCol[co + 2] = c[2];
        this.pathCol[co + 3] = f * (sel ? 1.1 : 0.55);
      }
    }
    this.pathBodies = drawn;
    const g = this.pathLines.geometry;
    g.setDrawRange(0, drawn * (PATH_PTS - 1) * 2);
    (g.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (g.getAttribute('aCol') as THREE.BufferAttribute).needsUpdate = true;
  }
  recolorPaths(selectedId: number) {
    if (this.lastPaths) this.setPaths(this.lastPaths.data, this.lastPaths.colorOf, selectedId);
  }
  static get pathPoints() {
    return PATH_PTS;
  }

  // ------------------------------------------------------------------ per-frame body sync
  private considerLight(x: number, y: number, z: number, lum: number, r: number, g: number, b: number, bh = false) {
    const L = this.lights;
    if (L.length < 4) {
      L.push({ x, y, z, lum, r, g, b, bh });
      return;
    }
    let mi = 0;
    for (let i = 1; i < 4; i++) if (L[i].lum < L[mi].lum) mi = i;
    if (lum > L[mi].lum) L[mi] = { x, y, z, lum, r, g, b, bh };
  }

  private sync(inp: RenderInput) {
    const w = inp.world;
    const n = w.n;
    const alpha = inp.alpha;
    const fab = inp.mode === 'fabric';
    const showBodies = !fab;
    const ip = this.ipos;
    const sp = this.sphere.arrs,
      rk = this.rock.arrs,
      gl = this.glow.arrs,
      sh = this.shell.arrs;
    let ns = 0,
      nr = 0,
      ng = 0,
      nsh = 0,
      nv = 0,
      nm = 0,
      nbh = 0,
      ncm = 0;
    this.lights.length = 0;
    this.bhInfo.length = 0;
    const camDist = inp.camDist;
    let vmax = 1e-12;
    for (let i = 0; i < n && nv < MAX_VEC; i++) {
      if (w.type[i] === 2) continue;
      const v = Math.hypot(w.vx[i], w.vy[i], w.vz[i]);
      if (v > vmax) vmax = v;
    }
    const vecScale = (0.18 * camDist) / vmax;
    const aThr = 0.395;
    const comets: number[] = [];
    const ec = this.fabricCandidates;
    ec.length = 0;

    for (let i = 0; i < n; i++) {
      const meta = inp.metas.get(w.id[i]);
      const x = w.px[i] + (w.x[i] - w.px[i]) * alpha;
      const y = w.py[i] + (w.y[i] - w.py[i]) * alpha;
      const z = w.pz[i] + (w.z[i] - w.pz[i]) * alpha;
      ip[3 * i] = x;
      ip[3 * i + 1] = y;
      ip[3 * i + 2] = z;
      if (!meta) continue;
      const rad = w.rad[i];
      const t = w.type[i];
      const col = meta.color;
      const sel = meta.id === inp.selectedId;
      if (t === 0) {
        const L = starLuminosity(w.m[i]);
        const ll = Math.log10(1 + L);
        this.considerLight(x, y, z, L, col[0], col[1], col[2]);
        if (showBodies) {
          let o = ns * 4;
          sp.iPos[o] = x; sp.iPos[o + 1] = y; sp.iPos[o + 2] = z; sp.iPos[o + 3] = rad;
          sp.iCol[o] = col[0]; sp.iCol[o + 1] = col[1]; sp.iCol[o + 2] = col[2]; sp.iCol[o + 3] = 0;
          sp.iMisc[o] = meta.seed; sp.iMisc[o + 1] = meta.rotAngle; sp.iMisc[o + 2] = 0; sp.iMisc[o + 3] = Math.min(4.5, 1.7 + 0.45 * ll);
          ns++;
          o = ng * 4;
          gl.gPos[o] = x; gl.gPos[o + 1] = y; gl.gPos[o + 2] = z; gl.gPos[o + 3] = rad * (5 + 1.2 * ll);
          gl.gCol[o] = col[0]; gl.gCol[o + 1] = col[1]; gl.gCol[o + 2] = col[2]; gl.gCol[o + 3] = 0.55 + 0.12 * ll;
          gl.gMisc[ng * 2] = 1; gl.gMisc[ng * 2 + 1] = 1;
          ng++;
        }
      } else if (t === 1) {
        if (showBodies) {
          const o = ns * 4;
          sp.iPos[o] = x; sp.iPos[o + 1] = y; sp.iPos[o + 2] = z; sp.iPos[o + 3] = rad;
          sp.iCol[o] = col[0]; sp.iCol[o + 1] = col[1]; sp.iCol[o + 2] = col[2]; sp.iCol[o + 3] = 1;
          sp.iMisc[o] = meta.seed; sp.iMisc[o + 1] = meta.rotAngle; sp.iMisc[o + 2] = meta.subtype; sp.iMisc[o + 3] = 1;
          ns++;
        }
      } else if (t === 2 || t === 3) {
        if (showBodies && nr < 2048) {
          const o = nr * 4;
          rk.iPos[o] = x; rk.iPos[o + 1] = y; rk.iPos[o + 2] = z; rk.iPos[o + 3] = rad;
          const c = t === 3 ? [0.55, 0.62, 0.7] : col;
          rk.iCol[o] = c[0]; rk.iCol[o + 1] = c[1]; rk.iCol[o + 2] = c[2]; rk.iCol[o + 3] = 0;
          rk.iMisc[o] = meta.seed; rk.iMisc[o + 1] = meta.rotAngle; rk.iMisc[o + 2] = 0; rk.iMisc[o + 3] = 0;
          nr++;
        }
        if (t === 3 && ncm < MAX_COMETS) comets.push(i);
      } else if (t === 4) {
        this.considerLight(x, y, z, 40, 1, 0.72, 0.42, true);
        if (nbh < MAX_BH) this.bhInfo.push({ x, y, z, r: rad, id: meta.id });
        nbh++;
      }
      // markers for the fabric view
      if ((fab || sel) && t !== 2 && nm < 128 && inp.mode !== 'normal') {
        const pc = t === 0 ? col : t === 1 ? PLANET_COL[meta.subtype] ?? PLANET_COL[0] : t === 3 ? [0.7, 0.95, 1] : [0, 0, 0];
        this.markPos[nm * 3] = x; this.markPos[nm * 3 + 1] = y; this.markPos[nm * 3 + 2] = z;
        const o = nm * 4;
        this.markCol[o] = pc[0]; this.markCol[o + 1] = pc[1]; this.markCol[o + 2] = pc[2]; this.markCol[o + 3] = Math.max(rad, 1e-9);
        this.markKind[nm] = t;
        nm++;
      }
      if (inp.mode !== 'normal' && w.m[i] >= w.tracerMass) ec.push(i);
      // influence shells
      if (inp.showInfluence && t !== 2 && nsh < MAX_SHELLS) {
        const rin = Math.sqrt((G * inp.gScale * w.m[i]) / aThr);
        if (rin > rad * 1.2) {
          const o = nsh * 4;
          sh.iPos[o] = x; sh.iPos[o + 1] = y; sh.iPos[o + 2] = z; sh.iPos[o + 3] = rin;
          const c = t === 4 ? [1, 0.55, 0.25] : t === 0 ? [1, 0.85, 0.4] : [0.4, 0.7, 1];
          sh.iCol[o] = c[0]; sh.iCol[o + 1] = c[1]; sh.iCol[o + 2] = c[2]; sh.iCol[o + 3] = sel ? 1.6 : 0.7;
          nsh++;
        }
      }
      // velocity vectors
      if (inp.showVectors && nv < MAX_VEC && (t !== 2 || sel)) {
        const vx = w.vx[i] * vecScale, vy = w.vy[i] * vecScale, vz = w.vz[i] * vecScale;
        const len = Math.hypot(vx, vy, vz);
        const cap = len > 0.4 * camDist ? (0.4 * camDist) / len : 1;
        const o = nv * 6;
        this.vecPos[o] = x; this.vecPos[o + 1] = y; this.vecPos[o + 2] = z;
        this.vecPos[o + 3] = x + vx * cap; this.vecPos[o + 4] = y + vy * cap; this.vecPos[o + 5] = z + vz * cap;
        const c = o / 6 * 8;
        for (let k = 0; k < 2; k++) {
          this.vecCol[c + k * 4] = 0.3; this.vecCol[c + k * 4 + 1] = 0.9; this.vecCol[c + k * 4 + 2] = 1; this.vecCol[c + k * 4 + 3] = k === 0 ? 0.35 : 1.1;
        }
        nv++;
      }
    }
    this.stats.bh = nbh;

    // ---- comets: coma + tail uniforms (tail points away from the dominant light)
    for (let c = 0; c < comets.length; c++) {
      const i = comets[c];
      const x = ip[3 * i], y = ip[3 * i + 1], z = ip[3 * i + 2];
      let best = -1,
        bf = 0,
        bdx = 0,
        bdy = 0,
        bdz = 1;
      for (let k = 0; k < this.lights.length; k++) {
        const L = this.lights[k];
        if (L.bh) continue; // black hole disk is not a cometary heat source
        const dx = x - L.x, dy = y - L.y, dz = z - L.z;
        const d2 = dx * dx + dy * dy + dz * dz + 1e-12;
        const f = L.lum / d2;
        if (f > bf) { bf = f; best = k; const d = Math.sqrt(d2); bdx = dx / d; bdy = dy / d; bdz = dz / d; }
      }
      const act = best < 0 ? 0 : Math.min(1, Math.pow(bf, 0.5) * 0.7);
      const tl = 0.3 + 1.1 * act;
      const vm = Math.hypot(w.vx[i], w.vy[i], w.vz[i]) + 1e-12;
      this.tailU.uC0.value[c].set(x, y, z, tl);
      this.tailU.uC1.value[c].set(bdx, bdy, bdz, inp.effects ? act : 0);
      this.tailU.uC2.value[c].set(w.vx[i] / vm, w.vy[i] / vm, w.vz[i] / vm, 0.0075);
      const o = ng * 4;
      gl.gPos[o] = x; gl.gPos[o + 1] = y; gl.gPos[o + 2] = z; gl.gPos[o + 3] = 0.012 + 0.05 * act;
      gl.gCol[o] = 0.6; gl.gCol[o + 1] = 0.85; gl.gCol[o + 2] = 1; gl.gCol[o + 3] = 0.25 + 0.7 * act;
      gl.gMisc[ng * 2] = 0.12; gl.gMisc[ng * 2 + 1] = 0;
      if (showBodies) ng++;
    }
    this.tailPoints.geometry.setDrawRange(0, showBodies ? comets.length * TAIL_K : 0);

    commit(this.sphere, ns);
    commit(this.rock, nr);
    commit(this.glow, ng);
    commit(this.shell, nsh);
    this.sphereMesh.visible = ns > 0;
    this.rockMesh.visible = nr > 0;
    this.glowMesh.visible = ng > 0;
    this.shellMesh.visible = nsh > 0;

    // lights
    this.lights.sort((a, b) => b.lum - a.lum);
    for (let i = 0; i < 4; i++) {
      const L = this.lights[i];
      if (L) {
        this.lightU.uLightPos.value[i].set(L.x, L.y, L.z, 0);
        this.lightU.uLightCol.value[i].set(L.r, L.g, L.b, L.lum);
      }
    }
    this.lightU.uNL.value = this.lights.length;

    // vectors
    this.vecLines.geometry.setDrawRange(0, nv * 2);
    (this.vecLines.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.vecLines.geometry.getAttribute('aCol') as THREE.BufferAttribute).needsUpdate = true;
    this.vecLines.visible = inp.showVectors && nv > 0;
    this.pathLines.visible = inp.showPaths && this.pathBodies > 0;

    // markers
    this.markPoints.geometry.setDrawRange(0, nm);
    for (const a of ['position', 'aCol', 'aKind']) (this.markPoints.geometry.getAttribute(a) as THREE.BufferAttribute).needsUpdate = true;
    this.markPoints.visible = nm > 0;

    // flashes
    const fl = this.flash.arrs;
    let nf = 0;
    this.flashes = this.flashes.filter((f) => this.time - f.t0 < 1.8);
    for (const f of this.flashes) {
      const age = (this.time - f.t0) / 1.8;
      const o = nf * 4;
      fl.gPos[o] = f.x; fl.gPos[o + 1] = f.y; fl.gPos[o + 2] = f.z; fl.gPos[o + 3] = f.size;
      fl.gCol[o] = f.c[0]; fl.gCol[o + 1] = f.c[1]; fl.gCol[o + 2] = f.c[2]; fl.gCol[o + 3] = age;
      fl.gMisc[nf * 2] = 0; fl.gMisc[nf * 2 + 1] = 0;
      nf++;
    }
    commit(this.flash, nf);
    this.flashMesh.visible = nf > 0;

    this.stats.rendered = ns + nr + nbh + nsh;
    this.stats.particles = (this.starPoints.geometry.drawRange.count === Infinity ? this.q.stars : this.starPoints.geometry.drawRange.count) + (this.dustPoints.geometry.drawRange.count === Infinity ? this.q.dust : this.dustPoints.geometry.drawRange.count) + comets.length * TAIL_K;
  }
  private fabricCandidates: number[] = [];

  private updateFabric(inp: RenderInput) {
    const w = inp.world;
    const c = this.fabricCandidates;
    const ip = this.ipos;
    const str = (i: number) => G * inp.gScale * Math.pow(w.m[i], 0.4) * (w.type[i] === 4 ? 6 : 1);
    if (c.length > 32) {
      c.sort((a, b) => str(b) - str(a));
      c.length = 32;
    }
    const half = this.gridHalf;
    const cell = (2 * half) / this.q.grid;
    let smax = 1e-9;
    const U = this.fabricU;
    for (let k = 0; k < c.length; k++) {
      const i = c[k];
      const s = str(i);
      if (s > smax) smax = s;
      U.uBody.value[k].set(ip[3 * i], ip[3 * i + 1], ip[3 * i + 2], s);
      const t = w.type[i];
      const rad = w.rad[i];
      const e = t === 4 ? 0.6 * rad : t === 0 ? 1.3 * rad : 2.5 * rad;
      U.uEps.value[k] = Math.max(e, 1.6 * cell);
    }
    U.uN.value = c.length;
    U.uDepth.value = 0.07 * half;
    U.uPhi0.value = smax / (0.45 * half);
    const s0 = (2 * half) / 18;
    const mag = Math.pow(10, Math.floor(Math.log10(s0)));
    const nrm = s0 / mag;
    const step = (nrm < 1.5 ? 1 : nrm < 3.5 ? 2 : nrm < 7.5 ? 5 : 10) * mag;
    const gu = this.gridMat.uniforms;
    gu.uHalf.value = half;
    gu.uCenter.value.set(inp.center[0], 0, inp.center[2]);
    gu.uGap.value = half * 0.16;
    gu.uSpacing.value = step;
    gu.uAlpha.value = inp.mode === 'fabric' ? 1.25 : 0.85;
  }

  // ------------------------------------------------------------------ main render
  /** Returns CPU time (ms) spent submitting the frame. */
  render(inp: RenderInput, near: number, far: number): number {
    if (this.contextLost) return 0;
    const t0 = performance.now();
    this.time = inp.time;
    const cam = this.camera;
    if (Math.abs(cam.near - near) > near * 0.02 || Math.abs(cam.far - far) > far * 0.02) {
      cam.near = near;
      cam.far = far;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
    this.renderer.info.reset();
    const R = this.renderer;
    const cm = this.common;
    cm.uP00.value = cam.projectionMatrix.elements[0];
    cm.uP11.value = cam.projectionMatrix.elements[5];
    cm.uCamRot.value.setFromMatrix4(cam.matrixWorld);
    cm.uNear.value = cam.near;
    cm.uFar.value = cam.far;
    cm.uTime.value = inp.time % 3600;
    const pxPerUnit = this.h / (2 * Math.tan((cam.fov * Math.PI) / 360));
    this.tailU.uPx.value = pxPerUnit;
    const cssPpu = this.pixelsPerUnit;
    this.sphereU.uMinAng.value = 2.2 / cssPpu;
    this.glowU.uGlowAng.value = 15 / cssPpu;

    // bake sky progressively (one face per frame)
    if (this.bake) this.stepBake();

    this.sync(inp);

    const fab = inp.mode === 'fabric';
    const grid = inp.mode !== 'normal';
    this.gridMesh.visible = grid;
    if (grid) this.updateFabric(inp);
    this.skyMat.uniforms.uBright.value = fab ? 0.45 : 1;
    this.starMat.uniforms.uPx.value = this.pr;
    this.starMat.uniforms.uBright.value = fab ? 0.5 : 1;
    this.starPoints.visible = true;
    const du = this.dustMat.uniforms;
    du.uCenter.value.copy(inp.camTarget);
    du.uSize.value = Math.max(inp.camDist * 5, 1e-4);
    du.uPx.value = pxPerUnit;
    du.uAlpha.value = inp.effects && !fab ? 0.55 : 0;
    this.dustPoints.visible = inp.effects && !fab;

    // pass A
    R.setRenderTarget(this.rtA);
    R.setClearColor(0x000000, 0);
    R.clear(true, true, false);
    R.render(this.sceneMain, cam);

    // pass BH
    const showBH = !fab && this.bhInfo.length > 0;
    if (showBH) {
      const infos = this.bhInfo.slice().sort((a, b) => {
        const da = (a.x - cam.position.x) ** 2 + (a.y - cam.position.y) ** 2 + (a.z - cam.position.z) ** 2;
        const db = (b.x - cam.position.x) ** 2 + (b.y - cam.position.y) ** 2 + (b.z - cam.position.z) ** 2;
        return db - da;
      });
      for (let k = 0; k < MAX_BH; k++) {
        const mesh = this.bhMeshes[k];
        if (k >= infos.length) {
          mesh.visible = false;
          continue;
        }
        const b = infos[k];
        const meta = inp.metas.get(b.id)!;
        const u = this.bhMats[k].uniforms;
        const mass = inp.world.m[inp.world.indexOf(b.id)] || 10;
        mesh.visible = true;
        mesh.renderOrder = k;
        u.uBhPos.value.set(b.x, b.y, b.z);
        u.uRs.value = b.r;
        const out = meta.diskOut;
        const bcut = out * 1.3 + 3;
        const edge = bcut * 3.2;
        u.uDiskOut.value = out;
        u.uBcut.value = bcut;
        u.uEdgeB.value = edge;
        u.uHalf.value = edge * b.r;
        const dist = this._v.set(b.x, b.y, b.z).distanceTo(cam.position);
        u.uFull.value = dist < 1.8 * edge * b.r ? 1 : 0;
        u.uTemp.value = Math.min(1.25, Math.max(0.45, Math.pow(mass / 10, -0.25)));
        u.uBoost.value = (inp.effects ? 1 : 0.8) * (1 + Math.min(1.5, meta.pulse));
        const st = Math.sin(meta.tilt),
          ct = Math.cos(meta.tilt);
        u.uAxis.value.set(st * Math.cos(meta.seed), ct, st * Math.sin(meta.seed)).normalize();
        const ref = Math.abs(u.uAxis.value.y) < 0.9 ? this._v.set(0, 1, 0) : this._v.set(1, 0, 0);
        u.uEx.value.crossVectors(ref, u.uAxis.value).normalize();
        u.uEy.value.crossVectors(u.uAxis.value, u.uEx.value).normalize();
      }
      R.setRenderTarget(this.rtBH);
      R.setClearColor(0x000000, 0);
      R.clear(true, false, false);
      R.render(this.sceneBH, cam);
      this.bhDrawn = true;
    } else if (this.bhDrawn) {
      R.setRenderTarget(this.rtBH);
      R.setClearColor(0x000000, 0);
      R.clear(true, false, false);
      this.bhDrawn = false;
    }

    // bloom
    const bloomMode = inp.effects ? Math.min(this.q.bloom, this.adaptBloom) : 0;
    const fs = this.fsMesh;
    if (bloomMode > 0) {
      const mb = this.matBright.uniforms;
      mb.tA.value = this.rtA.texture;
      mb.tBH.value = this.rtBH.texture;
      mb.uTexel.value.set(1 / this.w, 1 / this.h);
      mb.uThr.value = 0.9;
      fs.material = this.matBright;
      R.setRenderTarget(this.rtB1);
      R.render(this.sceneFS, this.fsCam);
      if (bloomMode === 2) {
        const bl = this.matBlur.uniforms;
        fs.material = this.matBlur;
        bl.tIn.value = this.rtB1.texture;
        bl.uDir.value.set(1 / this.rtB1.width, 0);
        R.setRenderTarget(this.rtB2);
        R.render(this.sceneFS, this.fsCam);
        bl.tIn.value = this.rtB2.texture;
        bl.uDir.value.set(0, 1 / this.rtB1.height);
        R.setRenderTarget(this.rtB1);
        R.render(this.sceneFS, this.fsCam);
      }
    }
    const mc = this.matComp.uniforms;
    mc.tA.value = this.rtA.texture;
    mc.tBH.value = this.rtBH.texture;
    mc.tBloom.value = this.rtB1.texture;
    mc.uBloom.value = bloomMode > 0 ? (bloomMode === 2 ? 0.85 : 0.6) : 0;
    mc.uVig.value = inp.effects ? 0.45 : 0.15;
    fs.material = this.matComp;
    R.setRenderTarget(null);
    R.render(this.sceneFS, this.fsCam);
    return performance.now() - t0;
  }

  setGridHalf(h: number) {
    this.gridHalf = h;
  }

  get info() {
    return this.renderer.info;
  }

  /** World -> CSS pixels. Returns depth (distance along view axis) or -1 if behind the camera. */
  project(x: number, y: number, z: number, out: { x: number; y: number }): number {
    const v = this._v.set(x, y, z).applyMatrix4(this.camera.matrixWorldInverse);
    if (v.z >= -1e-9) return -1;
    const e = this.camera.projectionMatrix.elements;
    out.x = ((v.x * e[0]) / -v.z * 0.5 + 0.5) * this.cssW;
    out.y = (0.5 - ((v.y * e[5]) / -v.z) * 0.5) * this.cssH;
    return -v.z;
  }

  get pixelsPerUnit() {
    return this.cssH / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
  }

  dispose() {
    this.sceneMain.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose?.();
      const mat = m.material as THREE.Material | undefined;
      mat?.dispose?.();
    });
    this.bhMats.forEach((m) => m.dispose());
    for (const t of [this.rtA, this.rtBH, this.rtB1, this.rtB2]) t?.dispose();
    this.cubeRT?.dispose();
    this.bake?.rt.dispose();
    this.renderer.dispose();
  }
}
