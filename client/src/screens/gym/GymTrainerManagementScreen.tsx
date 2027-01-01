import React, { useEffect, useState } from 'react';
import { Plus, ArrowLeft, Search, Trash2, CheckCircle2, AlertCircle, UserCheck } from 'lucide-react';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { GymTrainer } from '../../types';
import { RoleBadge } from '../../components/common/RoleBadge';

interface GymTrainerManagementScreenProps {
  onNavigate: (screen: string) => void;
}

interface LookupUser {
  id: string;
  shId: string;
  fullName: string;
  email?: string;
  role?: string;
  isVerified?: boolean;
  avatarUrl?: string | null;
}

export const GymTrainerManagementScreen: React.FC<GymTrainerManagementScreenProps> = ({ onNavigate }) => {
  const { user } = useAuth();
  const [trainers, setTrainers] = useState<GymTrainer[]>([]);
  const [showAddModal, setShowAddModal] = useState(false);
  const [modalMode, setModalMode] = useState<'shid' | 'manual'>('shid');
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // SH ID lookup & assignment state
  const [searchShId, setSearchShId] = useState('');
  const [lookupResult, setLookupResult] = useState<LookupUser | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [assignLoading, setAssignLoading] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);

  // Trainer details form state
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [specialty, setSpecialty] = useState('Strength & Conditioning');
  const [experienceYears, setExperienceYears] = useState<number>(3);
  const [bio, setBio] = useState('');

  const gymId = user?.gymId || Object.values(user?.gymAccess || {}).find(g => g.status === 'active')?.gymId || '';

  const fetchTrainers = async () => {
    if (!gymId) {
      setTrainers([]);
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      const res = await api.getGymDetails(gymId);
      setTrainers(res.trainers || []);
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err?.message || 'Failed to load gym trainers.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchTrainers();
  }, [gymId]);

  const resetModalState = () => {
    setSearchShId('');
    setLookupResult(null);
    setLookupError(null);
    setName('');
    setEmail('');
    setSpecialty('Strength & Conditioning');
    setExperienceYears(3);
    setBio('');
    setModalMode('shid');
  };

  const handleLookupTrainer = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = searchShId.replace(/\D/g, '');
    if (cleaned.length !== 10) {
      setLookupResult(null);
      setLookupError('Please enter a valid 10-digit SH ID.');
      return;
    }
    setLookupLoading(true);
    setLookupError(null);
    setLookupResult(null);
    try {
      const res = await api.lookupUserByShId(gymId, cleaned);
      setLookupResult(res.user);
    } catch (err: any) {
      setLookupError(err?.message || 'No registered user found with this SH ID.');
    } finally {
      setLookupLoading(false);
    }
  };

  const handleAssignByShId = async () => {
    if (!gymId || !lookupResult?.shId) return;
    setAssignLoading(true);
    setLookupError(null);
    try {
      await api.assignGymTrainerByShId(gymId, {
        shId: lookupResult.shId,
        specialty: specialty.trim() || 'Strength & Conditioning',
        experienceYears: Number(experienceYears) || 3,
        bio: bio.trim() || 'Certified facility trainer.'
      });
      setStatusMsg({
        type: 'success',
        text: `Assigned ${lookupResult.fullName} (SH ID: ${lookupResult.shId}) as a Trainer for this gym.`
      });
      setShowAddModal(false);
      resetModalState();
      await fetchTrainers();
    } catch (err: any) {
      setLookupError(err?.message || 'Failed to assign trainer.');
    } finally {
      setAssignLoading(false);
    }
  };

  const handleAddTrainerManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!gymId || !name || !specialty) return;

    try {
      await api.addGymTrainer(gymId, {
        name,
        email,
        specialty,
        experienceYears,
        bio
      });
      setStatusMsg({ type: 'success', text: `Added trainer ${name} to the facility roster.` });
      setShowAddModal(false);
      resetModalState();
      await fetchTrainers();
    } catch (err: any) {
      setLookupError(err?.message || 'Error adding trainer.');
    }
  };

  const handleRemoveTrainer = async (tr: GymTrainer) => {
    if (!gymId) return;
    const confirmed = window.confirm(`Remove ${tr.name} from this gym's trainer roster? Their user account will not be deleted.`);
    if (!confirmed) return;

    setRemovingId(tr.id);
    setStatusMsg(null);
    try {
      await api.removeGymTrainer(gymId, tr.id);
      setStatusMsg({ type: 'success', text: `Removed ${tr.name} from the trainer roster.` });
      await fetchTrainers();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err?.message || 'Failed to remove trainer.' });
    } finally {
      setRemovingId(null);
    }
  };

  if (!gymId) {
    return (
      <div className="space-y-4">
        <button
          onClick={() => onNavigate('gym-manage')}
          className="flex items-center space-x-1.5 text-xs font-bold text-surface-mutedLight hover:text-primary"
        >
          <ArrowLeft size={16} />
          <span>Back to Gym Portal</span>
        </button>
        <div className="p-6 rounded-2xl bg-white dark:bg-[#202124] border border-surface-borderLight dark:border-[#34383E] text-sm text-surface-mutedLight">
          No gym facility is linked to your account yet. Please contact the Super Admin to assign gym access.
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between md:items-center gap-4">
        <div>
          <button
            onClick={() => onNavigate('gym-manage')}
            className="flex items-center space-x-1.5 text-xs font-bold text-surface-mutedLight dark:text-[#9A9590] hover:text-primary mb-2 transition-colors"
          >
            <ArrowLeft size={16} />
            <span>Back to Gym Portal</span>
          </button>
          <h2 className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark">
            Facility Trainer Roster
          </h2>
          <p className="text-xs text-surface-mutedLight dark:text-[#9A9590] mt-1">
            Assign existing athletes as trainers using their 10-digit SH ID or manage your active coaching roster.
          </p>
        </div>

        <button
          onClick={() => {
            resetModalState();
            setShowAddModal(true);
          }}
          className="w-full sm:w-auto justify-center px-4 py-2.5 rounded-xl gradient-btn-primary text-white text-xs font-bold flex items-center space-x-1.5"
        >
          <Plus size={16} />
          <span>Add Trainer</span>
        </button>
      </div>

      {/* Status Notification */}
      {statusMsg && (
        <div
          className={`p-3.5 rounded-2xl text-xs font-bold flex items-center gap-2 border ${
            statusMsg.type === 'success'
              ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
              : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20'
          }`}
        >
          {statusMsg.type === 'success' ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
          <span>{statusMsg.text}</span>
        </div>
      )}

      {/* Trainers Cards Grid */}
      {loading ? (
        <div className="p-8 text-center text-xs text-surface-mutedLight">Loading trainers...</div>
      ) : trainers.length === 0 ? (
        <div className="p-8 rounded-3xl bg-white dark:bg-[#202124] border border-surface-borderLight dark:border-[#34383E] text-center space-y-2">
          <UserCheck size={28} className="mx-auto text-primary opacity-70" />
          <p className="text-sm font-bold text-textPrimary-light dark:text-textPrimary-dark">No trainers assigned yet</p>
          <p className="text-xs text-surface-mutedLight dark:text-[#9A9590]">
            Click "Add Trainer" to assign an existing user using their 10-digit SH ID.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {trainers.map((tr) => (
            <div
              key={tr.id}
              className="p-6 rounded-3xl bg-white dark:bg-[#202124] border border-surface-borderLight dark:border-[#34383E] shadow-sm flex flex-col justify-between space-y-4"
            >
              <div>
                <div className="flex justify-between items-center mb-2 gap-2">
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-primary/10 text-primary dark:text-primary-light">
                    {tr.specialty}
                  </span>
                  <span className="text-xs font-bold text-surface-mutedLight dark:text-[#9A9590]">
                    {tr.experienceYears} Years Exp
                  </span>
                </div>

                <h3 className="text-base font-black text-textPrimary-light dark:text-textPrimary-dark">
                  Coach {tr.name}
                </h3>
                <p className="text-xs text-surface-mutedLight dark:text-[#9A9590] mt-1 leading-relaxed">
                  {tr.bio}
                </p>
              </div>

              <div className="pt-4 border-t border-surface-borderLight dark:border-[#34383E] flex justify-between items-center text-xs gap-2">
                <div>
                  <span className="text-surface-mutedLight dark:text-[#9A9590]">Active Athletes: </span>
                  <span className="font-extrabold text-primary dark:text-primary-light">{tr.assignedClientsCount ?? 0}</span>
                </div>
                <button
                  type="button"
                  disabled={removingId === tr.id}
                  onClick={() => handleRemoveTrainer(tr)}
                  className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-rose-600 dark:text-rose-400 bg-rose-500/10 hover:bg-rose-500/20 flex items-center gap-1 disabled:opacity-50"
                >
                  <Trash2 size={13} />
                  <span>{removingId === tr.id ? 'Removing...' : 'Remove'}</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add Trainer Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#202124] rounded-3xl p-6 max-w-md w-full shadow-2xl border border-surface-borderLight dark:border-[#34383E] space-y-4">
            <div>
              <h3 className="text-lg font-black text-textPrimary-light dark:text-textPrimary-dark">
                Add Facility Trainer
              </h3>
              <p className="text-xs text-surface-mutedLight dark:text-[#9A9590] mt-0.5">
                Assign an existing Shadow Hunter account by SH ID without changing their primary role.
              </p>
            </div>

            {/* Mode Switcher */}
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-surface-light dark:bg-[#26292E]">
              <button
                type="button"
                onClick={() => {
                  setModalMode('shid');
                  setLookupError(null);
                }}
                className={`py-2 rounded-lg text-xs font-bold transition-all ${
                  modalMode === 'shid'
                    ? 'bg-primary text-white shadow-sm'
                    : 'text-surface-mutedLight dark:text-[#9A9590]'
                }`}
              >
                Assign by SH ID
              </button>
              <button
                type="button"
                onClick={() => {
                  setModalMode('manual');
                  setLookupError(null);
                }}
                className={`py-2 rounded-lg text-xs font-bold transition-all ${
                  modalMode === 'manual'
                    ? 'bg-primary text-white shadow-sm'
                    : 'text-surface-mutedLight dark:text-[#9A9590]'
                }`}
              >
                Create Profile
              </button>
            </div>

            {lookupError && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs font-bold flex items-center gap-2">
                <AlertCircle size={15} />
                <span>{lookupError}</span>
              </div>
            )}

            {modalMode === 'shid' ? (
              <div className="space-y-3">
                <form onSubmit={handleLookupTrainer} className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={10}
                    value={searchShId}
                    onChange={(e) => setSearchShId(e.target.value.replace(/\D/g, '').slice(0, 10))}
                    placeholder="Enter 10-digit SH ID"
                    className="flex-1 min-w-0 px-3 py-2.5 rounded-xl bg-surface-light dark:bg-[#26292E] border border-surface-borderLight dark:border-[#34383E] text-xs font-mono font-bold"
                  />
                  <button
                    type="submit"
                    disabled={lookupLoading}
                    className="w-full sm:w-auto justify-center px-4 py-2.5 rounded-xl bg-primary text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Search size={14} />
                    <span>{lookupLoading ? 'Searching...' : 'Search'}</span>
                  </button>
                </form>

                {lookupResult && (
                  <div className="space-y-3">
                    <div className="p-3 rounded-2xl bg-surface-light dark:bg-[#26292E] border border-primary/20 flex items-center gap-3">
                      {lookupResult.avatarUrl ? (
                        <img
                          src={lookupResult.avatarUrl}
                          alt={lookupResult.fullName}
                          className="w-11 h-11 rounded-full object-cover border border-primary/30"
                        />
                      ) : (
                        <div className="w-11 h-11 rounded-full bg-primary/15 text-primary flex items-center justify-center font-black text-sm">
                          {(lookupResult.fullName || 'U').charAt(0).toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <p className="text-xs font-black text-textPrimary-light dark:text-textPrimary-dark truncate">
                            {lookupResult.fullName}
                          </p>
                          <RoleBadge role={lookupResult.role || 'individual'} size="sm" />
                        </div>
                        <p className="text-[11px] font-mono text-primary font-bold">
                          SH ID: {lookupResult.shId}
                        </p>
                        <p className="text-[10px] text-surface-mutedLight dark:text-[#9A9590]">
                          Verified: {lookupResult.isVerified ? 'Yes' : 'Pending'}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-bold mb-1">Specialty</label>
                        <input
                          type="text"
                          value={specialty}
                          onChange={(e) => setSpecialty(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#26292E] border border-surface-borderLight dark:border-[#34383E] text-xs font-bold"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold mb-1">Years Experience</label>
                        <input
                          type="number"
                          min={0}
                          value={experienceYears}
                          onChange={(e) => setExperienceYears(Number(e.target.value))}
                          className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#26292E] border border-surface-borderLight dark:border-[#34383E] text-xs font-bold"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold mb-1">Bio / Credentials</label>
                      <textarea
                        rows={2}
                        value={bio}
                        onChange={(e) => setBio(e.target.value)}
                        placeholder="Certified strength and conditioning coach..."
                        className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#26292E] border border-surface-borderLight dark:border-[#34383E] text-xs"
                      />
                    </div>
                  </div>
                )}

                <div className="flex space-x-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowAddModal(false)}
                    className="flex-1 py-2.5 rounded-xl border border-surface-borderLight dark:border-[#34383E] text-xs font-bold"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={!lookupResult || assignLoading}
                    onClick={handleAssignByShId}
                    className="flex-1 py-2.5 rounded-xl gradient-btn-primary text-white text-xs font-bold disabled:opacity-50"
                  >
                    {assignLoading ? 'Assigning...' : 'Confirm Assignment'}
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleAddTrainerManual} className="space-y-3">
                <div>
                  <label className="block text-[11px] font-bold mb-1">Trainer Full Name</label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. David Miller, CSCS"
                    className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#26292E] border border-surface-borderLight dark:border-[#34383E] text-xs font-bold"
                    required
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold mb-1">Email</label>
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="coach@gym.com"
                      className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#26292E] border border-surface-borderLight dark:border-[#34383E] text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold mb-1">Years Experience</label>
                    <input
                      type="number"
                      min={0}
                      value={experienceYears}
                      onChange={(e) => setExperienceYears(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#26292E] border border-surface-borderLight dark:border-[#34383E] text-xs font-bold"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold mb-1">Specialization Focus</label>
                  <input
                    type="text"
                    value={specialty}
                    onChange={(e) => setSpecialty(e.target.value)}
                    placeholder="e.g. Biomechanics & Olympic Weightlifting"
                    className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#26292E] border border-surface-borderLight dark:border-[#34383E] text-xs font-bold"
                    required
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold mb-1">Bio / Credentials</label>
                  <textarea
                    rows={2}
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                    placeholder="Certified conditioning coach specializing in strength..."
                    className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#26292E] border border-surface-borderLight dark:border-[#34383E] text-xs"
                  />
                </div>

                <div className="flex space-x-2 pt-3">
                  <button
                    type="button"
                    onClick={() => setShowAddModal(false)}
                    className="flex-1 py-2.5 rounded-xl border border-surface-borderLight dark:border-[#34383E] text-xs font-bold"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="flex-1 py-2.5 rounded-xl gradient-btn-primary text-white text-xs font-bold"
                  >
                    Save Trainer
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
