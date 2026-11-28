import { useState } from 'react';
import { useSim, useRev, usePoll } from './hooks';
import { Btn, Row, Section, Seg, Slider, Toggle } from './widgets';
import { ObjectFormFields, makeForm, parseForm, KIND_NAMES, type Form } from './ObjectForm';
import { SCENARIOS, DEFAULTS, PLANET_PRESETS } from '../engine/scenarios';
import { KMS_PER_AUYR, fmtMass, sci, type Kind } from '../engine/units';
import type { QualityName } from '../engine/types';

const KIND_ICON: Record<Kind, string> = { star: '☀', planet: '●', asteroid: '◆', comet: '☄', blackhole: '◉' };

export function ScenesTab() {
  const sim = useSim();
  useRev(sim);
  return (
    <div className="space-y-2">
      {SCENARIOS.map((s) => (
        <button
          key={s.id}
          onClick={() => sim.loadScenario(s.id)}
          className={'w-full text-left rounded-xl p-3 border transition-colors ' + (sim.scenarioId === s.id ? 'bg-sky-400/15 border-sky-300/50' : 'bg-white/5 border-white/10 hover:bg-white/10')}
        >
          <div className="text-[13px] font-semibold text-white">{s.name}</div>
          <div className="text-[11.5px] text-slate-400 mt-0.5 leading-snug">{s.blurb}</div>
        </button>
      ))}
      <div className="pt-2">
        <Btn className="w-full" onClick={() => sim.startBenchmark()}>
          Run performance benchmark (16 s)
        </Btn>
      </div>
    </div>
  );
}

export function ObjectsTab() {
  const sim = useSim();
  useRev(sim);
  const list = usePoll(() => sim.listBodies(), 1000);
  const shown = list.filter((b) => b.kind !== 'asteroid').concat(list.filter((b) => b.kind === 'asteroid').slice(0, 25));
  const nAst = list.filter((b) => b.kind === 'asteroid').length;
  return (
    <div>
      <div className="text-[11px] text-slate-400 mb-2">
        {list.length} physical bodies · {sim.world.nSrc} gravity sources · {sim.world.treeMode ? 'Barnes–Hut tree' : 'direct summation'}
      </div>
      <div className="space-y-1">
        {shown.map((b) => (
          <button
            key={b.id}
            onClick={() => {
              sim.select(b.id);
              sim.focusSelected();
            }}
            className={'w-full flex items-center gap-2 rounded-lg px-2.5 h-9 text-[12px] border ' + (sim.selectedId === b.id ? 'bg-sky-400/15 border-sky-300/50' : 'bg-white/5 border-white/5 hover:bg-white/10')}
          >
            <span className="w-4 text-center text-sky-300">{KIND_ICON[b.kind]}</span>
            <span className="truncate text-slate-100">{b.name}</span>
            <span className="ml-auto mono text-[10.5px] text-slate-500">{sci(b.mass)} M☉</span>
          </button>
        ))}
        {nAst > 25 && <div className="text-[11px] text-slate-500 px-1 pt-1">…and {nAst - 25} more asteroids (select them in the 3D view).</div>}
      </div>
    </div>
  );
}

