import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Sim } from '../engine/sim';

export const SimCtx = createContext<Sim>(null as unknown as Sim);
export const useSim = () => useContext(SimCtx);
/** Re-render whenever the simulation announces a structural change. */
export function useRev(sim: Sim) {
  return useSyncExternalStore(sim.subscribe, sim.getRev);
}
/** Poll a live value (stats, selected object info) at a modest rate. */
export function usePoll<T>(fn: () => T, ms = 250): T {
  const ref = useRef(fn);
  ref.current = fn;
  const [v, setV] = useState<T>(() => fn());
  useEffect(() => {
    const id = setInterval(() => setV(ref.current()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return v;
}
