import { useEffect, useRef, useState } from 'react';
import { useSim, usePoll } from './hooks';
import { Btn, Row, Section, glass } from './widgets';
import { ObjectFormFields, makeForm, parseForm, KIND_NAMES, SUBTYPES, type Form } from './ObjectForm';
import { fmtDist, fmtMass, fmtRadius, fmtSpeed, fmtTime, sci, KMS_PER_AUYR, AU_KM } from '../engine/units';
import type { Info } from '../engine/sim';

export function InfoView({ i }: { i: Info }) {
  const p = i.primary;
  return (
    <div>
      <Section title="Physical properties">
        <Row k="Type" v={i.kind === 'planet' ? `${SUBTYPES[i.subtype] ?? ''} planet` : KIND_NAMES[i.kind]} />
        <Row k="Mass" v={fmtMass(i.mass)} />
        {i.kind === 'blackhole' ? <Row k="Schwarzschild radius Rs = 2GM/c²" v={`${sci(i.rs!)} km`} accent /> : <Row k="Radius" v={fmtRadius(i.kind, i.radiusKm)} />}
        <Row k="Speed" v={fmtSpeed(i.speed)} />
        <Row k="Acceleration" v={`${sci(i.accel)} AU/yr²  (${sci(i.accel * AU_KM * 1000 / (365.25 * 86400) ** 2)} m/s²)`} />
        <Row k="Position (AU)" v={`${sci(i.pos[0], 3)}, ${sci(i.pos[1], 3)}, ${sci(i.pos[2], 3)}`} />
        <Row k="Velocity (km/s)" v={`${sci(i.vel[0] * KMS_PER_AUYR, 3)}, ${sci(i.vel[1] * KMS_PER_AUYR, 3)}, ${sci(i.vel[2] * KMS_PER_AUYR, 3)}`} />
      </Section>

      {i.kind === 'star' && (
        <Section title="Stellar properties" note="Main-sequence mass–luminosity relation; T from Stefan–Boltzmann with the current radius.">
          <Row k="Luminosity" v={`${sci(i.lum!)} L☉ (${sci(i.lumW!)} W)`} />
          <Row k="Surface temperature" v={`${Math.round(i.tempK!)} K`} />
          <Row k="Spectral class" v={i.spectral} />
        </Section>
      )}
      {(i.kind === 'planet' || i.kind === 'asteroid' || i.kind === 'comet') && (
        <Section title="Surface">
          <Row k="Surface gravity" v={`${sci(i.g!)} m/s²`} />
          <Row k="Escape velocity" v={`${sci(i.vEsc!)} km/s`} />
          <Row k="Mean density" v={`${sci(i.density!)} kg/m³`} />
        </Section>
      )}
      {i.kind === 'blackhole' && (
        <>
          <Section title="Event horizon (Schwarzschild, non-rotating)">
            <Row k="Horizon diameter" v={`${sci(2 * i.rs!)} km`} />
            <Row k="Horizon area" v={`${sci(i.areaKm2!)} km²`} />
            <Row k="Photon sphere (1.5 Rs)" v={`${sci(i.photonR!)} km`} />
            <Row k="ISCO (3 Rs)" v={`${sci(i.iscoR!)} km`} />
            <Row k="Hawking temperature" v={`${sci(i.hawking!)} K`} />
            <Row k="Eddington luminosity" v={`${sci(i.edd!)} W`} />
          </Section>
          <Section title="Accretion disk (visual simulation)" note="The horizon is drawn far larger than true scale so it is visible next to AU-scale orbits; capture happens at the drawn radius. True Rs is shown above.">
            <Row k="Disk inner edge" v="ISCO = 3 Rs" />
            <Row k="Disk outer edge (visual)" v={fmtDist(i.diskOutAu!)} />
            <Row k="Drawn horizon radius" v={fmtDist(i.visRadiusAu!)} />
            <Row k="Visual exaggeration" v={`× ${sci(i.exaggeration!)}`} />
            <Row k="Accretion flare" v={`${(i.pulse! * 100).toFixed(0)} %`} />
          </Section>
        </>
      )}
      <Section title="Gravitational context" note="Newtonian N-body: F = G m₁m₂ / r². Orbital elements are osculating, relative to the strongest attractor.">
        <Row k="Influence radius (g = 0.4 AU/yr²)" v={fmtDist(i.influence)} />
        {p && (
          <>
            <Row k="Primary" v={p.name} />
            <Row k="Distance to primary" v={fmtDist(p.dist)} />
            <Row k="Orbit" v={p.bound ? 'bound' : 'unbound (escape trajectory)'} />
            {p.bound && <Row k="Semi-major axis" v={fmtDist(p.a)} />}
            {p.bound && <Row k="Eccentricity" v={p.e.toFixed(3)} />}
            {p.bound && <Row k="Orbital period" v={fmtTime(p.period)} />}
          </>
        )}
        {i.nearby.map((n) => (
          <Row key={n.name + n.dist} k={`Near: ${n.name}`} v={fmtDist(n.dist)} />
        ))}
      </Section>
    </div>
  );
}

