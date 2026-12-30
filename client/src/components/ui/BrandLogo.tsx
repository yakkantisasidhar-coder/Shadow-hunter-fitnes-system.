import React, { useState } from 'react';

interface BrandLogoProps {
  size?: number;
  variant?: 'default' | 'inverted';
  className?: string;
}

/**
 * Geometric Shadow Hunter "A + Barbell" emblem matching the White & Electric Blue identity.
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = 40,
  variant = 'default',
  className = ''
}) => {
  const strokePrimary = variant === 'inverted' ? '#FFFFFF' : '#10294D';
  const strokeAccent = variant === 'inverted' ? '#559BFF' : '#0878F9';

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
      {/* Barbell bar & plates */}
      <rect x="6" y="29" width="52" height="5" rx="2.5" fill={strokeAccent} />
      <rect x="8" y="21" width="5" height="21" rx="2" fill={strokePrimary} />
      <rect x="14" y="24" width="3.5" height="15" rx="1.5" fill={strokeAccent} />
      <rect x="51" y="21" width="5" height="21" rx="2" fill={strokePrimary} />
      <rect x="46.5" y="24" width="3.5" height="15" rx="1.5" fill={strokeAccent} />

      {/* Geometric peak A frame */}
      <path
        d="M32 10L16 52H23.5L32 28.5L40.5 52H48L32 10Z"
        fill={strokePrimary}
      />
      <path
        d="M32 22L27 36H37L32 22Z"
        fill={strokeAccent}
      />
    </svg>
  );
};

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
