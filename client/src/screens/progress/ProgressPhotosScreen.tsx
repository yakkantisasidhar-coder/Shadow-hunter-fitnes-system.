import React, { useEffect, useState } from 'react';
import { Camera, Plus, ArrowLeft, ArrowRight, Lock, Eye, Check, AlertCircle, Upload, CheckCircle2, Image as ImageIcon } from 'lucide-react';
import { api } from '../../services/api';
import { ProgressPhoto } from '../../types';

interface ProgressPhotosScreenProps {
  onNavigate: (screen: string) => void;
}

export const ProgressPhotosScreen: React.FC<ProgressPhotosScreenProps> = ({ onNavigate }) => {
  const [photos, setPhotos] = useState<ProgressPhoto[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [selectedTag, setSelectedTag] = useState<'all' | 'front' | 'side' | 'back'>('all');
  const [showAddModal, setShowAddModal] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Comparison State
  const [baselinePhotoId, setBaselinePhotoId] = useState<string | null>(null);
  const [currentPhotoId, setCurrentPhotoId] = useState<string | null>(null);

  // Form State
  const [uploadMode, setUploadMode] = useState<'file' | 'url'>('file');
  const [imageUrl, setImageUrl] = useState('');
  const [tag, setTag] = useState<'front' | 'side' | 'back'>('front');
  const [weightKg, setWeightKg] = useState<number>(84);
  const [notes, setNotes] = useState('');

  const fetchPhotos = async () => {
    try {
      const res = await api.getProgressPhotos();
      const loaded = res.photos || [];
      setPhotos(loaded);
      if (loaded.length >= 2) {
        if (!baselinePhotoId) setBaselinePhotoId(loaded[0].id);
        if (!currentPhotoId) setCurrentPhotoId(loaded[loaded.length - 1].id);
      }
    } catch (err: any) {
      console.error('Failed to load photos:', err);
      setErrorMsg('Failed to load progress photos from server.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPhotos();
  }, []);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      setErrorMsg('Please select a valid image file (PNG, JPG, WEBP).');
      return;
    }

    if (file.size > 8 * 1024 * 1024) {
      setErrorMsg('Image size exceeds 8MB limit.');
      return;
    }

    const reader = new FileReader();
    reader.onload = (uploadEvent) => {
      const result = uploadEvent.target?.result as string;
      if (result) {
        setImageUrl(result);
        setErrorMsg(null);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleAddPhoto = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!imageUrl) {
      setErrorMsg('Please upload a file or enter an image URL.');
      return;
    }

    if (weightKg < 25 || weightKg > 350) {
      setErrorMsg('Weight must be between 25 kg and 350 kg.');
      return;
    }

    setSaving(true);
    try {
      await api.logProgressPhoto({
        imageUrl,
        tag,
        weightKg: Number(weightKg),
        notes: notes.trim()
      });
      setShowAddModal(false);
      setImageUrl('');
      setNotes('');
      setSuccessMsg('Progress photo log successfully saved!');
      setTimeout(() => setSuccessMsg(null), 3500);
      fetchPhotos();
    } catch (err: any) {
      console.error('Failed to add photo:', err);
      setErrorMsg(err?.message || 'Failed to save progress photo.');
    } finally {
      setSaving(false);
    }
  };

  const filteredPhotos = selectedTag === 'all'
    ? photos
    : photos.filter(p => p.tag === selectedTag);

  const baselinePhoto = photos.find(p => p.id === baselinePhotoId) || photos[0];
  const latestPhoto = photos.find(p => p.id === currentPhotoId) || photos[photos.length - 1];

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
            Visual Transformation Gallery
          </h2>
          <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark mt-1">
            Private, secure side-by-side photo comparison documenting physical recomposition.
          </p>
        </div>

        <button
          onClick={() => setShowAddModal(true)}
          className="px-4 py-2.5 rounded-xl gradient-btn-primary text-white text-xs font-bold flex items-center space-x-1.5"
        >
          <Camera size={16} />
          <span>Upload Progress Photo</span>
        </button>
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

      {/* Side-by-Side Comparison Feature Card */}
      {photos.length >= 2 && baselinePhoto && latestPhoto && (
        <div className="p-6 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark shadow-sm space-y-4">
          <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-2">
            <div>
              <h3 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
                Visual Transformation Comparison
              </h3>
              <p className="text-[11px] text-surface-mutedLight dark:text-surface-mutedDark">
                Compare baseline physical conditioning vs target milestone follow-ups.
              </p>
            </div>

            {/* Selectors for comparison pair */}
            <div className="flex items-center space-x-2 text-xs">
              <select
                value={baselinePhoto.id}
                onChange={(e) => setBaselinePhotoId(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-[11px] font-bold"
              >
                {photos.map(p => (
                  <option key={p.id} value={p.id}>Baseline: {p.date} ({p.tag})</option>
                ))}
              </select>

              <span className="text-surface-mutedLight font-bold">vs</span>

              <select
                value={latestPhoto.id}
                onChange={(e) => setCurrentPhotoId(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-[11px] font-bold text-emerald-500"
              >
                {photos.map(p => (
                  <option key={p.id} value={p.id}>Follow-up: {p.date} ({p.tag})</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="relative rounded-2xl overflow-hidden aspect-[4/5] bg-black/5 dark:bg-black/30 border border-surface-borderLight dark:border-surface-borderDark">
              <img
                src={baselinePhoto.imageUrl}
                alt="Baseline"
                className="w-full h-full object-cover"
              />
              <div className="absolute bottom-0 inset-x-0 p-3 bg-gradient-to-t from-black/80 to-transparent text-white">
                <span className="text-[10px] font-bold uppercase tracking-wider block opacity-75">Baseline Checkpoint</span>
                <span className="text-xs font-black">{baselinePhoto.date} &bull; {baselinePhoto.weightKg} kg ({baselinePhoto.tag})</span>
                {baselinePhoto.notes && <p className="text-[10px] opacity-80 mt-0.5">{baselinePhoto.notes}</p>}
              </div>
            </div>

            <div className="relative rounded-2xl overflow-hidden aspect-[4/5] bg-black/5 dark:bg-black/30 border border-surface-borderLight dark:border-surface-borderDark">
              <img
                src={latestPhoto.imageUrl}
                alt="Latest"
                className="w-full h-full object-cover"
              />
              <div className="absolute bottom-0 inset-x-0 p-3 bg-gradient-to-t from-black/80 to-transparent text-white">
                <span className="text-[10px] font-bold uppercase tracking-wider block text-emerald-400">Milestone Checkpoint</span>
                <span className="text-xs font-black">{latestPhoto.date} &bull; {latestPhoto.weightKg} kg ({latestPhoto.tag})</span>
                {latestPhoto.notes && <p className="text-[10px] opacity-80 mt-0.5">{latestPhoto.notes}</p>}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Filter and Photo Stream */}
      <div className="space-y-4">
        <div className="flex justify-between items-center">
          <div className="flex space-x-2">
            {(['all', 'front', 'side', 'back'] as const).map((t) => (
              <button
                key={t}
                onClick={() => setSelectedTag(t)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold capitalize transition-all ${
                  selectedTag === t
                    ? 'bg-primary text-white shadow-sm'
                    : 'bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark text-surface-mutedLight dark:text-surface-mutedDark'
                }`}
              >
                {t}
              </button>
            ))}
          </div>

          <div className="flex items-center space-x-1.5 text-[11px] text-surface-mutedLight dark:text-surface-mutedDark">
            <Lock size={13} />
            <span>Encrypted & 100% Private</span>
          </div>
        </div>

        {loading ? (
          <div className="p-12 text-center text-xs text-surface-mutedLight dark:text-surface-mutedDark">
            Loading photo gallery...
          </div>
        ) : filteredPhotos.length === 0 ? (
          <div className="p-12 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark text-center space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-primary/10 text-primary mx-auto flex items-center justify-center">
              <Camera size={24} />
            </div>
            <div>
              <h4 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
                No transformation photos found
              </h4>
              <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark mt-0.5">
                {selectedTag !== 'all'
                  ? `No photos tagged "${selectedTag}". Switch filters or upload a new photo.`
                  : 'Start your timeline today. Visual progress reinforces discipline.'}
              </p>
            </div>
            <button
              onClick={() => setShowAddModal(true)}
              className="px-4 py-2 rounded-xl gradient-btn-primary text-white text-xs font-bold inline-flex items-center space-x-1.5"
            >
              <Plus size={14} />
              <span>Capture Baseline Photo</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {filteredPhotos.map((photo) => (
              <div
                key={photo.id}
                className="rounded-2xl overflow-hidden bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark shadow-sm flex flex-col group"
              >
                <div className="relative aspect-[3/4] bg-black/10">
                  <img
                    src={photo.imageUrl}
                    alt={photo.notes || 'Progress Photo'}
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                  />
                  <span className="absolute top-2 right-2 px-2 py-0.5 rounded text-[10px] font-extrabold uppercase bg-black/60 text-white backdrop-blur-sm">
                    {photo.tag}
                  </span>
                </div>
                <div className="p-3">
                  <span className="text-[10px] text-primary dark:text-primary-light font-bold block">{photo.date}</span>
                  <span className="text-xs font-extrabold text-textPrimary-light dark:text-textPrimary-dark">{photo.weightKg} kg</span>
                  {photo.notes && (
                    <p className="text-[10px] text-surface-mutedLight dark:text-surface-mutedDark truncate mt-0.5">
                      {photo.notes}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Add Photo Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#252330] rounded-3xl p-6 max-w-md w-full shadow-2xl border border-surface-borderLight dark:border-surface-borderDark space-y-4">
            <h3 className="text-lg font-black text-textPrimary-light dark:text-textPrimary-dark">
              Upload Progress Photo
            </h3>
            <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark">
              Add your secure progress photo link or file directly from your camera/device.
            </p>

            <form onSubmit={handleAddPhoto} className="space-y-3">
              {/* Upload Mode Selector */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setUploadMode('file')}
                  className={`py-2 rounded-xl text-xs font-bold border transition-all ${
                    uploadMode === 'file'
                      ? 'border-primary bg-primary text-white shadow-sm'
                      : 'border-surface-borderLight dark:border-surface-borderDark text-surface-mutedLight'
                  }`}
                >
                  Device File / Camera
                </button>
                <button
                  type="button"
                  onClick={() => setUploadMode('url')}
                  className={`py-2 rounded-xl text-xs font-bold border transition-all ${
                    uploadMode === 'url'
                      ? 'border-primary bg-primary text-white shadow-sm'
                      : 'border-surface-borderLight dark:border-surface-borderDark text-surface-mutedLight'
                  }`}
                >
                  Remote Image URL
                </button>
              </div>

              {uploadMode === 'file' ? (
                <div>
                  <label className="block text-[11px] font-bold mb-1">Select Photo File</label>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleFileChange}
                    className="w-full text-xs file:mr-3 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-bold file:bg-primary file:text-white hover:file:opacity-90 cursor-pointer"
                  />
                  {imageUrl && (
                    <div className="mt-2 relative w-20 h-24 rounded-xl overflow-hidden border border-primary">
                      <img src={imageUrl} alt="Upload preview" className="w-full h-full object-cover" />
                    </div>
                  )}
                </div>
              ) : (
                <div>
                  <label className="block text-[11px] font-bold mb-1">Image URL</label>
                  <input
                    type="url"
                    value={imageUrl}
                    onChange={(e) => setImageUrl(e.target.value)}
                    placeholder="https://images.unsplash.com/..."
                    className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs"
                    required={uploadMode === 'url'}
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold mb-1">Perspective Tag</label>
                  <select
                    value={tag}
                    onChange={(e: any) => setTag(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
                  >
                    <option value="front">Front View</option>
                    <option value="side">Side View</option>
                    <option value="back">Back View</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold mb-1">Weight (kg: 25-350)</label>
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
              </div>

              <div>
                <label className="block text-[11px] font-bold mb-1">Session Notes</label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g., Week 4 check-in, morning fasted"
                  className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs"
                />
              </div>

              <div className="flex space-x-2 pt-3">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="flex-1 py-2.5 rounded-xl border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving || !imageUrl}
                  className="flex-1 py-2.5 rounded-xl gradient-btn-primary text-white text-xs font-bold disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save Photo Log'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
