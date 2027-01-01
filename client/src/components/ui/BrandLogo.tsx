import React, { useState } from 'react';

interface BrandLogoProps {
  size?: number;
  variant?: 'default' | 'inverted';
  className?: string;
}

/**
 * Redesigned Shadow Hunter geometric SH monogram emblem.
 * Midnight Navy shield, Metallic Silver S, Electric Blue H, and subtle Champagne Gold apex.
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = 40,
  variant = 'default',
  className = ''
}) => {
  const silver = variant === 'inverted' ? '#FFFFFF' : '#D5D2CE';
  const bronze = variant === 'inverted' ? '#D6B15E' : '#C47A45';
  const gold = '#D6B15E';

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {/* Symmetrical Geometric Shield */}
      <path
        d="M32 5L53 13.5V31C53 44.5 43.5 53.5 32 59C20.5 53.5 11 44.5 11 31V13.5L32 5Z"
        stroke={gold}
        strokeOpacity="0.65"
        strokeWidth="2.1"
        fill="#202124"
      />
      {/* Champagne Gold Apex Diamond */}
      <polygon points="32,9.5 35.5,14 32,16.5 28.5,14" fill={gold} />
      {/* Geometric 'S' */}
      <path
        d="M29 21.5H20.5L17.5 26.5L26 32L29 34.5L25.5 40.5H17.5"
        stroke={silver}
        strokeWidth="3.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Geometric 'H' */}
      <path
        d="M34.5 21.5V41.5M46.5 21.5V41.5M34.5 31.5H46.5"
        stroke={bronze}
        strokeWidth="3.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Refined Gold Base Accent */}
      <line x1="21" y1="47.5" x2="43" y2="47.5" stroke={gold} strokeWidth="1.8" strokeLinecap="round" opacity="0.85" />
    </svg>
  );
};

export const BrandWordmark: React.FC<{ compact?: boolean; className?: string }> = ({
  compact = false,
  className = ''
}) => (
  <div className={`inline-flex items-center gap-2.5 ${className}`}>
    <BrandLogo size={compact ? 30 : 38} variant="inverted" />
    <div className="leading-tight">
      <span className="font-black tracking-[0.12em] text-sm text-[#E5EAF2] block whitespace-nowrap">
        SHADOW HUNTER
      </span>
      <span className="text-[9px] font-bold uppercase tracking-[0.26em] text-[#D6B15E] block whitespace-nowrap">
        Fitness System
      </span>
    </div>
  </div>
);

interface FitnessImageProps {
  src: string;
  alt: string;
  className?: string;
  fallbackSrc?: string;
}

const DEFAULT_FALLBACK =
  'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?auto=format&fit=crop&w=900&q=80';

export const FitnessImage: React.FC<FitnessImageProps> = ({
  src,
  alt,
  className = '',
  fallbackSrc = DEFAULT_FALLBACK
}) => {
  const [currentSrc, setCurrentSrc] = useState(src || fallbackSrc);

  return (
    <img
      src={currentSrc}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => {
        if (currentSrc !== fallbackSrc) setCurrentSrc(fallbackSrc);
      }}
      className={className}
    />
  );
};

export const FITNESS_PHOTOS = {
  heroAthlete:
    'https://images.unsplash.com/photo-1583454110551-21f2fa2afe61?auto=format&fit=crop&w=1000&q=80',
  authBackdrop:
    'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?auto=format&fit=crop&w=1200&q=80',
  gymInterior:
    'https://images.unsplash.com/photo-1540497077202-7c8a3999166f?auto=format&fit=crop&w=1200&q=80',
  trainerCoach:
    'https://images.unsplash.com/photo-1571019613454-1cb2f99b2d8b?auto=format&fit=crop&w=1200&q=80',
  strengthBarbell:
    'https://images.unsplash.com/photo-1526506118085-60ce8714f8c5?auto=format&fit=crop&w=1000&q=80',
  runningTrack:
    'https://images.unsplash.com/photo-1461896836934-ffe607ba8211?auto=format&fit=crop&w=1000&q=80',
  chest:
    'https://images.unsplash.com/photo-1571019614242-c5c5dee9f50b?auto=format&fit=crop&w=600&q=80',
  back:
    'https://images.unsplash.com/photo-1605296867304-46d5465a13f1?auto=format&fit=crop&w=600&q=80',
  legs:
    'https://images.unsplash.com/photo-1574680096145-d05b474e2155?auto=format&fit=crop&w=600&q=80',
  cardio:
    'https://images.unsplash.com/photo-1517836357463-d25dfeac3438?auto=format&fit=crop&w=600&q=80',
  defaultAvatar:
    'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=200&q=80'
};