export function ObjectTab() {
  const sim = useSim();
  const id = sim.selectedId;
  const info = usePoll(() => (id >= 0 ? sim.getInfo(id) : null), 250);
  const [form, setForm] = useState<Form | null>(null);
  const [err, setErr] = useState('');
  const wasPlaying = useRef<boolean | null>(null);
  const editReq = sim.editRequest;
  const lastReq = useRef(editReq);

  const closeEdit = () => {
    setForm(null);
    setErr('');
    if (wasPlaying.current !== null) {
      sim.set({ playing: wasPlaying.current });
      wasPlaying.current = null;
    }
  };
  const openEdit = () => {
    const i = id >= 0 ? sim.getInfo(id) : null;
    if (!i) return;
    if (wasPlaying.current === null) wasPlaying.current = sim.settings.playing;
    sim.set({ playing: false });
    setForm(makeForm({ name: i.name, kind: i.kind, subtype: i.subtype, mass: i.mass, radiusKm: i.radiusKm, pos: i.pos, vel: i.vel, rot: i.rotSpeed }));
    setErr('');
  };
  useEffect(() => {
    lastReq.current = editReq;
    if (sim.editPending && sim.selectedId >= 0) {
      sim.editPending = false;
      openEdit();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editReq]);
  useEffect(
    () => () => {
      if (wasPlaying.current !== null) sim.set({ playing: wasPlaying.current });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  useEffect(() => {
    if (form) closeEdit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (!info)
    return (
      <div className="text-[12.5px] text-slate-400 leading-relaxed">
        <p className="mb-2">No object selected.</p>
        <p>Tap or click an object to inspect it. <b className="text-sky-200">Double-click / double-tap</b> an object to edit its mass, radius, position and velocity – the changes feed straight into the physics engine.</p>
      </div>
    );

  const apply = () => {
    if (!form) return;
    const p = parseForm(form);
    if (typeof p === 'string') return setErr(p);
    sim.updateBody(id, p);
    sim.toast(`${p.name} updated – gravity recomputed`);
    closeEdit();
  };

  return (
    <div>
      <div className="flex items-center gap-2 mb-3">
        <div className="min-w-0">
          <div className="text-[15px] font-semibold text-white truncate">{info.name}</div>
          <div className="text-[11px] text-sky-300/80">{KIND_NAMES[info.kind]}</div>
        </div>
        <div className="ml-auto flex gap-1.5">
          <Btn onClick={() => sim.focusSelected()}>Focus</Btn>
          {!form && <Btn tone="primary" onClick={openEdit}>Edit</Btn>}
        </div>
      </div>
      {form ? (
        <div className={'rounded-xl p-3 mb-3 ' + glass}>
          <div className="text-[10.5px] text-amber-200/90 mb-2">Editing pauses the simulation. Mass changes act on the real gravity calculation.</div>
          <ObjectFormFields f={form} set={setForm} />
          {err && <div className="text-rose-300 text-[11.5px] mt-2">{err}</div>}
          <div className="grid grid-cols-3 gap-2 mt-3">
            <Btn tone="primary" onClick={apply}>Apply Changes</Btn>
            <Btn onClick={closeEdit}>Cancel</Btn>
            <Btn
              onClick={() => {
                sim.resetBody(id);
                closeEdit();
              }}
            >
              Reset Original
            </Btn>
          </div>
        </div>
      ) : null}
      <InfoView i={info} />
      <Btn tone="danger" className="w-full" onClick={() => sim.removeBody(id)}>
        Remove object
      </Btn>
    </div>
  );
}
