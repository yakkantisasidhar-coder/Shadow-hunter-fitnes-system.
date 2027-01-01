import React from 'react';
import { Award, Flame, Dumbbell, Zap, Trophy, Droplet, Footprints, Crown, Shield, Lock } from 'lucide-react';

export type BadgeShape = 'shield' | 'hexagon' | 'star' | 'medal' | 'crown' | 'diamond' | 'crest' | 'trophy';
export type BadgeFinish =
  | 'gold'
  | 'bronze'
  | 'silver'
  | 'emerald'
  | 'sapphire'
  | 'ruby'
  | 'amethyst'
  | 'titanium';

const FINISH_STYLES: Record<BadgeFinish, { from: string; to: string; stroke: string; glow: string; iconColor: string }> = {
  gold: { from: '#F5DF9F', to: '#A66B3F', stroke: '#D6B15E', glow: 'rgba(214,177,94,0.35)', iconColor: '#151719' },
  bronze: { from: '#E2A774', to: '#7D4B28', stroke: '#C47A45', glow: 'rgba(196,122,69,0.32)', iconColor: '#FFFFFF' },
  silver: { from: '#F1F5F9', to: '#64748B', stroke: '#CBD5E1', glow: 'rgba(203,213,225,0.28)', iconColor: '#0F172A' },
  emerald: { from: '#34D399', to: '#047857', stroke: '#16A878', glow: 'rgba(22,168,120,0.32)', iconColor: '#FFFFFF' },
  sapphire: { from: '#60A5FA', to: '#1D4ED8', stroke: '#2787F5', glow: 'rgba(39,135,245,0.32)', iconColor: '#FFFFFF' },
  ruby: { from: '#FB7185', to: '#9F1239', stroke: '#E11D48', glow: 'rgba(225,29,72,0.30)', iconColor: '#FFFFFF' },
  amethyst: { from: '#C084FC', to: '#5B21B6', stroke: '#8055D9', glow: 'rgba(128,85,217,0.32)', iconColor: '#FFFFFF' },
  titanium: { from: '#475569', to: '#090A0C', stroke: '#94A3B8', glow: 'rgba(148,163,184,0.22)', iconColor: '#F5F2EC' }
};

function renderShapePath(shape: BadgeShape): string {
  switch (shape) {
    case 'shield':
      return 'M32 4 L56 12 V30 C56 45 45 55 32 60 C19 55 8 45 8 30 V12 Z';
    case 'hexagon':
      return 'M32 4 L56 18 V46 L32 60 L8 46 V18 Z';
    case 'diamond':
      return 'M32 4 L58 32 L32 60 L6 32 Z';
    case 'star':
      return 'M32 4 L39.5 22 L59 23.5 L44 36.5 L48.5 56 L32 45.5 L15.5 56 L20 36.5 L5 23.5 L24.5 22 Z';
    case 'crown':
      return 'M8 46 L12 18 L24 30 L32 12 L40 30 L52 18 L56 46 Q32 56 8 46 Z';
    case 'crest':
      return 'M14 8 H50 L56 26 C56 43 44 53 32 60 C20 53 8 43 8 26 Z';
    case 'medal':
    case 'trophy':
    default:
      return 'M32 6 A26 26 0 1 1 31.99 6 Z';
  }
}

export function inferBadgeMeta(badge: { id?: string; title?: string; icon?: string }): {
  shape: BadgeShape;
  finish: BadgeFinish;
  category: string;
} {
  const key = `${badge.id || ''} ${badge.title || ''} ${badge.icon || ''}`.toLowerCase();
  if (/water|hydrat/.test(key)) return { shape: 'diamond', finish: 'sapphire', category: 'Hydration' };
  if (/step|walk|run|cardio/.test(key)) return { shape: 'hexagon', finish: 'emerald', category: 'Steps' };
  if (/streak|day|consist/.test(key)) return { shape: 'star', finish: 'ruby', category: 'Consistency' };
  if (/strength|pr|record|lift|iron|heavy/.test(key)) return { shape: 'shield', finish: 'gold', category: 'Strength' };
  if (/100|365|master|champion|elite/.test(key)) return { shape: 'crown', finish: 'amethyst', category: 'Milestone' };
  if (/workout|train|session|first/.test(key)) return { shape: 'crest', finish: 'bronze', category: 'Workout' };
  return { shape: 'medal', finish: 'silver', category: 'Achievement' };
}

interface LuxuryBadgeEmblemProps {
  shape: BadgeShape;
  finish: BadgeFinish;
  iconName?: string;
  isUnlocked: boolean;
  size?: number;
  className?: string;
}

export const LuxuryBadgeEmblem: React.FC<LuxuryBadgeEmblemProps> = ({
  shape,
  finish,
  iconName,
  isUnlocked,
  size = 56,
  className = ''
}) => {
  const palette = FINISH_STYLES[finish] || FINISH_STYLES.gold;
  const gradId = `sh-badge-${shape}-${finish}-${isUnlocked ? 'on' : 'off'}`;
  const path = renderShapePath(shape);

  const Icon = (() => {
    switch ((iconName || '').toLowerCase()) {
      case 'flame': return Flame;
      case 'dumbbell': return Dumbbell;
      case 'zap': return Zap;
      case 'droplet': return Droplet;
      case 'footprints': return Footprints;
      case 'crown': return Crown;
      case 'shield': return Shield;
      case 'award': return Award;
      default: return Trophy;
    }
  })();

  return (
    <div
      className={`relative inline-flex items-center justify-center shrink-0 ${className}`}
      style={{
        width: size,
        height: size,
        filter: isUnlocked ? `drop-shadow(0 4px 10px ${palette.glow})` : 'none'
      }}
    >
      <svg viewBox="0 0 64 64" width={size} height={size} className="w-full h-full">
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={isUnlocked ? palette.from : '#2E3136'} />
            <stop offset="100%" stopColor={isUnlocked ? palette.to : '#151719'} />
          </linearGradient>
        </defs>
        <path
          d={path}
          fill={`url(#${gradId})`}
          stroke={isUnlocked ? palette.stroke : '#3F444B'}
          strokeWidth={isUnlocked ? 2.5 : 1.75}
          strokeLinejoin="round"
        />
        {isUnlocked && (
          <path
            d={path}
            fill="none"
            stroke="rgba(255,255,255,0.45)"
            strokeWidth="0.9"
            transform="translate(3.2, 3.2) scale(0.9)"
          />
        )}
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">
        {isUnlocked ? (
          <Icon size={Math.round(size * 0.36)} strokeWidth={2.2} style={{ color: palette.iconColor }} />
        ) : (
          <Lock size={Math.round(size * 0.3)} strokeWidth={2} className="text-[#77736E]" />
        )}
      </div>
    </div>
  );
};
