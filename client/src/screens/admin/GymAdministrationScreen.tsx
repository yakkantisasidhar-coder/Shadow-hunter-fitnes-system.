import React, { useEffect, useState } from 'react';
import { Building2, ArrowLeft, CheckCircle2, ShieldAlert, Check, X } from 'lucide-react';
import { api } from '../../services/api';
import { Gym } from '../../types';
import { GlassSectionHeader } from '../../components/ui/GlassSectionHeader';

interface GymAdministrationScreenProps {
  onNavigate: (screen: string) => void;
}

export const GymAdministrationScreen: React.FC<GymAdministrationScreenProps> = ({ onNavigate }) => {
  const [gyms, setGyms] = useState<Gym[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchGyms = async () => {
    try {
      const res = await api.getAdminGyms();
      setGyms(res.gyms || []);
    } catch (err) {
      console.error('Failed to load gyms:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchGyms();
  }, []);

  const handleUpdateStatus = async (gymId: string, status: 'approved' | 'suspended') => {
    try {
      await api.setGymStatus(gymId, status);
      fetchGyms();
    } catch (err: any) {
      alert(`Action failed: ${err.message}`);
    }
  };

  return (
    <div className="space-y-6">
      {/* Glassmorphism Admin Header */}
      <GlassSectionHeader
        eyebrow="Super Admin Console"
        title="Gym Facility Approvals & Licensing"
        subtitle="Authorizing partner facilities, commercial join codes, and partnership tier compliance."
        variant="admin"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => onNavigate('admin')}
              className="flex items-center space-x-1.5 px-3 py-2 rounded-lg border border-white/15 bg-white/10 text-xs font-semibold text-white hover:bg-white/15 transition-colors"
            >
              <ArrowLeft size={14} />
              <span>Dashboard</span>
            </button>
            <button
              onClick={() => onNavigate('gym-register')}
              className="sh-press px-4 py-2 rounded-lg gradient-btn-primary text-white text-xs font-semibold"
            >
              + Register Gym
            </button>
          </div>
        }
      />

      <div className="sh-exec-divider" />

      {/* Gym Table */}
      <div className="sh-exec-panel overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-[#77736E] dark:text-[#9A9590]">Loading gym directories...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="sh-exec-table-head font-ui font-semibold uppercase tracking-wider text-[10px]">
                  <th className="py-3 px-4">Facility Name</th>
                  <th className="py-3 px-4">Location</th>
                  <th className="py-3 px-4">Join Code</th>
                  <th className="py-3 px-4">Capacity / Members</th>
                  <th className="py-3 px-4">Partnership Tier</th>
                  <th className="py-3 px-4">Official Website</th>
                  <th className="py-3 px-4 text-center">Licensing Status</th>
                  <th className="py-3 px-4 text-right">Administrative Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E3DDD4] dark:divide-[#2E3136]">
                {gyms.map((g) => (
                  <tr key={g.id} className="hover:bg-black/5 dark:hover:bg-white/5 transition-colors">
                    <td className="py-3.5 px-4">
                      <div className="font-bold text-textPrimary-light dark:text-textPrimary-dark">
                        {g.name}
                      </div>
                      <span className="text-[11px] text-surface-mutedLight dark:text-[#9A9590]">
                        Owner: {g.ownerName} ({g.ownerEmail})
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-surface-mutedLight dark:text-[#9A9590] font-medium">
                      {g.city} &bull; {g.address}
                    </td>
                    <td className="py-3.5 px-4 font-mono font-black text-primary dark:text-primary-light text-sm tracking-wider">
                      {g.joinCode}
                    </td>
                    <td className="py-3.5 px-4 font-semibold">
                      {g.memberCount} / {g.capacity}
                    </td>
                    <td className="py-3.5 px-4 uppercase font-bold text-xs text-primary-hover">
                      {g.partnershipTier.replace('_', ' ')}
                    </td>
                    <td className="py-3.5 px-4">
                      {g.websiteUrl ? (
                        <div className="space-y-1">
                          <a
                            href={g.websiteUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs font-bold text-primary hover:underline flex items-center space-x-1"
                          >
                            <span>Visit</span>
                            <span className="text-[10px] text-surface-mutedLight dark:text-[#9A9590] truncate max-w-[120px]">
                              ({g.websiteUrl.replace('https://', '')})
                            </span>
                          </a>
                          <div className="flex items-center space-x-1">
                            <span className={`text-[9px] px-1.5 py-0.2 rounded font-bold uppercase ${
                              g.websiteStatus === 'verified' ? 'bg-emerald-500/10 text-emerald-500' :
                              g.websiteStatus === 'flagged' ? 'bg-rose-500/10 text-rose-500' :
                              'bg-amber-500/10 text-amber-500'
                            }`}>
                              {g.websiteStatus || 'unverified'}
                            </span>
                            {g.websiteStatus !== 'verified' && (
                              <button
                                onClick={async () => {
                                  await api.verifyGymWebsite({ gymId: g.id, action: 'verify' });
                                  fetchGyms();
                                }}
                                className="text-[10px] font-bold text-emerald-500 hover:underline"
                              >
                                Verify
                              </button>
                            )}
                            {g.websiteStatus !== 'flagged' && (
                              <button
                                onClick={async () => {
                                  await api.verifyGymWebsite({ gymId: g.id, action: 'flag' });
                                  fetchGyms();
                                }}
                                className="text-[10px] font-bold text-rose-500 hover:underline"
                              >
                                Flag
                              </button>
                            )}
                          </div>
                        </div>
                      ) : (
                        <span className="text-[11px] text-surface-mutedLight dark:text-[#9A9590]">No website submitted</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-center">
                      <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        g.status === 'approved' ? 'bg-emerald-500/10 text-emerald-500' :
                        g.status === 'suspended' ? 'bg-rose-500/10 text-rose-500' :
                        'bg-amber-500/10 text-amber-500'
                      }`}>
                        {g.status}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      {g.status === 'approved' ? (
                        <button
                          onClick={() => handleUpdateStatus(g.id, 'suspended')}
                          className="px-3 py-1 rounded-xl bg-rose-500/10 text-rose-500 text-xs font-bold hover:bg-rose-500/20"
                        >
                          Suspend Facility
                        </button>
                      ) : (
                        <button
                          onClick={() => handleUpdateStatus(g.id, 'approved')}
                          className="px-3 py-1 rounded-xl bg-emerald-500 text-white text-xs font-bold hover:bg-emerald-600"
                        >
                          Approve Licensing
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
