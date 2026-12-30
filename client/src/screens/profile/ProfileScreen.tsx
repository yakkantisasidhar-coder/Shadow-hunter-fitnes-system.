import React, { useEffect, useState } from 'react';
import { User, Mail, Calendar, Scale, Ruler, MapPin, Award, Shield, LogOut, Edit3, Check, Copy, Building2, X, CheckCircle2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../services/api';
import { RoleBadge, resolveVerifiedBadgeRole } from '../../components/common/RoleBadge';

interface ProfileScreenProps {
  onNavigate: (screen: string, param?: string) => void;
}

export const ProfileScreen: React.FC<ProfileScreenProps> = ({ onNavigate }) => {
  const { user, logout, updateProfile, refreshUser } = useAuth();
  const [isEditing, setIsEditing] = useState(false);
  const [copiedShId, setCopiedShId] = useState(false);
  const [invitations, setInvitations] = useState<any[]>([]);
  const [inviteBusyId, setInviteBusyId] = useState<string | null>(null);
  const [inviteMsg, setInviteMsg] = useState<string | null>(null);

  useEffect(() => {
    api.getMyGymInvitations()
      .then((res) => setInvitations(res.invitations || []))
      .catch(() => {});
  }, [user?.id]);

  const handleRespondInvitation = async (invitationId: string, action: 'accept' | 'decline') => {
    setInviteBusyId(invitationId);
    setInviteMsg(null);
    try {
      await api.respondToGymInvitation(invitationId, action);
      setInvitations((prev) =>
        prev.map((inv) => (inv.id === invitationId ? { ...inv, status: action === 'accept' ? 'accepted' : 'declined' } : inv))
      );
      if (action === 'accept') {
        await refreshUser();
        setInviteMsg('Invitation accepted! Your gym membership is now active.');
      } else {
        setInviteMsg('Invitation declined.');
      }
    } catch (err: any) {
      setInviteMsg(err?.message || 'Unable to process invitation.');
    } finally {
      setInviteBusyId(null);
    }
  };
  const [fullName, setFullName] = useState(user?.fullName || '');
  const [age, setAge] = useState<number>(user?.age || 29);
  const [height, setHeight] = useState<number>(user?.height || 182);
  const [currentWeight, setCurrentWeight] = useState<number>(user?.currentWeight || 84);
  const [targetWeight, setTargetWeight] = useState<number>(user?.targetWeight || 80);
  const [saving, setSaving] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarMsg, setAvatarMsg] = useState<string | null>(null);

  const handleAvatarSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!/^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type)) {
      setAvatarMsg('Please select a PNG, JPEG, WebP, or GIF image.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setAvatarMsg('Image must be 2MB or smaller.');
      return;
    }
    setAvatarBusy(true);
    setAvatarMsg(null);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        await api.uploadProfileAvatar(String(reader.result || ''));
        await refreshUser();
        setAvatarMsg('Profile picture updated!');
      } catch (err: any) {
        setAvatarMsg(err?.message || 'Failed to upload profile picture.');
      } finally {
        setAvatarBusy(false);
      }
    };
    reader.onerror = () => {
      setAvatarMsg('Unable to read selected image file.');
      setAvatarBusy(false);
    };
    reader.readAsDataURL(file);
  };

  const handleRemoveAvatar = async () => {
    setAvatarBusy(true);
    setAvatarMsg(null);
    try {
      await api.removeProfileAvatar();
      await refreshUser();
      setAvatarMsg('Profile picture removed.');
    } catch (err: any) {
      setAvatarMsg(err?.message || 'Failed to remove profile picture.');
    } finally {
      setAvatarBusy(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await updateProfile({
        fullName,
        age,
        height,
        currentWeight,
        targetWeight
      });
      setIsEditing(false);
    } catch (err) {
      console.error('Error updating profile:', err);
    } finally {
      setSaving(false);
    }
  };

  const badgeRole = resolveVerifiedBadgeRole(user);

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      {/* Profile Card Header */}
      <div className={`p-6 md:p-8 rounded-3xl bg-white dark:bg-[#11203A] border shadow-sm flex flex-col md:flex-row items-center md:items-start justify-between gap-6 ${
        badgeRole === 'gym_owner'
          ? 'border-amber-400/50 shadow-[0_6px_28px_rgba(8,120,249,0.12),0_0_0_1px_rgba(251,191,36,0.2)]'
          : 'border-surface-borderLight dark:border-[#1E3459]'
      }`}>
        <div className="flex flex-col md:flex-row items-center space-y-4 md:space-y-0 md:space-x-5 text-center md:text-left">
          <div className="flex flex-col items-center space-y-2">
            <img
              src={user?.avatarUrl || 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=200&q=80'}
              alt="User profile"
              className="w-20 h-20 rounded-full object-cover ring-4 ring-primary/30 shadow-lg"
            />
            <div className="flex items-center space-x-1.5">
              <label className="cursor-pointer px-2.5 py-1 rounded-lg bg-primary/10 text-primary border border-primary/20 text-[10px] font-bold hover:bg-primary hover:text-white transition-colors">
                {avatarBusy ? 'Uploading...' : 'Upload Photo'}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={handleAvatarSelected}
                  disabled={avatarBusy}
                  className="hidden"
                />
              </label>
              {user?.avatarUrl && (
                <button
                  type="button"
                  onClick={handleRemoveAvatar}
                  disabled={avatarBusy}
                  className="px-2 py-1 rounded-lg bg-rose-500/10 text-rose-500 border border-rose-500/20 text-[10px] font-bold hover:bg-rose-500 hover:text-white transition-colors"
                >
                  Remove
                </button>
              )}
            </div>
            {avatarMsg && (
              <span className="text-[10px] font-bold text-primary max-w-[160px] text-center">
                {avatarMsg}
              </span>
            )}
          </div>
          <div>
            <div className="flex flex-wrap items-center justify-center md:justify-start gap-2 mb-1">
              <h2 className="text-xl font-black text-textPrimary-light dark:text-textPrimary-dark">
                {user?.fullName || 'Athlete'}
              </h2>
              <RoleBadge role={badgeRole} size="md" />
            </div>
            <p className="text-xs text-surface-mutedLight dark:text-[#94A6C2]">
              {user?.email}
            </p>
            {badgeRole === 'gym_owner' && user?.gymName && (
              <div className="mt-3 p-3 rounded-2xl bg-gradient-to-r from-[#F3F7FF] via-white to-amber-50/70 dark:from-[#10294D] dark:via-[#11203A] dark:to-amber-950/30 border border-amber-300/40 flex items-center gap-3 text-left">
                {user.gymLogoUrl ? (
                  <img
                    src={user.gymLogoUrl}
                    alt={user.gymName}
                    className="w-10 h-10 rounded-xl object-cover border border-amber-300/50 shrink-0"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-xl bg-[#0878F9]/15 text-[#0878F9] flex items-center justify-center shrink-0">
                    <Building2 size={18} />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-xs font-black text-[#101C32] dark:text-white truncate">
                      {user.gymName}
                    </span>
                    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
                      <CheckCircle2 size={10} />
                      <span>{user.gymVerificationStatus || user.gymStatus || 'Verified'}</span>
                    </span>
                  </div>
                  {user.gymLocation && (
                    <p className="text-[11px] text-surface-mutedLight dark:text-[#94A6C2] flex items-center gap-1 mt-0.5 truncate">
                      <MapPin size={11} className="shrink-0" />
                      <span className="truncate">{user.gymLocation}</span>
                    </p>
                  )}
                </div>
              </div>
            )}
            {user?.shId && (
              <div className="mt-2 inline-flex items-center space-x-2 px-3 py-1 rounded-xl bg-primary-hover/10 border border-primary-hover/25 text-xs font-bold text-primary-hover dark:text-primary">
                <Shield size={13} />
                <span>SH ID: {user.shId}</span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(user.shId!);
                    setCopiedShId(true);
                    setTimeout(() => setCopiedShId(false), 2000);
                  }}
                  className="p-1 rounded-md hover:bg-primary-hover/20 transition-colors"
                  title="Copy SH ID"
                >
                  {copiedShId ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                </button>
              </div>
            )}
            <div className="flex items-center justify-center md:justify-start space-x-3 mt-2 text-xs font-bold text-surface-mutedLight dark:text-[#94A6C2]">
              <span>Goal: {(user?.fitnessGoal || 'General Fitness').replace('_', ' ').toUpperCase()}</span>
              <span>&bull;</span>
              <span>{user?.workoutLocation === 'home' ? 'Home Athlete' : 'Gym Athlete'}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center space-x-2">
          <button
            onClick={() => onNavigate('public-member', user?.id || 'user-athlete-1')}
            className="px-4 py-2 rounded-xl bg-primary/10 text-primary border border-primary/20 text-xs font-bold hover:bg-primary hover:text-white transition-colors"
          >
            Preview Public Card
          </button>
          <button
            onClick={() => setIsEditing(!isEditing)}
            className="px-4 py-2 rounded-xl border border-surface-borderLight dark:border-[#1E3459] text-xs font-bold flex items-center space-x-1.5 hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
          >
            <Edit3 size={15} />
            <span>{isEditing ? 'Cancel Edit' : 'Edit Profile'}</span>
          </button>
          <button
            onClick={() => {
              logout();
              onNavigate('login');
            }}
            className="p-2 rounded-xl text-rose-500 hover:bg-rose-500/10 transition-colors"
            title="Secure Sign Out"
          >
            <LogOut size={18} />
          </button>
        </div>
      </div>

      {/* Edit Form or Stats View */}
      {isEditing ? (
        <form onSubmit={handleSave} className="p-6 rounded-3xl bg-white dark:bg-[#11203A] border border-surface-borderLight dark:border-[#1E3459] shadow-sm space-y-4">
          <h3 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
            Update Personal Biometrics
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold mb-1">Full Name</label>
              <input
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full px-4 py-2 rounded-xl bg-surface-light dark:bg-[#10294D] border border-surface-borderLight dark:border-[#1E3459] text-xs font-bold"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-bold mb-1">Age</label>
              <input
                type="number"
                value={age}
                onChange={(e) => setAge(Number(e.target.value))}
                className="w-full px-4 py-2 rounded-xl bg-surface-light dark:bg-[#10294D] border border-surface-borderLight dark:border-[#1E3459] text-xs font-bold"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-bold mb-1">Height (cm)</label>
              <input
                type="number"
                value={height}
                onChange={(e) => setHeight(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#10294D] border border-surface-borderLight dark:border-[#1E3459] text-xs font-bold"
              />
            </div>
            <div>
              <label className="block text-xs font-bold mb-1">Weight (kg)</label>
              <input
                type="number"
                step="0.5"
                value={currentWeight}
                onChange={(e) => setCurrentWeight(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#10294D] border border-surface-borderLight dark:border-[#1E3459] text-xs font-bold"
              />
            </div>
            <div>
              <label className="block text-xs font-bold mb-1">Target (kg)</label>
              <input
                type="number"
                step="0.5"
                value={targetWeight}
                onChange={(e) => setTargetWeight(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#10294D] border border-surface-borderLight dark:border-[#1E3459] text-xs font-bold"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="w-full py-2.5 rounded-xl gradient-btn-primary text-white text-xs font-bold flex items-center justify-center space-x-1.5"
          >
            <Check size={16} />
            <span>{saving ? 'Saving...' : 'Save Profile Changes'}</span>
          </button>
        </form>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="p-5 rounded-3xl bg-white dark:bg-[#11203A] border border-surface-borderLight dark:border-[#1E3459] shadow-sm">
            <span className="text-[10px] uppercase font-bold text-surface-mutedLight dark:text-[#94A6C2] block">Current Weight</span>
            <span className="text-xl font-black text-textPrimary-light dark:text-textPrimary-dark mt-1 block">{user?.currentWeight || 84} kg</span>
            <span className="text-[11px] text-surface-mutedLight dark:text-[#94A6C2] mt-0.5 block">Target: {user?.targetWeight || 80} kg</span>
          </div>

          <div className="p-5 rounded-3xl bg-white dark:bg-[#11203A] border border-surface-borderLight dark:border-[#1E3459] shadow-sm">
            <span className="text-[10px] uppercase font-bold text-surface-mutedLight dark:text-[#94A6C2] block">Height & BMI</span>
            <span className="text-xl font-black text-textPrimary-light dark:text-textPrimary-dark mt-1 block">{user?.height || 182} cm</span>
            <span className="text-[11px] text-emerald-500 font-bold mt-0.5 block">BMI: 25.4 (Healthy)</span>
          </div>

          <div className="p-5 rounded-3xl bg-white dark:bg-[#11203A] border border-surface-borderLight dark:border-[#1E3459] shadow-sm">
            <span className="text-[10px] uppercase font-bold text-surface-mutedLight dark:text-[#94A6C2] block">Membership Tier</span>
            <span className="text-xl font-black text-primary dark:text-primary-light mt-1 block uppercase">{user?.subscriptionTier || 'Free'}</span>
            <button onClick={() => onNavigate('subscriptions')} className="text-[11px] text-primary hover:underline font-bold mt-0.5 block">
              Upgrade Tier &rarr;
            </button>
          </div>

          <div className="p-5 rounded-3xl bg-white dark:bg-[#11203A] border border-surface-borderLight dark:border-[#1E3459] shadow-sm">
            <span className="text-[10px] uppercase font-bold text-surface-mutedLight dark:text-[#94A6C2] block">Affiliated Facility</span>
            <span className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark mt-1 block truncate">
              {user?.gymName || 'Individual Athlete'}
            </span>
            <span className="text-[11px] text-emerald-500 font-bold mt-0.5 block">
              {user?.gymId ? 'Verified Member' : 'No Gym Linked'}
            </span>
          </div>
        </div>
      )}

      {/* Pending Gym Membership Invitations */}
      {invitations.length > 0 && (
        <div className="p-6 rounded-3xl bg-white dark:bg-[#11203A] border border-primary-hover/20 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark flex items-center space-x-2">
              <Building2 size={16} className="text-primary-hover" />
              <span>Gym Membership Invitations</span>
            </h3>
          </div>
          {inviteMsg && (
            <p className="text-xs font-semibold text-emerald-500">{inviteMsg}</p>
          )}
          <div className="space-y-2.5">
            {invitations.map((inv) => (
              <div
                key={inv.id}
                className="p-4 rounded-2xl bg-surface-light dark:bg-[#10294D] border border-surface-borderLight dark:border-[#1E3459] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div>
                  <p className="text-xs font-bold text-textPrimary-light dark:text-textPrimary-dark">
                    {inv.gymName || inv.gym_name || inv.gymId}
                  </p>
                  <p className="text-[11px] text-surface-mutedLight dark:text-[#94A6C2]">
                    Invited by {inv.invitedByName || inv.invited_by_name || 'Gym Owner'} &bull; Status: <span className="uppercase font-bold">{inv.status}</span>
                  </p>
                </div>
                {inv.status === 'pending' && (
                  <div className="flex items-center space-x-2">
                    <button
                      type="button"
                      disabled={inviteBusyId === inv.id}
                      onClick={() => handleRespondInvitation(inv.id, 'accept')}
                      className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center space-x-1 disabled:opacity-50"
                    >
                      <Check size={13} />
                      <span>Accept</span>
                    </button>
                    <button
                      type="button"
                      disabled={inviteBusyId === inv.id}
                      onClick={() => handleRespondInvitation(inv.id, 'decline')}
                      className="px-3.5 py-1.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-500 text-xs font-bold flex items-center space-x-1 disabled:opacity-50"
                    >
                      <X size={13} />
                      <span>Decline</span>
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
