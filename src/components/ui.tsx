import type { ReactNode } from 'react';
import { AlertCircle, CheckCircle2, Clock } from 'lucide-react';
import type { CustomerDueStatus } from '../utils/analytics';

export function RollingNumber({
  value,
  className = '',
  ariaLabel,
}: {
  value: string;
  className?: string;
  ariaLabel?: string;
}) {
  return (
    <span
      className={`inline-flex items-baseline tabular-nums ${className}`}
      aria-label={ariaLabel ?? value}
    >
      {ariaLabel && <span className="sr-only">{ariaLabel}</span>}
      {value.split('').map((ch, idx) => {
        const isDigit = ch >= '0' && ch <= '9';
        if (!isDigit) {
          return (
            <span key={`sep-${idx}`} aria-hidden="true">
              {ch}
            </span>
          );
        }
        const n = Number(ch);
        return (
          <span
            key={`pos-${idx}`}
            aria-hidden="true"
            className="relative inline-block h-[1.15em] w-[0.62em] overflow-hidden align-baseline"
          >
            <span
              className="dd-digit absolute top-0 left-0 flex w-full flex-col leading-[1.15em]"
              style={{ transform: `translateY(${-n * 10}%)` }}
            >
              {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
                <span key={d} className="block h-[1.15em] text-center">
                  {d}
                </span>
              ))}
            </span>
          </span>
        );
      })}
    </span>
  );
}

export function DueStatusBadge({
  status,
  days,
}: {
  status: CustomerDueStatus;
  days?: number;
}) {
  if (status === 'overdue') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-[11px] font-semibold text-red-700">
        <AlertCircle className="h-3 w-3 shrink-0" />
        Overdue{typeof days === 'number' && days > 0 ? ` · ${days}d` : ''}
      </span>
    );
  }
  if (status === 'pending') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
        <Clock className="h-3 w-3 shrink-0" />
        Pending
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
      <CheckCircle2 className="h-3 w-3 shrink-0" />
      Settled
    </span>
  );
}

export function SectionCard({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={`dd-card ${className}`}>{children}</div>;
}
