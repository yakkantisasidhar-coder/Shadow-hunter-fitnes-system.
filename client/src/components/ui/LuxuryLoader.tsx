import React from 'react';

export type LoaderVariant =
  | 'comet'
  | 'bounce'
  | 'count'
  | 'spin'
  | 'wave'
  | 'tide'
  | 'matrix'
  | 'infinity'
  | 'echo'
  | 'rings'
  | 'glide'
  | 'sand'
  | 'atom'
  | 'shift'
  | 'bloom'
  | 'tiles';

interface LuxuryLoaderProps {
  variant?: LoaderVariant;
  label?: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export const LuxuryLoader: React.FC<LuxuryLoaderProps> = ({
  variant = 'comet',
  label,
  size = 'md',
  className = ''
}) => {
  const dim = size === 'sm' ? 22 : size === 'lg' ? 48 : 34;

  const renderGraphic = () => {
    switch (variant) {
      case 'bounce':
      case 'count':
      case 'shift':
        return (
          <div className="flex items-center gap-1.5" style={{ height: dim }}>
            {[0, 1, 2].map((i) => (
              <span
                key={i}
                className="w-2.5 h-2.5 rounded-full bg-[#D6B15E]"
                style={{
                  animation: 'sh-ld-bounce 1.1s ease-in-out infinite',
                  animationDelay: `${i * 0.14}s`
                }}
              />
            ))}
          </div>
        );

      case 'wave':
      case 'tide':
        return (
          <div className="flex items-end gap-1" style={{ height: dim }}>
            {[0, 1, 2, 3, 4].map((i) => (
              <span
                key={i}
                className="w-1.5 h-full rounded-full bg-gradient-to-t from-[#A66B3F] to-[#D6B15E]"
                style={{
                  animation: 'sh-ld-wave 0.95s ease-in-out infinite',
                  animationDelay: `${i * 0.1}s`,
                  transformOrigin: 'center'
                }}
              />
            ))}
          </div>
        );

      case 'matrix':
      case 'tiles':
        return (
          <div className="grid grid-cols-3 gap-1" style={{ width: dim, height: dim }}>
            {Array.from({ length: 9 }).map((_, i) => (
              <span
                key={i}
                className="rounded-[3px] bg-[#D6B15E]"
                style={{
                  animation: 'sh-ld-pulse 1.2s ease-in-out infinite',
                  animationDelay: `${(i % 3) * 0.12 + Math.floor(i / 3) * 0.08}s`
                }}
              />
            ))}
          </div>
        );

      case 'echo':
      case 'rings':
      case 'bloom':
        return (
          <div className="relative flex items-center justify-center" style={{ width: dim, height: dim }}>
            <span
              className="absolute inset-0 rounded-full border-2 border-[#D6B15E]/60"
              style={{ animation: 'sh-ld-pulse 1.4s ease-in-out infinite' }}
            />
            <span
              className="absolute inset-1.5 rounded-full border border-[#A66B3F]/80"
              style={{ animation: 'sh-ld-pulse 1.4s ease-in-out 0.35s infinite' }}
            />
            <span className="w-2 h-2 rounded-full bg-[#D6B15E]" />
          </div>
        );

      case 'glide':
        return (
          <div className="w-28 h-1.5 rounded-full bg-white/10 overflow-hidden relative">
            <span
              className="absolute inset-y-0 left-0 w-1/2 rounded-full bg-gradient-to-r from-[#A66B3F] via-[#D6B15E] to-[#A66B3F]"
              style={{ animation: 'sh-ld-glide 1.2s ease-in-out infinite' }}
            />
          </div>
        );

      case 'sand':
        return (
          <div
            className="rounded-lg border-2 border-[#D6B15E]/70 flex items-center justify-center"
            style={{ width: dim, height: dim, animation: 'sh-ld-sand 1.8s ease-in-out infinite' }}
          >
            <span className="w-2 h-2 rounded-full bg-[#C47A45]" />
          </div>
        );

      case 'atom':
      case 'infinity':
        return (
          <div className="relative" style={{ width: dim, height: dim }}>
            <span
              className="absolute inset-0 rounded-full border-2 border-t-[#D6B15E] border-r-transparent border-b-[#A66B3F] border-l-transparent"
              style={{ animation: 'sh-ld-spin 1s linear infinite' }}
            />
            <span
              className="absolute inset-1.5 rounded-full border-2 border-t-transparent border-r-[#2787F5] border-b-transparent border-l-[#8055D9]"
              style={{ animation: 'sh-ld-spin 0.75s linear reverse infinite' }}
            />
          </div>
        );

      case 'comet':
      case 'spin':
      default:
        return (
          <span
            className="inline-block rounded-full border-2 border-[#D6B15E]/20 border-t-[#D6B15E]"
            style={{ width: dim, height: dim, animation: 'sh-ld-spin 0.85s linear infinite' }}
          />
        );
    }
  };

  return (
    <div role="status" aria-live="polite" className={`inline-flex flex-col items-center justify-center gap-2 ${className}`}>
      {renderGraphic()}
      {label && <span className="text-xs font-medium text-[#9A9590]">{label}</span>}
    </div>
  );
};
