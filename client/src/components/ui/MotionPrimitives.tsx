import React, { useEffect, useState } from 'react';

interface TiltCardProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
  maxTilt?: number;
  className?: string;
}

export const TiltCard: React.FC<TiltCardProps> = ({
  children,
  className = '',
  ...rest
}) => {
  return (
    <div
      className={`sh-card-3d rounded-2xl bg-white dark:bg-[#11203A] border border-[#E2E8F5] dark:border-[#1E3459] shadow-card ${className}`}
      {...rest}
    >
      {children}
    </div>
  );
};

interface AnimatedCounterProps {
  value: number;
  durationMs?: number;
  prefix?: string;
  suffix?: string;
  decimals?: number;
}

export const AnimatedCounter: React.FC<AnimatedCounterProps> = ({
  value,
  durationMs = 550,
  prefix = '',
  suffix = '',
  decimals = 0
}) => {
  const [display, setDisplay] = useState<number>(value);

  useEffect(() => {
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setDisplay(value);
      return;
    }
    let start: number | null = null;
    const rafIdRef = { id: 0 };

    const step = (ts: number) => {
      if (start === null) start = ts;
      const progress = Math.min(1, (ts - start) / durationMs);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplay(value * eased);
      if (progress < 1) {
        rafIdRef.id = requestAnimationFrame(step);
      }
    };
    rafIdRef.id = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafIdRef.id);
  }, [value, durationMs]);

  return (
    <span>
      {prefix}
      {display.toLocaleString(undefined, {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
      })}
      {suffix}
    </span>
  );
};

interface ProgressRingProps {
  progress: number;
  size?: number;
  strokeWidth?: number;
  label?: string;
  sublabel?: string;
}

export const ProgressRing: React.FC<ProgressRingProps> = ({
  progress,
  size = 92,
  strokeWidth = 8,
  label,
  sublabel
}) => {
  const clamped = Math.max(0, Math.min(100, progress));
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (clamped / 100) * circumference;

  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          className="text-[#E5EEFF] dark:text-[#1E3459]"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="#0878F9"
          strokeWidth={strokeWidth}
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          strokeLinecap="round"
          style={{ transition: 'stroke-dashoffset 0.6s cubic-bezier(0.22, 1, 0.36, 1)' }}
        />
      </svg>
      {(label || sublabel) && (
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center leading-tight">
          {label && <span className="text-base font-black text-[#101C32] dark:text-white">{label}</span>}
          {sublabel && <span className="text-[10px] font-semibold text-[#5B6B82] dark:text-[#94A6C2]">{sublabel}</span>}
        </div>
      )}
    </div>
  );
};

export const SkeletonCard: React.FC<{ className?: string }> = ({ className = 'h-28' }) => (
  <div
    className={`animate-pulse rounded-2xl bg-[#E5EEFF]/70 dark:bg-[#11203A] border border-[#E2E8F5] dark:border-[#1E3459] ${className}`}
  />
);
