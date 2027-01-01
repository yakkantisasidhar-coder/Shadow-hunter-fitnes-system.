import React from 'react';

interface GlassSectionHeaderProps {
  title: string;
  subtitle?: string;
  eyebrow?: string;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
  variant?: 'admin' | 'gym' | 'trainer' | 'member' | 'individual';
  className?: string;
}

const VARIANT_CLASS: Record<NonNullable<GlassSectionHeaderProps['variant']>, string> = {
  admin: 'sh-hero-admin',
  gym: 'sh-hero-gym',
  trainer: 'sh-hero-trainer',
  member: 'sh-hero-member',
  individual: 'sh-hero-individual'
};

/**
 * Reusable premium glassmorphism hero/section header.
 * Keeps contrast high on both mobile and desktop viewports.
 */
export const GlassSectionHeader: React.FC<GlassSectionHeaderProps> = ({
  title,
  subtitle,
  eyebrow,
  badge,
  actions,
  variant = 'individual',
  className = ''
}) => (
  <div className={`sh-hero-glass ${VARIANT_CLASS[variant]} rounded-[24px] p-4 sm:p-5 md:p-6 text-white ${className}`}>
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 top-0 h-[1px]"
      style={{
        background:
          'linear-gradient(90deg, transparent 0%, rgba(214,177,94,0.68) 45%, rgba(255,255,255,0.22) 75%, transparent 100%)'
      }}
    />
    <div className="relative z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div className="min-w-0">
        {(eyebrow || badge) && (
          <div className="flex flex-wrap items-center gap-2 mb-1.5">
            {eyebrow && (
              <span className="font-ui text-[10px] font-bold uppercase tracking-[0.16em] text-[#D6B15E]">
                {eyebrow}
              </span>
            )}
            {badge}
          </div>
        )}
        <h2 className="sh-section-title sm:text-[26px] font-bold sh-title-metallic leading-tight">
          {title}
        </h2>
        {subtitle && (
          <p className="text-xs sm:text-[13px] text-[#D5D2CE] mt-1 leading-relaxed max-w-2xl">
            {subtitle}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
    </div>
  </div>
);