export function AddTab() {
  const sim = useSim();
  const [kind, setKind] = useState<Kind>('planet');
  const mk = (k: Kind): Form => {
    const d = DEFAULTS[k];
    const pos = sim.suggestPosition();
    const vel = sim.circularVelocityAt(pos);
    return makeForm({ name: `${KIND_NAMES[k]} ${sim.nextId}`, kind: k, subtype: d.subtype, mass: d.mass, radiusKm: d.radiusKm, pos, vel, rot: d.rotSpeed });
  };
  const [form, setForm] = useState<Form>(() => mk('planet'));
  const [err, setErr] = useState('');
  const pickKind = (k: Kind) => {
    setKind(k);
    setForm(mk(k));
    setErr('');
  };
  const preset = (key: string) => {
    const p = PLANET_PRESETS[key];
    setForm(makeForm({ name: key[0].toUpperCase() + key.slice(1) + ' ' + sim.nextId, kind: 'planet', subtype: p.subtype, mass: p.mass, radiusKm: p.radiusKm, pos: form.pos.map(Number), vel: form.vel.map((v) => Number(v) / KMS_PER_AUYR), rot: 5 }));
  };
  const circ = () => {
    const pos = form.pos.map(parseFloat) as [number, number, number];
    if (pos.some((x) => !isFinite(x))) return setErr('Enter a valid position first.');
    const v = sim.circularVelocityAt(pos);
    setForm({ ...form, vel: v.map((x) => String(Number((x * KMS_PER_AUYR).toPrecision(6)))) as Form['vel'] });
    setErr('');
  };
  const add = () => {
    const p = parseForm(form);
    if (typeof p === 'string') return setErr(p);
    const id = sim.addBody({ name: p.name, kind: p.kind, mass: p.mass, radiusKm: p.radiusKm, pos: p.pos, vel: p.vel, rotSpeed: p.rotSpeed, subtype: p.subtype });
    if (id >= 0) {
      setErr('');
      setForm(mk(p.kind));
    }
  };
  return (
    <div>
      <div className="grid grid-cols-5 gap-1 mb-3">
        {(['star', 'planet', 'asteroid', 'comet', 'blackhole'] as Kind[]).map((k) => (
          <button key={k} onClick={() => pickKind(k)} className={'rounded-lg py-2 text-[10.5px] border flex flex-col items-center gap-0.5 ' + (kind === k ? 'bg-sky-400/20 border-sky-300/50 text-sky-100' : 'bg-white/5 border-white/10 text-slate-400')}>
            <span className="text-[15px]">{KIND_ICON[k]}</span>
            {k === 'blackhole' ? 'BH' : KIND_NAMES[k]}
          </button>
        ))}
      </div>
      {kind === 'planet' && (
        <div className="flex flex-wrap gap-1 mb-3">
          {Object.keys(PLANET_PRESETS).map((k) => (
            <Btn key={k} className="!h-7 capitalize" onClick={() => preset(k)}>
              {k}
            </Btn>
          ))}
        </div>
      )}
      <ObjectFormFields f={form} set={setForm} />
      <div className="text-[10.5px] text-slate-500 mt-2">Position defaults to the camera focus; velocity defaults to a circular orbit about the strongest attractor there.</div>
      {err && <div className="text-rose-300 text-[11.5px] mt-2">{err}</div>}
      <div className="grid grid-cols-2 gap-2 mt-3">
        <Btn onClick={circ}>Circular-orbit velocity</Btn>
        <Btn tone="primary" onClick={add}>
          Add to simulation
        </Btn>
      </div>
    </div>
  );
}

const QUALITIES: { v: QualityName; label: string }[] = [
  { v: 'performance', label: 'Perf' },
  { v: 'balanced', label: 'Balanced' },
  { v: 'high', label: 'High' },
  { v: 'ultra', label: 'Ultra' },
];

