import { useEffect, useState } from 'react';
import { Clock, Timer } from 'lucide-react';
import type { Timestamp } from 'firebase/firestore';
import { formatReservationCountdown } from '../utils/bloodCompatibility.ts';

interface ReservationCountdownBadgeProps {
  expiresAt?: Timestamp | null;
  variant: 'dashboard' | 'activity' | 'modal';
}

export function ReservationCountdownBadge({
  expiresAt,
  variant,
}: ReservationCountdownBadgeProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!expiresAt) return;
    const remaining = expiresAt.toMillis() - Date.now();
    if (remaining <= 0) return;

    const timer = window.setInterval(() => {
      const next = Date.now();
      setNowMs(next);
      if (expiresAt.toMillis() - next <= 0) {
        window.clearInterval(timer);
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [expiresAt]);

  const countdown = formatReservationCountdown(expiresAt, nowMs);

  if (variant === 'modal') {
    return (
      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#FFFBEB] dark:bg-[#241B0B] border border-[#FDE68A] dark:border-[#5C4114] text-xs font-mono-tabular font-semibold text-[#B45309] dark:text-[#FBBF24]">
        <Timer className="w-3.5 h-3.5" />
        <span>
          {countdown.expired ? '2-hour window expired' : `Hold expires in ${countdown.label}`}
        </span>
      </div>
    );
  }

  if (variant === 'activity') {
    return (
      <span
        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border font-semibold ${
          countdown.expired
            ? 'bg-[#F1F5F9] dark:bg-[#1B212A] border-[#CBD5E1] dark:border-[#2B3340] text-[#DC2626] dark:text-[#F87171]'
            : 'bg-[#FFFBEB] dark:bg-[#241B0B] border-[#FDE68A] dark:border-[#5C4114] text-[#B45309] dark:text-[#FBBF24]'
        }`}
      >
        <Timer className="w-3 h-3" />
        {countdown.expired ? 'Hold expired' : `${countdown.label} left`}
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-mono-tabular font-semibold ${
        countdown.expired
          ? 'bg-[#F1F5F9] dark:bg-[#1B212A] border-[#CBD5E1] dark:border-[#2B3340] text-[#DC2626] dark:text-[#F87171]'
          : 'bg-[#FFFBEB] dark:bg-[#241B0B] border-[#FDE68A] dark:border-[#5C4114] text-[#B45309] dark:text-[#FBBF24]'
      }`}
    >
      <Timer className="w-3 h-3" />
      {countdown.expired ? '2-hour window expired' : `${countdown.label} remaining`}
    </span>
  );
}

export function useReservationExpired(expiresAt?: Timestamp | null, enabled = true): boolean {
  const [expired, setExpired] = useState(() =>
    enabled && expiresAt ? expiresAt.toMillis() <= Date.now() : false
  );

  useEffect(() => {
    if (!enabled || !expiresAt) {
      setExpired(false);
      return;
    }
    const remaining = expiresAt.toMillis() - Date.now();
    if (remaining <= 0) {
      setExpired(true);
      return;
    }
    setExpired(false);
    const timeout = window.setTimeout(() => setExpired(true), remaining + 50);
    return () => window.clearTimeout(timeout);
  }, [expiresAt, enabled]);

  return expired;
}

export function ReservationStatusPill({ expiresAt }: { expiresAt?: Timestamp | null }) {
  const isExpired = useReservationExpired(expiresAt, true);
  return (
    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#D97706] border border-[#B45309] text-xs font-semibold text-white">
      <Clock className="w-3.5 h-3.5" />
      {isExpired ? 'Reservation Window Passed' : 'Reserved for Pickup'}
    </span>
  );
}
