import { useEffect, useRef, useState } from 'react';
import { Sim } from './engine/sim';
import { SimCtx, useSim, useRev, usePoll } from './ui/hooks';
import { Btn, Seg, Slider, Toggle, glass } from './ui/widgets';
import { ObjectTab } from './ui/ObjectTab';
import { AddTab, ObjectsTab, ScenesTab, SettingsTab, StatsPanel } from './ui/Tabs';
import { KIND_NAMES } from './ui/ObjectForm';
import { fmtDist, fmtMass, fmtSpeed, fmtTime } from './engine/units';
import type { ViewMode } from './engine/types';

type Tab = 'object' | 'add' | 'scenes' | 'objects' | 'settings';
const TABS: { id: Tab; label: string }[] = [
  { id: 'object', label: 'Object' },
  { id: 'add', label: 'Add' },
  { id: 'scenes', label: 'Scenarios' },
  { id: 'objects', label: 'Objects' },
  { id: 'settings', label: 'Settings' },
];

function Logo() {
  return (
    <div className="flex items-center gap-2 select-none">
      <div className="w-6 h-6 rounded-full" style={{ background: 'radial-gradient(circle at 50% 50%, #000 38%, #ffb24a 48%, #ffe9b8 56%, rgba(255,160,60,.0) 72%)', boxShadow: '0 0 14px rgba(255,170,70,.55)' }} />
      <div className="leading-tight">
        <div className="text-[14px] font-bold tracking-[0.22em] text-white">BLACKHOLE</div>
      </div>
    </div>
  );
}

