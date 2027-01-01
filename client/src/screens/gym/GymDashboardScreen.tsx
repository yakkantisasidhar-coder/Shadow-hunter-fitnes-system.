import React, { useEffect, useState } from 'react';
import { Building2, Users, Trophy, Bell, UserCheck, Key, CheckCircle2, ArrowRight } from 'lucide-react';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { Gym, GymTrainer, GymAnnouncement, GymCompetition } from '../../types';
import { RoleBadge, resolveVerifiedBadgeRole } from '../../components/common/RoleBadge';
import { FITNESS_PHOTOS, FitnessImage } from '../../components/ui/BrandLogo';

interface GymDashboardScreenProps {
  onNavigate: (screen: string) => void;
}

export const GymDashboardScreen: React.FC<GymDashboardScreenProps> = ({ onNavigate }) => {
  const { user, refreshUser } = useAuth();
  const [gymData, setGymData] = useState<{
    gym: Gym;
    trainers: GymTrainer[];
    announcements: GymAnnouncement[];
    competitions: GymCompetition[];
  } | null>(null);

  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [joinStatus, setJoinStatus] = useState('');
  const [loading, setLoading] = useState(true);

  const fetchGym = async () => {
    try {
      const gymId = user?.gymId || Object.values(user?.gymAccess || {}).find(g => g.status === 'active')?.gymId || '';
      const res = await api.getGymDetails(gymId);
      setGymData(res);
    } catch (err) {
      console.error('Failed to load gym details:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchGym();
  }, [user]);

  const handleJoinGym = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinCodeInput.trim()) return;

    try {
      const res = await api.joinGymByCode(joinCodeInput.trim());
      setJoinStatus(res.message);
      setJoinCodeInput('');
      await refreshUser();
      fetchGym();
    } catch (err: any) {
      setJoinStatus(`Error: ${err.message}`);
    }
  };

  const gym = gymData?.gym;
  const isApprovedMember = user?.gymStatus === 'approved';

  return (
    <div className="space-y-6">
      {/* Gym Banner — Copper & Emerald on Dark Chocolate/Graphite with Gym Interior Photography */}
      <div
        className="relative overflow-hidden rounded-2xl p-5 md:p-7 text-white border border-[#C47A45]/30 bg-[#202124]"
      >
        <FitnessImage
          src={FITNESS_PHOTOS.gymInterior}
          alt={gym?.name || 'Commercial gym interior'}
          className="absolute right-0 top-0 h-full w-3/5 sm:w-1/2 object-cover opacity-30 sm:opacity-38"
        />
        <div
          className="absolute inset-0"
          style={{
            background:
              'linear-gradient(95deg, #202124 0%, rgba(56,40,32,0.92) 52%, rgba(22,48,41,0.58) 100%)'
          }}
        />
        <div className="relative z-10 flex flex-col md:flex-row justify-between md:items-center gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <div className="inline-flex items-center space-x-2 px-2.5 py-1 rounded-md bg-[#C47A45]/18 border border-[#C47A45]/35 text-[10px] font-bold uppercase tracking-wider text-[#F4D9B0]">
                <Building2 size={12} className="text-[#C47A45]" />
                <span>{gym?.partnershipTier === 'premium_collaboration' ? 'PREMIUM COLLABORATION PARTNER' : 'AFFILIATED FACILITY'}</span>
              </div>
              <RoleBadge role={resolveVerifiedBadgeRole(user)} size="sm" />
            </div>
            <h2 className="sh-page-title text-white">
              {gym?.name || 'My Gym Facility'}
            </h2>
            <p className="text-xs text-[#D5D2CE] mt-1">
              {gym?.address}, {gym?.city} &bull; Join Code: <strong className="sh-id text-[#16A878]">{gym?.joinCode}</strong>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => onNavigate('gym-community')}
              className="px-4 py-2 rounded-lg bg-[#202124]/70 hover:bg-[#2B2E33] border border-white/15 text-white font-semibold text-xs transition-colors whitespace-nowrap"
            >
              Member & Trainer Chat
            </button>
            {resolveVerifiedBadgeRole(user) === 'gym_owner' || resolveVerifiedBadgeRole(user) === 'super_admin' ? (
              <button
                onClick={() => onNavigate('gym-manage')}
                className="px-4 py-2 rounded-lg bg-[#C47A45] text-white font-bold text-xs hover:bg-[#D18751] transition-colors whitespace-nowrap"
              >
                Owner Portal
              </button>
            ) : (
              <span className={`px-3.5 py-2 rounded-lg text-xs font-bold border ${
                isApprovedMember ? 'bg-[#16A878]/15 border-[#16A878]/35 text-[#5ED8AD]' : 'bg-[#D99B26]/15 border-[#D99B26]/35 text-[#F2C76B]'
              }`}>
                {isApprovedMember ? 'Verified Gym Member' : 'Application Pending'}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Join Code Module if not connected or pending */}
      {(!user?.gymId || user.gymStatus !== 'approved') && (
        <div className="p-6 rounded-3xl bg-white dark:bg-[#202124] border border-surface-borderLight dark:border-[#34383E] shadow-sm space-y-3">
          <div className="flex items-center space-x-2">
            <Key size={18} className="text-primary" />
            <h3 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
              Connect to Your Commercial Gym
            </h3>
          </div>
          <p className="text-xs text-surface-mutedLight dark:text-[#9A9590]">
            Enter the unique 6-character gym collaboration joining code provided by your front desk to link your membership and unlock the 50% subscription discount.
          </p>

          <form onSubmit={handleJoinGym} className="flex gap-2 max-w-md">
            <input
              type="text"
              value={joinCodeInput}
              onChange={(e) => setJoinCodeInput(e.target.value)}
              placeholder="e.g. APEX50"
              className="flex-1 px-4 py-2 rounded-xl bg-surface-light dark:bg-[#26292E] border border-surface-borderLight dark:border-[#34383E] text-xs font-bold uppercase"
              required
            />
            <button
              type="submit"
              className="px-5 py-2 rounded-xl gradient-btn-primary text-white text-xs font-bold"
            >
              Submit Code
            </button>
          </form>

          {joinStatus && (
            <p className="text-xs font-bold text-primary dark:text-primary-light">{joinStatus}</p>
          )}
        </div>
      )}

      {/* Announcements & Facility Trainers */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Gym Announcements */}
        <div className="p-6 rounded-3xl bg-white dark:bg-[#202124] border border-surface-borderLight dark:border-[#34383E] shadow-sm space-y-4">
          <div className="flex justify-between items-center">
            <div className="flex items-center space-x-2">
              <Bell size={18} className="text-primary" />
              <h3 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
                Official Gym Announcements
              </h3>
            </div>
            <span className="text-[10px] font-bold text-surface-mutedLight dark:text-[#9A9590]">
              Verified Broadcasts
            </span>
          </div>

          <div className="space-y-3">
            {gymData?.announcements?.map((ann) => (
              <div
                key={ann.id}
                className="p-4 rounded-2xl bg-surface-light dark:bg-[#26292E] border border-surface-borderLight dark:border-[#34383E] space-y-1.5"
              >
                <div className="flex justify-between items-center">
                  <h4 className="text-xs font-black text-textPrimary-light dark:text-textPrimary-dark">
                    {ann.title}
                  </h4>
                  {ann.priority === 'high' && (
                    <span className="px-2 py-0.5 rounded text-[9px] font-bold bg-amber-500/10 text-amber-500">
                      Important
                    </span>
                  )}
                </div>
                <p className="text-xs text-surface-mutedLight dark:text-[#9A9590] leading-relaxed">
                  {ann.content}
                </p>
                <span className="text-[10px] text-surface-mutedLight dark:text-[#9A9590] block pt-1">
                  Posted by {ann.author} &bull; {new Date(ann.createdAt).toLocaleDateString()}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Certified Trainers */}
        <div className="p-6 rounded-3xl bg-white dark:bg-[#202124] border border-surface-borderLight dark:border-[#34383E] shadow-sm space-y-4">
          <div className="flex justify-between items-center">
            <div className="flex items-center space-x-2">
              <UserCheck size={18} className="text-primary" />
              <h3 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
                Facility Coaching Staff
              </h3>
            </div>
            <span className="text-[10px] font-bold text-surface-mutedLight dark:text-[#9A9590]">
              {gymData?.trainers?.length || 0} Trainers
            </span>
          </div>

          <div className="space-y-3">
            {gymData?.trainers?.map((trainer) => (
              <div
                key={trainer.id}
                className="p-4 rounded-2xl bg-surface-light dark:bg-[#26292E] border border-surface-borderLight dark:border-[#34383E] flex items-center justify-between"
              >
                <div>
                  <h4 className="text-xs font-black text-textPrimary-light dark:text-textPrimary-dark">
                    Coach {trainer.name}
                  </h4>
                  <span className="text-[11px] font-bold text-primary dark:text-primary-light block">
                    {trainer.specialty}
                  </span>
                  <p className="text-[10px] text-surface-mutedLight dark:text-[#9A9590] mt-0.5 line-clamp-1">
                    {trainer.bio}
                  </p>
                </div>
                <span className="text-[10px] font-bold px-2 py-1 rounded-lg bg-surface-borderLight dark:bg-surface-borderDark text-surface-mutedLight dark:text-[#9A9590] whitespace-nowrap">
                  {trainer.experienceYears} Yrs Exp
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Facilities Strip */}
      <div className="p-6 rounded-3xl bg-white dark:bg-[#202124] border border-surface-borderLight dark:border-[#34383E] shadow-sm">
        <h4 className="text-xs font-black uppercase tracking-wider text-surface-mutedLight dark:text-[#9A9590] mb-3">
          Available Facility Amenities
        </h4>
        <div className="flex flex-wrap gap-2">
          {gym?.facilities?.map((fac, idx) => (
            <span
              key={idx}
              className="px-3 py-1.5 rounded-xl bg-surface-light dark:bg-[#26292E] border border-surface-borderLight dark:border-[#34383E] text-xs font-semibold text-textPrimary-light dark:text-textPrimary-dark"
            >
              &bull; {fac}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
};
