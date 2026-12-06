import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'success';
type Size = 'sm' | 'md' | 'lg';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-duck-400 text-slate-900 hover:bg-duck-300 shadow-lg shadow-yellow-500/20 font-bold',
  secondary: 'bg-white/10 text-white hover:bg-white/20 ring-1 ring-white/15 font-semibold',
  ghost: 'bg-transparent text-white/80 hover:text-white hover:bg-white/10 font-semibold',
  danger: 'bg-rose-500/90 text-white hover:bg-rose-500 font-semibold',
  success: 'bg-emerald-500 text-white hover:bg-emerald-400 font-bold shadow-lg shadow-emerald-500/20',
};

const SIZES: Record<Size, string> = {
  sm: 'h-9 px-3.5 text-sm gap-1.5',
  md: 'h-11 px-5 text-base gap-2',
  lg: 'h-14 px-7 text-lg gap-2.5',
};

export function Button({
  variant = 'primary',
  size = 'md',
  className = '',
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size }) {
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center whitespace-nowrap rounded-full transition-all duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100 ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
    >
      {children}
    </button>
  );
}

export function Card({ className = '', children }: { className?: string; children: ReactNode }) {
  return <div className={`glass rounded-3xl shadow-2xl ${className}`}>{children}</div>;
}

export function Input({ className = '', ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`h-11 w-full select-text rounded-2xl bg-white/10 px-4 text-white placeholder-white/40 ring-1 ring-white/15 outline-none transition focus:bg-white/15 focus:ring-2 focus:ring-duck-400 ${className}`}
    />
  );
}

export function Textarea({ className = '', ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      spellCheck={false}
      className={`scroll-thin w-full select-text rounded-2xl bg-black/30 p-3 font-mono text-xs leading-relaxed text-emerald-100 ring-1 ring-white/15 outline-none transition focus:ring-2 focus:ring-duck-400 ${className}`}
    />
  );
}

export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'good' | 'bad' | 'gold'; children: ReactNode }) {
  const tones = {
    neutral: 'bg-white/15 text-white',
    good: 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40',
    bad: 'bg-rose-500/20 text-rose-200 ring-1 ring-rose-400/40',
    gold: 'bg-yellow-300/40 text-yellow-800 ring-1 ring-yellow-500/40',
  };
  return <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${tones[tone]}`}>{children}</span>;
}

export function Spinner({ className = '' }: { className?: string }) {
  return (
    <span
      className={`inline-block h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white ${className}`}
      aria-hidden
    />
  );
}

export function SectionTitle({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="mb-2 flex items-baseline justify-between gap-3">
      <h3 className="font-display text-base font-bold uppercase tracking-wide text-white/70">{children}</h3>
      {hint && <span className="text-xs text-white/50">{hint}</span>}
    </div>
  );
}
