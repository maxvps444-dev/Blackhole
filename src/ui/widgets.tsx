import type { ReactNode } from 'react';

export const glass = 'bg-[#060c1d]/90 md:bg-[#060c1d]/75 md:backdrop-blur-md border border-white/10 shadow-[0_8px_30px_rgba(0,0,0,.45)]';

export function Btn({ children, onClick, active, title, className = '', disabled, tone = 'default' }: { children: ReactNode; onClick?: () => void; active?: boolean; title?: string; className?: string; disabled?: boolean; tone?: 'default' | 'primary' | 'danger' }) {
  const base = 'inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 h-9 text-[12px] font-medium transition-colors select-none whitespace-nowrap disabled:opacity-40 ';
  const t =
    tone === 'primary'
      ? 'bg-sky-500/90 hover:bg-sky-400 text-[#03111f] font-semibold'
      : tone === 'danger'
        ? 'bg-rose-500/15 hover:bg-rose-500/30 text-rose-200 border border-rose-400/30'
        : active
          ? 'bg-sky-400/20 text-sky-100 border border-sky-300/50'
          : 'bg-white/5 hover:bg-white/10 text-slate-200 border border-white/10';
  return (
    <button type="button" title={title} disabled={disabled} onClick={onClick} className={base + t + ' ' + className}>
      {children}
    </button>
  );
}

export function Seg<T extends string | number>({ value, options, onChange, className = '' }: { value: T; options: { v: T; label: string }[]; onChange: (v: T) => void; className?: string }) {
  return (
    <div className={'flex rounded-lg bg-white/5 border border-white/10 p-0.5 ' + className}>
      {options.map((o) => (
        <button
          key={String(o.v)}
          type="button"
          onClick={() => onChange(o.v)}
          className={'flex-1 px-2 h-8 rounded-md text-[11.5px] font-medium transition-colors whitespace-nowrap ' + (o.v === value ? 'bg-sky-400/25 text-sky-100 shadow-inner' : 'text-slate-400 hover:text-slate-200')}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ label, on, onChange, hint }: { label: string; on: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <button type="button" title={hint} onClick={() => onChange(!on)} className={'flex items-center gap-2 h-8 px-2.5 rounded-full text-[11.5px] border whitespace-nowrap transition-colors ' + (on ? 'bg-sky-400/20 border-sky-300/50 text-sky-100' : 'bg-white/5 border-white/10 text-slate-400')}>
      <span className={'w-1.5 h-1.5 rounded-full ' + (on ? 'bg-sky-300 shadow-[0_0_6px_#7dd3fc]' : 'bg-slate-600')} />
      {label}
    </button>
  );
}

export function Slider({ label, value, min, max, step = 0.01, onChange, fmt }: { label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; fmt: (v: number) => string }) {
  return (
    <label className="block">
      <div className="flex justify-between text-[11px] text-slate-400 mb-1.5">
        <span>{label}</span>
        <span className="mono text-sky-200">{fmt(value)}</span>
      </div>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(parseFloat(e.target.value))} />
    </label>
  );
}

export function Row({ k, v, accent }: { k: string; v: ReactNode; accent?: boolean }) {
  return (
    <div className="flex justify-between gap-3 py-[5px] border-b border-white/5 text-[12px]">
      <span className="text-slate-400 shrink-0">{k}</span>
      <span className={'mono text-right break-words min-w-0 ' + (accent ? 'text-amber-200' : 'text-slate-100')}>{v}</span>
    </div>
  );
}

export function Section({ title, children, note }: { title: string; children: ReactNode; note?: string }) {
  return (
    <div className="mb-4">
      <div className="text-[10px] tracking-[0.18em] uppercase text-sky-300/80 mb-1.5 font-semibold">{title}</div>
      {children}
      {note && <div className="text-[10.5px] leading-snug text-slate-500 mt-1.5">{note}</div>}
    </div>
  );
}

export function Field({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={'block ' + className}>
      <div className="text-[10.5px] text-slate-400 mb-1">{label}</div>
      {children}
    </label>
  );
}

export const inputCls = 'w-full h-9 rounded-lg bg-[#0a1430] border border-white/10 focus:border-sky-400/70 outline-none px-2.5 text-[12.5px] text-slate-100 mono';