function Toasts() {
  const sim = useSim();
  useRev(sim);
  return (
    <div className="pointer-events-none absolute top-[88px] md:top-16 left-1/2 -translate-x-1/2 w-[min(92vw,460px)] flex flex-col gap-1.5 items-center z-30">
      {sim.toasts.map((t) => (
        <div key={t.id} className={'toast rounded-lg px-3 py-2 text-[12px] border text-center ' + (t.tone === 'event' ? 'bg-amber-500/15 border-amber-300/40 text-amber-100' : t.tone === 'warn' ? 'bg-rose-500/15 border-rose-300/40 text-rose-100' : 'bg-[#0a1430]/90 border-white/10 text-slate-200')}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

function SelectionCard({ onDetails }: { onDetails: () => void }) {
  const sim = useSim();
  const id = sim.selectedId;
  const info = usePoll(() => (id >= 0 ? sim.getInfo(id) : null), 300);
  if (!info) return null;
  const near = info.nearby[0];
  return (
    <div className={'pointer-events-auto rounded-xl p-2.5 w-[min(92vw,330px)] ' + glass}>
      <div className="flex items-center gap-2">
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-white truncate">{info.name}</div>
          <div className="text-[10.5px] text-sky-300/80">{KIND_NAMES[info.kind]}</div>
        </div>
        <button className="ml-auto text-slate-400 hover:text-white w-7 h-7" onClick={() => sim.select(-1)} aria-label="Deselect">
          ✕
        </button>
      </div>
      <div className="mono text-[11px] text-slate-300 mt-1.5 leading-relaxed">
        <div>M {fmtMass(info.mass).split(' · ').pop()}</div>
        <div>v {fmtSpeed(info.speed)}{info.primary?.bound ? ` · P ${fmtTime(info.primary.period)}` : ''}</div>
        {near && <div className="truncate">↔ {near.name} {fmtDist(near.dist)}</div>}
      </div>
      <div className="grid grid-cols-3 gap-1.5 mt-2">
        <Btn onClick={onDetails}>Details</Btn>
        <Btn tone="primary" onClick={() => { sim.editPending = true; sim.editRequest++; sim.emit(); }}>Edit</Btn>
        <Btn onClick={() => sim.focusSelected()}>Focus</Btn>
      </div>
    </div>
  );
}

function Dock({ onAdd }: { onAdd: () => void }) {
  const sim = useSim();
  useRev(sim);
  const s = sim.settings;
  const [more, setMore] = useState(true);
  return (
    <div className={'pointer-events-auto rounded-2xl p-2 w-[min(98vw,760px)] ' + glass}>
      <div className="flex items-center gap-1.5">
        <Btn tone="primary" className="w-10 !px-0" title={s.playing ? 'Pause' : 'Play'} onClick={() => sim.set({ playing: !s.playing })}>
          {s.playing ? '❚❚' : '▶'}
        </Btn>
        <Btn className="w-10 !px-0" title="Restart scenario" onClick={() => sim.restart()}>
          ⟲
        </Btn>
        <div className="flex-1 min-w-[90px] px-1.5">
          <Slider label="Sim speed" value={Math.log10(s.speed)} min={-1.3} max={1.7} step={0.01} fmt={(v) => `${Math.pow(10, v).toFixed(Math.pow(10, v) < 10 ? 2 : 0)}×`} onChange={(v) => sim.set({ speed: Math.pow(10, v) })} />
        </div>
        <Btn title="Add object" onClick={onAdd}>
          +<span className="hidden sm:inline">Add</span>
        </Btn>
        <Btn title="Remove selected object" tone="danger" disabled={sim.selectedId < 0} onClick={() => sim.removeBody(sim.selectedId)}>
          −<span className="hidden sm:inline">Remove</span>
        </Btn>
        <Btn title="Reset universe" onClick={() => sim.resetUniverse()}>
          ⌂<span className="hidden md:inline">Reset</span>
        </Btn>
        <button className="w-7 text-slate-400" onClick={() => setMore(!more)} aria-label="Toggle controls">
          {more ? '▾' : '▴'}
        </button>
      </div>
      {more && (
        <div className="flex gap-1.5 mt-2 overflow-x-auto no-scroll pb-0.5">
          <Toggle label="Paths" on={s.showPaths} onChange={(v) => sim.set({ showPaths: v })} hint="Predicted orbital paths (Web Worker)" />
          <Toggle label="Influence" on={s.showInfluence} onChange={(v) => sim.set({ showInfluence: v })} hint="Gravitational influence radius" />
          <Toggle label="Vectors" on={s.showVectors} onChange={(v) => sim.set({ showVectors: v })} hint="Velocity vectors" />
          <Toggle label="Labels" on={s.showLabels} onChange={(v) => sim.set({ showLabels: v })} />
          <Toggle label="Effects" on={s.effects} onChange={(v) => sim.set({ effects: v })} hint="Bloom, dust, comet tails, vignette" />
          <span className="w-px bg-white/10 mx-0.5 shrink-0" />
          <Btn className="!h-8" onClick={() => sim.focusSelected()}>Focus</Btn>
          <Btn className="!h-8" onClick={() => sim.focusBlackHole()}>Black hole</Btn>
          <Btn className="!h-8" onClick={() => sim.resetCamera()}>Reset cam</Btn>
          <Toggle label="Free cam" on={s.freeCamera} onChange={(v) => sim.set({ freeCamera: v })} hint="Fly freely (WASD / pinch / two-finger drag)" />
        </div>
      )}
    </div>
  );
}

function BenchModal() {
  const sim = useSim();
  useRev(sim);
  const b = sim.bench;
  const p = usePoll(() => sim.bench.progress, 200);
  const [dismissed, setDismissed] = useState<object | null>(null);
  if (!b.running && (!b.result || dismissed === b.result)) return null;
  return (
    <div className="absolute inset-0 z-40 bg-black/50 flex items-center justify-center p-4 pointer-events-auto">
      <div className={'rounded-2xl p-5 w-[min(94vw,420px)] ' + glass}>
        <div className="text-[15px] font-semibold text-white mb-1">Performance benchmark</div>
        {b.running ? (
          <>
            <div className="text-[12px] text-slate-400 mb-3">Fixed scene: black hole, 14 planets, a star, a 220-rock belt and 3 comets, with a scripted camera. Dynamic resolution is frozen so the result is repeatable.</div>
            <div className="h-2 rounded bg-white/10 overflow-hidden">
              <div className="h-full bg-sky-400" style={{ width: `${p * 100}%` }} />
            </div>
            <div className="mt-3 flex justify-end">
              <Btn onClick={() => sim.cancelBenchmark()}>Cancel</Btn>
            </div>
          </>
        ) : (
          b.result && (
            <>
              <div className="text-[12px] text-sky-200 mb-3">{b.result.grade}</div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1 mono text-[12px]">
                <span className="text-slate-400">Average FPS</span><span className="text-right">{b.result.avgFps.toFixed(1)}</span>
                <span className="text-slate-400">1% low FPS</span><span className="text-right">{b.result.p1Fps.toFixed(1)}</span>
                <span className="text-slate-400">Worst frame</span><span className="text-right">{b.result.minFps.toFixed(1)} FPS</span>
                <span className="text-slate-400">Frame time</span><span className="text-right">{b.result.frameMs.toFixed(1)} ms</span>
                <span className="text-slate-400">Physics</span><span className="text-right">{b.result.physMs.toFixed(2)} ms</span>
                <span className="text-slate-400">Render submit</span><span className="text-right">{b.result.renderMs.toFixed(2)} ms</span>
                <span className="text-slate-400">Bodies</span><span className="text-right">{b.result.bodies}</span>
                <span className="text-slate-400">Mode</span><span className="text-right">{b.result.quality}</span>
              </div>
              <div className="text-[10px] text-slate-500 mt-2 break-words">{b.result.gpu}</div>
              <div className="mt-4 flex justify-end">
                <Btn tone="primary" onClick={() => setDismissed(b.result)}>Close</Btn>
              </div>
            </>
          )
        )}
      </div>
    </div>
  );
}

function Loading() {
  const sim = useSim();
  const ready = usePoll(() => sim.engine.bakeProgress, 150);
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (ready >= 1) {
      const t = setTimeout(() => setDone(true), 350);
      return () => clearTimeout(t);
    }
  }, [ready]);
  if (done) return null;
  return (
    <div className={'absolute inset-0 z-50 bg-black flex flex-col items-center justify-center gap-3 transition-opacity duration-500 ' + (ready >= 1 ? 'opacity-0 pointer-events-none' : 'opacity-100')}>
      <Logo />
      <div className="text-[11px] text-slate-500">Generating deep-space environment…</div>
      <div className="w-40 h-1 rounded bg-white/10 overflow-hidden">
        <div className="h-full bg-sky-400 transition-all" style={{ width: `${ready * 100}%` }} />
      </div>
    </div>
  );
}

function UI() {
  const sim = useSim();
  useRev(sim);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('scenes');
  const [stats, setStats] = useState(false);
  const lastReq = useRef(sim.editRequest);
  const mode = sim.settings.viewMode;
  const viewSeg = (
    <Seg<ViewMode>
      className={'pointer-events-auto ' + glass}
      value={mode}
      onChange={(v) => sim.set({ viewMode: v })}
      options={[
        { v: 'normal', label: 'Universe' },
        { v: 'fabric', label: 'Fabric' },
        { v: 'combined', label: 'Combined' },
      ]}
    />
  );
  const openTab = (t: Tab) => {
    setTab(t);
    setOpen(true);
  };
  useEffect(() => {
    if (sim.editRequest !== lastReq.current) {
      lastReq.current = sim.editRequest;
      setTab('object');
      setOpen(true);
    }
  });
  return (
    <div className="absolute inset-0 pointer-events-none z-20 text-slate-100">
      {/* top bar */}
      <div className="absolute top-0 left-0 right-0 p-2.5 pt-[max(10px,env(safe-area-inset-top))] flex flex-col gap-2">
        <div className="flex items-start gap-2">
          <div className={'pointer-events-auto rounded-xl px-3 py-2 ' + glass}>
            <Logo />
            <div className="text-[10px] text-slate-500 mt-1 max-w-[190px] truncate">{sim.scenarioName}</div>
          </div>
          <div className="ml-auto flex gap-2 items-start">
            <div className="hidden md:block">{viewSeg}</div>
            <Btn className={'pointer-events-auto !h-10 !w-11 ' + glass} onClick={() => setOpen(!open)} title="Menu">
              {open ? '✕' : '☰'}
            </Btn>
          </div>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          <StatsPanel open={stats} onToggle={() => setStats(!stats)} />
          <div className="ml-auto md:hidden">{viewSeg}</div>
        </div>
      </div>

      <Toasts />

      {/* drawer */}
      {open && (
        <div className={'pointer-events-auto absolute z-30 flex flex-col right-0 bottom-0 left-0 max-h-[62vh] rounded-t-2xl md:left-auto md:right-3 md:top-[64px] md:bottom-3 md:max-h-none md:w-[372px] md:rounded-2xl ' + glass}>
          <div className="flex items-center gap-1 p-2 border-b border-white/10 overflow-x-auto no-scroll">
            {TABS.map((t) => (
              <button key={t.id} onClick={() => setTab(t.id)} className={'px-3 h-8 rounded-lg text-[12px] font-medium whitespace-nowrap ' + (tab === t.id ? 'bg-sky-400/20 text-sky-100' : 'text-slate-400 hover:text-slate-200')}>
                {t.label}
              </button>
            ))}
            <button className="ml-auto w-8 h-8 text-slate-400 shrink-0 md:hidden" onClick={() => setOpen(false)}>
              ✕
            </button>
          </div>
          <div className="p-3 overflow-y-auto thin-scroll flex-1 overscroll-contain" style={{ touchAction: 'pan-y' }}>
            {tab === 'object' && <ObjectTab />}
            {tab === 'add' && <AddTab />}
            {tab === 'scenes' && <ScenesTab />}
            {tab === 'objects' && <ObjectsTab />}
            {tab === 'settings' && <SettingsTab />}
          </div>
        </div>
      )}

      {/* bottom */}
      <div className={'absolute left-0 right-0 bottom-0 flex flex-col items-center gap-2 p-2 pb-[max(8px,env(safe-area-inset-bottom))] ' + (open ? 'hidden md:flex md:pr-[384px]' : '')}>
        <div className="self-start md:self-start md:ml-1">
          <SelectionCard onDetails={() => openTab('object')} />
        </div>
        <Dock onAdd={() => openTab('add')} />
      </div>
      <BenchModal />
    </div>
  );
}

export default function App() {
  const cRef = useRef<HTMLCanvasElement>(null);
  const oRef = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [sim, setSim] = useState<Sim | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let s: Sim;
    try {
      s = new Sim(cRef.current!, oRef.current!);
    } catch (e) {
      setError((e as Error).message || 'WebGL2 could not be started on this device.');
      return;
    }
    (window as unknown as { __sim: Sim }).__sim = s;
    const fit = () => {
      const r = wrap.current!.getBoundingClientRect();
      s.resize(r.width, r.height);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(wrap.current!);
    setSim(s);
    return () => {
      ro.disconnect();
      s.dispose();
      setSim(null);
    };
  }, []);
  return (
    <div ref={wrap} className="fixed inset-0 bg-black overflow-hidden">
      <canvas ref={cRef} className="absolute inset-0 w-full h-full block" />
      <canvas ref={oRef} className="absolute inset-0 w-full h-full block pointer-events-none" />
      {error && (
        <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-slate-300 text-sm z-50">
          <div>
            <div className="text-white text-lg font-semibold mb-2">BLACKHOLE needs WebGL2</div>
            <div>{error}</div>
          </div>
        </div>
      )}
      {sim && (
        <SimCtx.Provider value={sim}>
          <UI />
          <Loading />
        </SimCtx.Provider>
      )}
    </div>
  );
}