export function SettingsTab() {
  const sim = useSim();
  useRev(sim);
  const s = sim.settings;
  return (
    <div>
      <Section title="Graphics mode" note="Modes scale secondary work (resolution, star count, bloom, grid density, ray-march step count, body limit). The black hole shader, accretion disk, photon ring and lensing are always on.">
        <Seg value={s.quality} options={QUALITIES} onChange={(v) => sim.set({ quality: v })} />
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Toggle label="Auto-adapt resolution" on={s.autoAdapt} onChange={(v) => sim.set({ autoAdapt: v })} hint="Lowers render resolution if the frame rate drops" />
        </div>
        <div className="mt-2">
          <div className="text-[10.5px] text-slate-400 mb-1">Frame-rate cap (battery)</div>
          <Seg value={s.fpsCap} options={[{ v: 0, label: 'Max' }, { v: 60, label: '60' }, { v: 30, label: '30' }]} onChange={(v) => sim.set({ fpsCap: v })} />
        </div>
      </Section>
      <Section title="Physics">
        <Slider label="Gravity strength (× G)" value={Math.log10(s.gravity)} min={-1} max={0.7} step={0.01} fmt={(v) => `${Math.pow(10, v).toFixed(2)}×`} onChange={(v) => sim.set({ gravity: Math.pow(10, v) })} />
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Toggle label="Gravitational-wave inspiral (BH pairs)" on={s.gwOn} onChange={(v) => sim.set({ gwOn: v })} hint="2.5PN quadrupole radiation reaction, boosted for visualisation" />
        </div>
        {s.gwOn && (
          <div className="mt-2">
            <Slider label="Radiation-reaction boost (log₁₀)" value={s.gwExp} min={0} max={20} step={0.1} fmt={(v) => `10^${v.toFixed(1)}`} onChange={(v) => sim.set({ gwExp: v })} />
          </div>
        )}
      </Section>
      <Section title="Camera">
        <Slider label="Camera speed" value={s.cameraSpeed} min={0.2} max={3} step={0.05} fmt={(v) => `${v.toFixed(2)}×`} onChange={(v) => sim.set({ cameraSpeed: v })} />
        <div className="text-[10.5px] text-slate-500 mt-1.5 leading-snug">Mouse: drag rotate · right-drag/shift-drag pan · wheel zoom · double-click edit. Touch: 1 finger rotate · 2 fingers pinch + pan · double-tap edit. Free camera: WASD/QE (+Shift).</div>
      </Section>
      <Section title="What is real, what is approximate">
        <div className="text-[11px] text-slate-400 leading-relaxed space-y-1.5">
          <p><b className="text-slate-200">Newtonian N-body</b> – F = Gm₁m₂/r², kick-drift-kick leapfrog, fixed step with adaptive sub-stepping, direct sums for small systems and Barnes–Hut (θ = 0.6) for large ones. Bodies below 10⁻⁹ M☉ are test particles (they feel all sources).</p>
          <p><b className="text-slate-200">Black holes</b> – Rs = 2GM/c². Their gravity here is Newtonian; the horizon is drawn and used for capture at an exaggerated size so it is visible at AU scales.</p>
          <p><b className="text-slate-200">Visual relativity</b> – the lensing, photon ring, Doppler beaming and gravitational redshift come from a per-pixel Schwarzschild null-geodesic integration (u″ + u = 3GMu²/c²). This is a rendering approximation, not a full GR solver.</p>
          <p><b className="text-slate-200">Spacetime fabric</b> – an educational embedding-style visualisation using a compressed potential, not a 4D spacetime calculation.</p>
        </div>
      </Section>
    </div>
  );
}

export function StatsPanel({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const sim = useSim();
  const st = usePoll(() => ({ ...sim.stats }), 500);
  const fpsCol = st.fps >= 55 ? 'text-emerald-300' : st.fps >= 28 ? 'text-amber-300' : 'text-rose-300';
  return (
    <div className="pointer-events-auto rounded-xl bg-[#060c1d]/85 border border-white/10 text-[11px] min-w-[132px]">
      <button onClick={onToggle} className="w-full flex items-center gap-2 px-2.5 h-8 mono">
        <span className={fpsCol + ' font-semibold'}>{st.fps.toFixed(0)}</span>
        <span className="text-slate-500">FPS</span>
        <span className="text-slate-400">{st.frameMs.toFixed(1)} ms</span>
        <span className="ml-auto text-slate-500">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div className="px-2.5 pb-2 w-[236px]">
          <Row k="Average FPS" v={st.avgFps.toFixed(1)} />
          <Row k="Physics (CPU)" v={`${st.physMs.toFixed(2)} ms`} />
          <Row k="Render submit (CPU)" v={`${st.renderMs.toFixed(2)} ms`} />
          <Row k="Physical objects" v={st.bodies} />
          <Row k="Gravity sources" v={`${st.sources} · ${st.treeMode ? 'tree' : 'direct'}`} />
          <Row k="Sub-steps / step" v={st.substeps} />
          <Row k="Rendered objects" v={st.rendered} />
          <Row k="Particles" v={st.particles} />
          <Row k="Draw calls" v={st.drawCalls} />
          <Row k="Triangles" v={st.triangles} />
          <Row k="Render res" v={`${st.width}×${st.height} (${(st.scale * 100).toFixed(0)}%)`} />
          <Row k="GPU geometries / textures" v={`${st.geometries} / ${st.textures}`} />
          <Row k="JS heap" v={st.heapMB === null ? 'n/a' : `${st.heapMB.toFixed(0)} MB`} />
          <Row k="Backend" v="WebGL2" />
          {st.throttled && <div className="text-amber-300 mt-1">Physics time-budget reached – simulation speed limited.</div>}
          <div className="text-[9.5px] text-slate-500 mt-1.5 break-words">{st.gpu}</div>
          <div className="text-[9.5px] text-slate-600 mt-1">WebGPU is not used: the black-hole and sky pipeline is custom GLSL on WebGL2, which is the widest-supported path on Android Chrome.</div>
        </div>
      )}
    </div>
  );
}

export { fmtMass };
