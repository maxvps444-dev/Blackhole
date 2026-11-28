import type { Kind } from './units';
import type { BodySpec } from './scenarios';

export type QualityName = 'performance' | 'balanced' | 'high' | 'ultra';
export type ViewMode = 'normal' | 'fabric' | 'combined';

export interface BodyMeta {
  id: number;
  name: string;
  kind: Kind;
  subtype: number;
  color: [number, number, number];
  seed: number;
  rotSpeed: number; // rev / sim-year (visual)
  rotAngle: number; // radians
  radiusKm: number;
  tilt: number;
  diskOut: number; // accretion disk outer radius in Schwarzschild radii (visual)
  pulse: number; // decaying accretion brightness boost
  original: BodySpec;
}

export interface Settings {
  playing: boolean;
  speed: number; // multiplier
  gravity: number; // multiplier on G
  showPaths: boolean;
  showInfluence: boolean;
  showVectors: boolean;
  showLabels: boolean;
  effects: boolean;
  viewMode: ViewMode;
  quality: QualityName;
  autoAdapt: boolean;
  fpsCap: 0 | 30 | 60;
  cameraSpeed: number;
  freeCamera: boolean;
  gwOn: boolean;
  gwExp: number;
}

export interface Stats {
  fps: number;
  avgFps: number;
  frameMs: number;
  physMs: number;
  renderMs: number;
  bodies: number;
  rendered: number;
  particles: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  heapMB: number | null;
  scale: number;
  substeps: number;
  treeMode: boolean;
  sources: number;
  throttled: boolean;
  backend: string;
  gpu: string;
  width: number;
  height: number;
  simTime: number;
}

export interface PathData {
  ids: Int32Array;
  pts: number;
  counts: Int32Array;
  data: Float32Array;
}
