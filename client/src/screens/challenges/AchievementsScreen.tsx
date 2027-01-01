import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CheckCircle2, Lock, Sparkles, Star, X } from 'lucide-react';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { AchievementBadge } from '../../types';
import { GlassSectionHeader } from '../../components/ui/GlassSectionHeader';
import { LuxuryBadgeEmblem, inferBadgeMeta } from '../../components/badges/LuxuryBadgeEmblem';

interface AchievementsScreenProps {
  onNavigate: (screen: string) => void;
}

const MAX_FEATURED = 4;

export const AchievementsScreen: React.FC<AchievementsScreenProps> = ({ onNavigate }) => {
  const { user } = useAuth();
  const [achievements, setAchievements] = useState<AchievementBadge[]>([]);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState<string>('All');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [activeBadge, setActiveBadge] = useState<AchievementBadge | null>(null);

  const storageKey = `sh_featured_badges_${user?.id || 'guest'}`;

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
      if (Array.isArray(saved)) setSelectedIds(saved.slice(0, MAX_FEATURED));
    } catch {
      setSelectedIds([]);
    }
  }, [storageKey]);

  useEffect(() => {
    const fetchAchievements = async () => {
      try {
        const res = await api.getAchievements();
        setAchievements(res.achievements || []);
      } catch (err) {
        console.error('Failed to load achievements:', err);
      } finally {
        setLoading(false);
      }
    };
    fetchAchievements();
  }, []);

  const toggleFeatured = (badgeId: string) => {
    setSelectedIds((prev) => {
      let next: string[];
      if (prev.includes(badgeId)) {
        next = prev.filter((id) => id !== badgeId);
      } else {
        if (prev.length >= MAX_FEATURED) return prev;
        next = [...prev, badgeId];
      }
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  };

  const enriched = useMemo(
    () =>
      achievements.map((b) => ({
        ...b,
        meta: inferBadgeMeta(b)
      })),
    [achievements]
  );

  const categories = useMemo(
    () => ['All', ...Array.from(new Set(enriched.map((b) => b.meta.category)))],
    [enriched]
  );

  const visible = useMemo(
    () => (category === 'All' ? enriched : enriched.filter((b) => b.meta.category === category)),
    [enriched, category]
  );

  const unlockedCount = achievements.filter((a) => a.isUnlocked).length;

  return (
    <div className="space-y-5">
      <GlassSectionHeader
        eyebrow="Prestige Collection"
        title="Achievements & Luxury Badges"
        subtitle="Real-world honors unlocked strictly from verified training, hydration, and consistency data. Select up to 4 badges to feature on your profile."
        variant="individual"
        badge={
          <span className="px-2.5 py-0.5 rounded-full bg-[#D6B15E]/15 border border-[#D6B15E]/35 text-[#D6B15E] text-[10px] font-bold">
            {unlockedCount} / {achievements.length} Unlocked
          </span>
        }
        actions={
          <button
            type="button"
            onClick={() => onNavigate('challenges')}
            className="flex items-center space-x-1.5 px-3.5 py-2 rounded-[14px] border border-white/15 bg-white/10 text-xs font-semibold text-white hover:bg-white/15 transition-colors"
          >
            <ArrowLeft size={14} />
            <span>Challenges</span>
          </button>
        }
      />

      {/* Selected Featured Showcase Strip */}
      <div className="sh-exec-panel rounded-[20px] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <p className="font-ui text-[10px] font-bold uppercase tracking-[0.14em] text-[#A66B3F] dark:text-[#D6B15E] flex items-center gap-1.5">
            <Star size={12} />
            <span>Featured on Profile ({selectedIds.length}/{MAX_FEATURED})</span>
          </p>
          <p className="text-xs text-[#77736E] dark:text-[#9A9590] mt-0.5">
            Tap any unlocked badge below to inspect it or toggle it in your profile showcase.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {selectedIds.length === 0 ? (
            <span className="text-[11px] font-medium text-[#77736E] dark:text-[#9A9590]">
              No badges selected yet
            </span>
          ) : (
            selectedIds.map((id) => {
              const found = enriched.find((b) => b.id === id);
              if (!found) return null;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveBadge(found)}
                  title={found.title}
                  className="sh-press"
                >
                  <LuxuryBadgeEmblem
                    shape={found.meta.shape}
                    finish={found.meta.finish}
                    iconName={found.icon}
                    isUnlocked={found.isUnlocked}
                    size={42}
                  />
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Category Filter Pills */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {categories.map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setCategory(cat)}
            className={`px-3.5 py-1.5 rounded-[12px] text-xs font-semibold whitespace-nowrap transition-colors border ${
              category === cat
                ? 'bg-[#202124] text-[#D6B15E] border-[#D6B15E]/50'
                : 'bg-[#FFFEFC] dark:bg-[#202124] text-[#77736E] dark:text-[#9A9590] border-[#E3DDD4] dark:border-[#34383E] hover:border-[#D6B15E]/40'
            }`}
          >
            {cat}
          </button>
        ))}
      </div>

      {/* Badges Grid */}
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="h-52 rounded-[20px] sh-skeleton" />
          <div className="h-52 rounded-[20px] sh-skeleton" />
          <div className="h-52 rounded-[20px] sh-skeleton" />
          <div className="h-52 rounded-[20px] sh-skeleton" />
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {visible.map((badge) => {
            const isFeatured = selectedIds.includes(badge.id);
            return (
              <div
                key={badge.id}
                onClick={() => setActiveBadge(badge)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') setActiveBadge(badge);
                }}
                className={`sh-exec-panel sh-press rounded-[20px] p-5 flex flex-col justify-between cursor-pointer transition-colors ${
                  badge.isUnlocked
                    ? isFeatured
                      ? 'border-[#D6B15E]/70'
                      : 'hover:border-[#D6B15E]/45'
                    : 'opacity-70 border-dashed'
                }`}
              >
                <div>
                  <div className="flex justify-between items-start gap-2 mb-4">
                    <LuxuryBadgeEmblem
                      shape={badge.meta.shape}
                      finish={badge.meta.finish}
                      iconName={badge.icon}
                      isUnlocked={badge.isUnlocked}
                      size={58}
                    />
                    <div className="flex flex-col items-end gap-1">
                      <span className="text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#ECE9E3] dark:bg-[#2A2D32] text-[#77736E] dark:text-[#B5B0AA]">
                        {badge.meta.category}
                      </span>
                      {badge.isUnlocked ? (
                        <CheckCircle2 size={15} className="text-[#16A878]" />
                      ) : (
                        <Lock size={14} className="text-[#77736E]" />
                      )}
                    </div>
                  </div>

                  <h4 className="font-heading text-sm font-bold text-[#202124] dark:text-white">
                    {badge.title}
                  </h4>
                  <p className="text-xs text-[#77736E] dark:text-[#9A9590] mt-1 leading-relaxed">
                    {badge.description}
                  </p>
                </div>

                <div className="mt-4 pt-3 border-t border-[#E3DDD4] dark:border-[#2E3136] flex items-center justify-between gap-2 text-[10px] font-bold">
                  {badge.isUnlocked ? (
                    <>
                      <span className="text-[#16A878] truncate">
                        {badge.unlockedAt ? new Date(badge.unlockedAt).toLocaleDateString() : 'Unlocked'}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleFeatured(badge.id);
                        }}
                        className={`px-2.5 py-1 rounded-[10px] transition-colors shrink-0 ${
                          isFeatured
                            ? 'bg-[#D6B15E] text-[#151719]'
                            : 'bg-[#ECE9E3] dark:bg-[#2A2D32] text-[#202124] dark:text-[#D6B15E] hover:bg-[#D6B15E]/25'
                        }`}
                      >
                        {isFeatured ? 'Featured ★' : 'Feature'}
                      </button>
                    </>
                  ) : (
                    <span className="text-[#77736E] dark:text-[#9A9590]">
                      Locked &bull; Keep training
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Premium Badge Detail / Unlock Modal */}
      {activeBadge && (() => {
        const meta = inferBadgeMeta(activeBadge);
        const isFeatured = selectedIds.includes(activeBadge.id);
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4" onClick={() => setActiveBadge(null)}>
            <div
              className="sh-exec-panel w-full max-w-sm rounded-[24px] p-6 text-center space-y-4 animate-sh-scale"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex justify-end">
                <button
                  type="button"
                  aria-label="Close badge preview"
                  onClick={() => setActiveBadge(null)}
                  className="p-1.5 rounded-lg text-[#77736E] hover:bg-black/5 dark:hover:bg-white/10"
                >
                  <X size={16} />
                </button>
              </div>
              <div className="flex justify-center">
                <LuxuryBadgeEmblem
                  shape={meta.shape}
                  finish={meta.finish}
                  iconName={activeBadge.icon}
                  isUnlocked={activeBadge.isUnlocked}
                  size={104}
                />
              </div>
              <div>
                <p className="font-ui text-[10px] font-bold uppercase tracking-[0.18em] text-[#D6B15E] flex items-center justify-center gap-1">
                  <Sparkles size={11} />
                  <span>{activeBadge.isUnlocked ? 'Unlocked Honor' : 'Locked Badge'}</span>
                </p>
                <h3 className="font-heading text-xl font-bold text-[#202124] dark:text-white mt-1">
                  {activeBadge.title}
                </h3>
                <p className="text-xs text-[#77736E] dark:text-[#B5B0AA] mt-1.5 leading-relaxed">
                  {activeBadge.description}
                </p>
              </div>
              <div className="flex items-center justify-center gap-2 pt-2">
                {activeBadge.isUnlocked && (
                  <button
                    type="button"
                    onClick={() => toggleFeatured(activeBadge.id)}
                    className="sh-press px-4 py-2 rounded-[14px] bg-[#D6B15E] text-[#151719] text-xs font-bold"
                  >
                    {isFeatured ? 'Remove from Profile' : 'Display on Profile'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setActiveBadge(null)}
                  className="px-4 py-2 rounded-[14px] border border-[#E3DDD4] dark:border-[#34383E] text-xs font-semibold"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
