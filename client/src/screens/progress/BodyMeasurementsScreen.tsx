import React, { useEffect, useState } from 'react';
import { Ruler, Plus, ArrowLeft, Calendar, CheckCircle2, AlertCircle, TrendingDown, TrendingUp, Minus } from 'lucide-react';
import { api } from '../../services/api';
import { BodyMeasurementLog } from '../../types';

interface BodyMeasurementsScreenProps {
  onNavigate: (screen: string) => void;
}

export const BodyMeasurementsScreen: React.FC<BodyMeasurementsScreenProps> = ({ onNavigate }) => {
  const [measurements, setMeasurements] = useState<BodyMeasurementLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Unit System: Metric (kg/cm) vs Imperial (lbs/in)
  const [unitSystem, setUnitSystem] = useState<'metric' | 'imperial'>('metric');

  // Form (Stored in Metric)
  const [weightKg, setWeightKg] = useState<number>(84);
  const [chestCm, setChestCm] = useState<number>(108);
  const [waistCm, setWaistCm] = useState<number>(83);
  const [armsCm, setArmsCm] = useState<number>(39.5);
  const [thighsCm, setThighsCm] = useState<number>(62);
  const [hipsCm, setHipsCm] = useState<number>(97);
  const [calvesCm, setCalvesCm] = useState<number>(39.2);
  const [notes, setNotes] = useState('');

  const fetchMeasurements = async () => {
    try {
      const res = await api.getMeasurements();
      setMeasurements(res.measurements || []);
    } catch (err: any) {
      console.error('Failed to load measurements:', err);
      setErrorMsg('Failed to load measurement records from server.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchMeasurements();
  }, []);

  const formatWeight = (kg: number) => {
    if (unitSystem === 'imperial') {
      return `${(kg * 2.20462).toFixed(1)} lbs`;
    }
    return `${kg} kg`;
  };

  const formatLength = (cm?: number) => {
    if (cm === undefined || cm === null || isNaN(cm)) return '—';
    if (unitSystem === 'imperial') {
      return `${(cm / 2.54).toFixed(1)} in`;
    }
    return `${cm} cm`;
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (weightKg < 25 || weightKg > 350) {
      setErrorMsg('Weight must be between 25 kg and 350 kg.');
      return;
    }
    if (waistCm < 30 || waistCm > 250) {
      setErrorMsg('Waist circumference must be between 30 cm and 250 cm.');
      return;
    }

    setSaving(true);
    try {
      await api.logMeasurement({
        weightKg: Number(weightKg),
        chestCm: Number(chestCm) || 0,
        waistCm: Number(waistCm),
        armsCm: Number(armsCm) || 0,
        thighsCm: Number(thighsCm) || 0,
        hipsCm: Number(hipsCm) || 0,
        calvesCm: Number(calvesCm) || 0,
        notes: notes.trim()
      });
      setShowModal(false);
      setSuccessMsg('Body measurements successfully logged!');
      setTimeout(() => setSuccessMsg(null), 3500);
      fetchMeasurements();
    } catch (err: any) {
      console.error('Failed to save measurement:', err);
      setErrorMsg(err?.message || 'Failed to record measurements.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between md:items-center gap-4">
        <div>
          <button
            onClick={() => onNavigate('progress')}
            className="flex items-center space-x-1.5 text-xs font-bold text-surface-mutedLight dark:text-surface-mutedDark hover:text-primary mb-2 transition-colors"
          >
            <ArrowLeft size={16} />
            <span>Back to Progress Dashboard</span>
          </button>
          <h2 className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark">
            Body Circumference Tracking
          </h2>
          <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark mt-1">
            Centimeter-accurate physical measurement logs across anatomical landmarks.
          </p>
        </div>

        <div className="flex items-center space-x-3">
          {/* Unit Toggle */}
          <div className="flex rounded-xl bg-surface-light dark:bg-[#1b1926] p-1 border border-surface-borderLight dark:border-surface-borderDark text-xs font-extrabold">
            <button
              onClick={() => setUnitSystem('metric')}
              className={`px-3 py-1.5 rounded-lg transition-all ${
                unitSystem === 'metric'
                  ? 'bg-primary text-white shadow-sm'
                  : 'text-surface-mutedLight dark:text-surface-mutedDark'
              }`}
            >
              Metric (cm/kg)
            </button>
            <button
              onClick={() => setUnitSystem('imperial')}
              className={`px-3 py-1.5 rounded-lg transition-all ${
                unitSystem === 'imperial'
                  ? 'bg-primary text-white shadow-sm'
                  : 'text-surface-mutedLight dark:text-surface-mutedDark'
              }`}
            >
              Imperial (in/lbs)
            </button>
          </div>

          <button
            onClick={() => setShowModal(true)}
            className="px-4 py-2.5 rounded-xl gradient-btn-primary text-white text-xs font-bold flex items-center space-x-1.5"
          >
            <Plus size={16} />
            <span>Record New Measurements</span>
          </button>
        </div>
      </div>

      {/* Alerts */}
      {errorMsg && (
        <div className="p-4 rounded-2xl bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400 text-xs font-semibold flex items-center space-x-2">
          <AlertCircle size={16} className="shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {successMsg && (
        <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-500 text-xs font-bold flex items-center space-x-2">
          <CheckCircle2 size={16} className="shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Historical Comparison Table */}
      <div className="rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark shadow-sm overflow-hidden">
        <div className="p-5 border-b border-surface-borderLight dark:border-surface-borderDark flex justify-between items-center">
          <h3 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
            Historical Measurement Logs
          </h3>
          <span className="text-[10px] font-bold text-surface-mutedLight dark:text-surface-mutedDark uppercase">
            Showing in {unitSystem.toUpperCase()}
          </span>
        </div>

        {loading ? (
          <div className="p-8 text-center text-xs text-surface-mutedLight dark:text-surface-mutedDark">
            Loading measurement records...
          </div>
        ) : measurements.length === 0 ? (
          <div className="p-8 text-center text-xs font-bold text-surface-mutedLight dark:text-surface-mutedDark">
            No measurements recorded yet. Click "Record New Measurements" above to log your baseline.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-surface-borderLight dark:border-surface-borderDark bg-surface-light dark:bg-[#1b1926] text-surface-mutedLight dark:text-surface-mutedDark font-bold uppercase text-[10px]">
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Weight</th>
                  <th className="py-3 px-4">Chest</th>
                  <th className="py-3 px-4">Waist</th>
                  <th className="py-3 px-4">Arms</th>
                  <th className="py-3 px-4">Thighs</th>
                  <th className="py-3 px-4">Hips</th>
                  <th className="py-3 px-4">Calves</th>
                  <th className="py-3 px-4">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-borderLight dark:divide-surface-borderDark">
                {measurements.map((log, idx) => {
                  const prevLog = measurements[idx + 1]; // Previous chronological log if sorted descending
                  const waistDelta = prevLog ? +(log.waistCm - prevLog.waistCm).toFixed(1) : null;
                  const weightDelta = prevLog ? +(log.weightKg - prevLog.weightKg).toFixed(1) : null;

                  return (
                    <tr key={log.id} className="hover:bg-black/5 dark:hover:bg-white/5 transition-colors">
                      <td className="py-3 px-4 font-bold text-primary dark:text-primary-light whitespace-nowrap">
                        {log.date}
                      </td>
                      <td className="py-3 px-4 font-black text-textPrimary-light dark:text-textPrimary-dark">
                        <div>{formatWeight(log.weightKg)}</div>
                        {weightDelta !== null && weightDelta !== 0 && (
                          <span className={`text-[10px] font-bold ${weightDelta < 0 ? 'text-emerald-500' : 'text-orange-500'}`}>
                            {weightDelta > 0 ? `+${weightDelta} kg` : `${weightDelta} kg`}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4">{formatLength(log.chestCm)}</td>
                      <td className="py-3 px-4 font-bold text-emerald-500">
                        <div>{formatLength(log.waistCm)}</div>
                        {waistDelta !== null && waistDelta !== 0 && (
                          <span className={`text-[10px] font-bold ${waistDelta < 0 ? 'text-emerald-500' : 'text-red-500'}`}>
                            {waistDelta > 0 ? `+${waistDelta} cm` : `${waistDelta} cm`}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4">{formatLength(log.armsCm)}</td>
                      <td className="py-3 px-4">{formatLength(log.thighsCm)}</td>
                      <td className="py-3 px-4">{formatLength(log.hipsCm)}</td>
                      <td className="py-3 px-4">{formatLength(log.calvesCm)}</td>
                      <td className="py-3 px-4 text-surface-mutedLight dark:text-surface-mutedDark max-w-xs truncate">
                        {log.notes || '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Record Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#252330] rounded-3xl p-6 max-w-md w-full shadow-2xl border border-surface-borderLight dark:border-surface-borderDark space-y-4">
            <h3 className="text-lg font-black text-textPrimary-light dark:text-textPrimary-dark">
              Record Body Circumference
            </h3>
            <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark">
              Use a standard flexible measuring tape. Ensure measurements are recorded in metric (cm / kg) before training.
            </p>

            <form onSubmit={handleSave} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold mb-1">Bodyweight (kg: 25-350)</label>
                  <input
                    type="number"
                    min="25"
                    max="350"
                    step="0.1"
                    value={weightKg}
                    onChange={(e) => setWeightKg(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold mb-1">Waist (cm: 30-250)</label>
                  <input
                    type="number"
                    min="30"
                    max="250"
                    step="0.5"
                    value={waistCm}
                    onChange={(e) => setWaistCm(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold mb-1">Chest (cm: 30-250)</label>
                  <input
                    type="number"
                    min="30"
                    max="250"
                    step="0.5"
                    value={chestCm}
                    onChange={(e) => setChestCm(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold mb-1">Upper Arm (cm: 15-80)</label>
                  <input
                    type="number"
                    min="15"
                    max="80"
                    step="0.5"
                    value={armsCm}
                    onChange={(e) => setArmsCm(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[10px] font-bold mb-1">Thighs (cm)</label>
                  <input
                    type="number"
                    min="20"
                    max="120"
                    step="0.5"
                    value={thighsCm}
                    onChange={(e) => setThighsCm(Number(e.target.value))}
                    className="w-full px-2.5 py-2 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold mb-1">Hips (cm)</label>
                  <input
                    type="number"
                    min="30"
                    max="200"
                    step="0.5"
                    value={hipsCm}
                    onChange={(e) => setHipsCm(Number(e.target.value))}
                    className="w-full px-2.5 py-2 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold mb-1">Calves (cm)</label>
                  <input
                    type="number"
                    min="15"
                    max="80"
                    step="0.5"
                    value={calvesCm}
                    onChange={(e) => setCalvesCm(Number(e.target.value))}
                    className="w-full px-2.5 py-2 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold mb-1">Notes / Conditions</label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g., Morning fasted measurement"
                  className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs"
                />
              </div>

              <div className="flex space-x-2 pt-3">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="flex-1 py-2.5 rounded-xl border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="flex-1 py-2.5 rounded-xl gradient-btn-primary text-white text-xs font-bold disabled:opacity-50"
                >
                  {saving ? 'Recording...' : 'Save Metrics'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
