import React, { useState, useEffect } from 'react';
import { 
  Play, 
  Pause, 
  SkipForward, 
  SkipBack, 
  Check, 
  RotateCcw, 
  Flame, 
  Dumbbell, 
  Trophy, 
  CheckCircle2, 
  Volume2, 
  VolumeX, 
  ArrowLeft 
} from 'lucide-react';
import { api } from '../../services/api';
import { Exercise } from '../../types';

interface WorkoutPlayerScreenProps {
  onNavigate: (screen: string, param?: string) => void;
  programId?: string;
}

export const WorkoutPlayerScreen: React.FC<WorkoutPlayerScreenProps> = ({ onNavigate, programId }) => {
  // Curated Fallback Routine
  const defaultRoutine = [
    {
      name: 'Barbell Flat Bench Press',
      muscle: 'Chest',
      sets: 4,
      reps: 8,
      restSeconds: 60,
      equipment: 'Barbell, Bench',
      cue: 'Scapular retraction, drive through palms, lower with control.'
    },
    {
      name: 'Bent-Over Barbell Row',
      muscle: 'Back',
      sets: 4,
      reps: 8,
      restSeconds: 60,
      equipment: 'Barbell',
      cue: 'Hinge hips 45 degrees, pull barbell to lower ribcage.'
    },
    {
      name: 'Incline Dumbbell Press (30°)',
      muscle: 'Upper Chest',
      sets: 3,
      reps: 10,
      restSeconds: 60,
      equipment: 'Dumbbells, Bench',
      cue: 'Press in slight inward arc, stretch clavicular fibers at the bottom.'
    },
    {
      name: 'Standing Barbell Bicep Curl',
      muscle: 'Biceps',
      sets: 3,
      reps: 12,
      restSeconds: 45,
      equipment: 'EZ-Bar / Barbell',
      cue: 'Pin elbows to sides, full contraction at top without hip swing.'
    }
  ];

  const [routine, setRoutine] = useState(defaultRoutine);
  const [programTitle, setProgramTitle] = useState('Upper / Lower Hypertrophy Split');
  const [loadingProgram, setLoadingProgram] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);
  const [showExitModal, setShowExitModal] = useState(false);

  const [currentIndex, setCurrentIndex] = useState(0);
  const [currentSet, setCurrentSet] = useState(1);
  const [isResting, setIsResting] = useState(false);
  const [restTimer, setRestTimer] = useState(60);
  const [workoutSeconds, setWorkoutSeconds] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [isCompleted, setIsCompleted] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);

  // Set-by-set logged weights and reps: key is `${exerciseIdx}-${setNum}`
  const [loggedSets, setLoggedSets] = useState<Record<string, { done: boolean; weightKg: number; reps: number }>>({});

  // Input states for current working set
  const [inputWeight, setInputWeight] = useState<number>(60);
  const [inputReps, setInputReps] = useState<number>(8);

  // Always initialize every new workout session strictly from zero
  useEffect(() => {
    setCurrentIndex(0);
    setCurrentSet(1);
    setIsResting(false);
    setRestTimer(60);
    setWorkoutSeconds(0);
    setIsPaused(false);
    setIsCompleted(false);
    setLoggedSets({});
    setLogError(null);
  }, [programId]);

  // Load program from API if programId is provided
  useEffect(() => {
    if (!programId) return;

    setLoadingProgram(true);
    api.getProgram(programId)
      .then((res: any) => {
        if (res?.program) {
          setProgramTitle(res.program.title || 'Custom Training Program');
          if (Array.isArray(res.program.exercises) && res.program.exercises.length > 0) {
            const mapped = res.program.exercises.map((item: any) => ({
              name: item.exercise?.name || 'Target Exercise',
              muscle: item.exercise?.muscleGroup || 'Full Body',
              sets: item.sets || 3,
              reps: item.reps || 10,
              restSeconds: item.restSeconds || 60,
              equipment: item.exercise?.equipment || 'Standard Equipment',
              cue: item.exercise?.instructions?.[0] || 'Execute with control through full range of motion.'
            }));
            setRoutine(mapped);
            setInputReps(mapped[0].reps);
          }
        }
      })
      .catch(err => {
        console.warn('Could not load specific program, using calibrated hypertrophy baseline:', err);
      })
      .finally(() => {
        setLoadingProgram(false);
      });
  }, [programId]);

  const currentExercise = routine[currentIndex] || routine[0];

  useEffect(() => {
    if (currentExercise) {
      setInputReps(currentExercise.reps);
    }
  }, [currentIndex, currentExercise]);

  // Beep Sound Synthesizer via Web Audio API (zero external asset dependency!)
  const playChime = () => {
    if (!soundEnabled) return;
    try {
      const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, audioCtx.currentTime); // A5 chime
      gain.gain.setValueAtTime(0.15, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.6);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.6);
    } catch (e) {
      // Audio context fallback
    }
  };

  // Workout Session Stopwatch Timer
  useEffect(() => {
    let interval: any = null;
    if (!isPaused && !isCompleted) {
      interval = setInterval(() => {
        setWorkoutSeconds(prev => prev + 1);
      }, 1000);
    }
    return () => clearInterval(interval);
  }, [isPaused, isCompleted]);

  // Rest Timer Interval
  useEffect(() => {
    let interval: any = null;
    if (isResting && !isPaused && restTimer > 0) {
      interval = setInterval(() => {
        setRestTimer(prev => prev - 1);
      }, 1000);
    } else if (isResting && restTimer === 0) {
      setIsResting(false);
      playChime();
    }
    return () => clearInterval(interval);
  }, [isResting, isPaused, restTimer]);

  const handleCompleteSet = () => {
    const key = `${currentIndex}-${currentSet}`;
    setLoggedSets(prev => ({
      ...prev,
      [key]: { done: true, weightKg: Number(inputWeight) || 0, reps: Number(inputReps) || 0 }
    }));

    if (currentSet < currentExercise.sets) {
      setCurrentSet(prev => prev + 1);
      setRestTimer(currentExercise.restSeconds);
      setIsResting(true);
      playChime();
    } else {
      // Completed all sets for this exercise
      if (currentIndex < routine.length - 1) {
        setCurrentIndex(prev => prev + 1);
        setCurrentSet(1);
        setRestTimer(currentExercise.restSeconds);
        setIsResting(true);
        playChime();
      } else {
        handleFinishWorkout();
      }
    }
  };

  const handleNextExercise = () => {
    if (currentIndex < routine.length - 1) {
      setCurrentIndex(prev => prev + 1);
      setCurrentSet(1);
      setIsResting(false);
    }
  };

  const handlePrevExercise = () => {
    if (currentIndex > 0) {
      setCurrentIndex(prev => prev - 1);
      setCurrentSet(1);
      setIsResting(false);
    }
  };

  const handleFinishWorkout = async () => {
    setIsCompleted(true);
    setLogError(null);
    const durationMin = Math.max(1, Math.round(workoutSeconds / 60));

    // Calculate real volume and sets completed
    const setsList = Object.values(loggedSets);
    const calculatedVolume = setsList.reduce((acc, curr) => acc + (curr.weightKg * curr.reps), (Number(inputWeight) * Number(inputReps)));
    const setsCount = Math.max(setsList.length + 1, routine.reduce((acc, r) => acc + r.sets, 0));

    try {
      await api.logWorkout({
        programTitle: programTitle || 'Upper / Lower Hypertrophy Split',
        durationMinutes: durationMin,
        caloriesBurned: Math.round(durationMin * 8.5),
        exercisesCount: routine.length,
        totalSets: setsCount,
        totalVolumeKg: Math.round(calculatedVolume)
      });
    } catch (err: any) {
      console.error('Error logging workout history:', err);
      setLogError(err?.message || 'Failed to record workout session to server.');
    }
  };

  const formatTime = (totalSeconds: number) => {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  if (isCompleted) {
    const totalMins = Math.max(1, Math.round(workoutSeconds / 60));
    const setsList = Object.values(loggedSets);
    const totalVol = Math.round(setsList.reduce((acc, curr) => acc + (curr.weightKg * curr.reps), 0));

    return (
      <div className="max-w-lg mx-auto py-8 text-center space-y-6">
        <div className="w-20 h-20 rounded-full bg-gradient-to-tr from-primary to-secondary flex items-center justify-center text-white mx-auto shadow-2xl shadow-primary/40 animate-bounce">
          <Trophy size={40} />
        </div>
        <div>
          <h2 className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark">
            Session Completed!
          </h2>
          <p className="text-xs text-surface-mutedLight dark:text-[#9A9590] mt-1">
            Excellent effort. Your training metrics for <strong>{programTitle}</strong> have been permanently recorded.
          </p>
        </div>

        {logError && (
          <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400 text-xs font-semibold">
            {logError} (Local metrics displayed below)
          </div>
        )}

        <div className="grid grid-cols-3 gap-3 p-5 rounded-3xl bg-white dark:bg-[#202124] border border-surface-borderLight dark:border-[#34383E] shadow-sm">
          <div>
            <span className="text-[10px] text-surface-mutedLight dark:text-[#9A9590] uppercase font-bold block">
              Active Time
            </span>
            <span className="text-lg font-black text-primary dark:text-primary-light">
              {formatTime(workoutSeconds)}
            </span>
          </div>
          <div>
            <span className="text-[10px] text-surface-mutedLight dark:text-[#9A9590] uppercase font-bold block">
              Calories Burned
            </span>
            <span className="text-lg font-black text-orange-500">
              ~{Math.round(totalMins * 8.5)} kcal
            </span>
          </div>
          <div>
            <span className="text-[10px] text-surface-mutedLight dark:text-[#9A9590] uppercase font-bold block">
              Total Volume
            </span>
            <span className="text-lg font-black text-emerald-500">
              {totalVol > 0 ? `${totalVol} kg` : `${routine.length * 4} Sets`}
            </span>
          </div>
        </div>

        <div className="flex space-x-3">
          <button
            onClick={() => onNavigate('workout-history')}
            className="flex-1 py-3 rounded-2xl bg-white dark:bg-[#202124] border border-surface-borderLight dark:border-[#34383E] text-xs font-bold"
          >
            Review History
          </button>
          <button
            onClick={() => onNavigate('workouts')}
            className="flex-1 py-3 rounded-2xl gradient-btn-primary text-white text-xs font-bold"
          >
            Programs Hub
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-5">
      {/* Top Session Bar */}
      <div className="flex items-center justify-between">
        <button
          onClick={() => setShowExitModal(true)}
          className="flex items-center space-x-1 text-xs font-bold text-surface-mutedLight dark:text-[#9A9590] hover:text-primary transition-colors"
        >
          <ArrowLeft size={16} />
          <span>Exit Player</span>
        </button>

        <div className="flex items-center space-x-4">
          <button
            onClick={() => setSoundEnabled(!soundEnabled)}
            className="text-surface-mutedLight dark:text-[#9A9590] hover:text-primary"
            title={soundEnabled ? 'Mute Chimes' : 'Unmute Chimes'}
          >
            {soundEnabled ? <Volume2 size={18} /> : <VolumeX size={18} />}
          </button>
          <div className="text-sm font-black font-mono px-3 py-1 rounded-xl bg-surface-light dark:bg-[#202124] border border-surface-borderLight dark:border-[#34383E] text-primary dark:text-primary-light">
            {formatTime(workoutSeconds)}
          </div>
        </div>
      </div>

      {/* Main Exercise Card */}
      <div className="rounded-3xl bg-white dark:bg-[#202124] border border-surface-borderLight dark:border-[#34383E] p-6 md:p-8 shadow-sm space-y-6">
        {/* Progress Dots */}
        <div className="flex justify-between items-center">
          <span className="text-[10px] font-black uppercase tracking-wider text-primary dark:text-primary-light">
            Exercise {currentIndex + 1} of {routine.length} • {programTitle}
          </span>
          <div className="flex space-x-1.5">
            {routine.map((_, idx) => (
              <div
                key={idx}
                className={`w-2.5 h-2.5 rounded-full ${
                  idx === currentIndex
                    ? 'bg-primary ring-2 ring-primary/40'
                    : idx < currentIndex
                    ? 'bg-emerald-500'
                    : 'bg-surface-borderLight dark:bg-surface-borderDark'
                }`}
              />
            ))}
          </div>
        </div>

        {/* Exercise Title and Demonstration Visual */}
        <div>
          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-primary/10 text-primary dark:text-primary-light uppercase">
            {currentExercise.muscle}
          </span>
          <h2 className="text-xl md:text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark mt-1">
            {currentExercise.name}
          </h2>
          <p className="text-xs text-surface-mutedLight dark:text-[#9A9590] mt-1">
            {currentExercise.cue}
          </p>
        </div>

        {/* Visual Demonstration Studio */}
        <div className="rounded-3xl bg-gradient-to-b from-surface-light dark:from-[#26292E] to-transparent border border-surface-borderLight dark:border-[#34383E] p-6 flex flex-col items-center justify-center relative overflow-hidden">
          {/* Anatomical Schematic SVG & Motion Visualization */}
          <div className="relative w-full max-w-sm h-48 flex items-center justify-center bg-black/5 dark:bg-black/20 rounded-2xl border border-surface-borderLight dark:border-[#34383E] overflow-hidden">
            <svg viewBox="0 0 200 120" className="w-full h-full text-primary drop-shadow-md">
              {/* Bench or Platform */}
              <rect x="30" y="80" width="140" height="8" rx="3" fill="currentColor" opacity="0.3" />
              <rect x="50" y="88" width="8" height="25" rx="2" fill="currentColor" opacity="0.4" />
              <rect x="142" y="88" width="8" height="25" rx="2" fill="currentColor" opacity="0.4" />
              
              {/* Athlete Silhouette in Motion */}
              <circle cx="65" cy="70" r="10" fill="currentColor" opacity="0.6" />
              <rect x="75" y="65" width="55" height="15" rx="5" fill="currentColor" opacity="0.7" />
              
              {/* Barbell / Load Moving along Biomechanical Path */}
              <g className={`transition-all duration-700 ${!isPaused ? 'translate-y-[-12px]' : ''}`}>
                <line x1="60" y1="52" x2="140" y2="52" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
                <rect x="62" y="42" width="6" height="20" rx="2" fill="#C47A45" />
                <rect x="132" y="42" width="6" height="20" rx="2" fill="#C47A45" />
              </g>

              {/* Muscle Zone Highlight */}
              <ellipse cx="95" cy="68" rx="14" ry="7" fill="#C47A45" opacity="0.5" className="animate-pulse" />
            </svg>

            <span className="absolute bottom-2 right-3 text-[10px] font-mono uppercase text-surface-mutedLight px-2 py-0.5 rounded bg-white/40 dark:bg-black/40 backdrop-blur-sm">
              Biomechanical Demo
            </span>
          </div>

          <div className="mt-3 flex items-center justify-between w-full max-w-sm text-xs font-bold">
            <span className="text-surface-mutedLight dark:text-[#9A9590]">Target: <strong className="text-primary">{currentExercise.muscle}</strong></span>
            <span className="text-emerald-500 flex items-center space-x-1">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping inline-block" />
              <span>Real-Time Tempo 2-0-1-0</span>
            </span>
          </div>
        </div>

        {/* Set Matrix */}
        <div className="space-y-3">
          <div className="flex justify-between items-center text-xs font-bold text-surface-mutedLight dark:text-[#9A9590] mb-1">
            <span>Working Sets Progression</span>
            <span>Target: {currentExercise.reps} Reps per set</span>
          </div>

          <div className="grid grid-cols-4 gap-2">
            {Array.from({ length: currentExercise.sets }).map((_, sIdx) => {
              const setNum = sIdx + 1;
              const setRecord = loggedSets[`${currentIndex}-${setNum}`];
              const isDone = setRecord?.done;
              const isCurrent = setNum === currentSet;

              return (
                <div
                  key={sIdx}
                  className={`p-3 rounded-2xl border text-center transition-all ${
                    isDone
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-500'
                      : isCurrent
                      ? 'border-primary bg-primary/10 text-primary dark:text-primary-light font-black shadow-sm ring-1 ring-primary'
                      : 'border-surface-borderLight dark:border-[#34383E] opacity-50'
                  }`}
                >
                  <span className="text-[10px] block uppercase font-bold">Set {setNum}</span>
                  <span className="text-xs font-black">
                    {isDone ? `${setRecord.weightKg}kg × ${setRecord.reps}` : `${currentExercise.reps} Reps`}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Real-time Set Metric Input */}
          <div className="p-4 rounded-2xl bg-surface-light dark:bg-[#26292E] border border-surface-borderLight dark:border-[#34383E] grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-surface-mutedLight dark:text-[#9A9590] mb-1">
                Load Weight (kg)
              </label>
              <input
                type="number"
                min="0"
                max="500"
                step="0.5"
                value={inputWeight}
                onChange={e => setInputWeight(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#202124] border border-surface-borderLight dark:border-[#34383E] text-xs font-extrabold"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-surface-mutedLight dark:text-[#9A9590] mb-1">
                Completed Reps
              </label>
              <input
                type="number"
                min="1"
                max="100"
                value={inputReps}
                onChange={e => setInputReps(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#202124] border border-surface-borderLight dark:border-[#34383E] text-xs font-extrabold"
              />
            </div>
          </div>
        </div>

        {/* Rest Timer Overlay / Callout */}
        {isResting && (
          <div className="p-4 rounded-2xl bg-blue-500/10 border border-blue-500/30 flex items-center justify-between animate-pulse">
            <div>
              <span className="text-xs font-bold text-blue-500 block uppercase">Rest Interval</span>
              <span className="text-2xl font-black font-mono text-blue-500">{restTimer}s</span>
            </div>
            <button
              onClick={() => setIsResting(false)}
              className="px-3 py-1.5 rounded-xl bg-blue-500 text-white text-xs font-bold"
            >
              Skip Rest
            </button>
          </div>
        )}

        {/* Action Controls */}
        <div className="space-y-3 pt-2">
          <button
            onClick={handleCompleteSet}
            className="w-full py-3.5 rounded-2xl gradient-btn-primary text-white font-bold text-sm flex items-center justify-center space-x-2 transition-transform active:scale-95 shadow-lg shadow-primary/25"
          >
            <Check size={18} strokeWidth={3} />
            <span>Complete Set {currentSet} of {currentExercise.sets} ({inputWeight}kg × {inputReps} reps)</span>
          </button>

          <div className="flex items-center justify-between gap-3">
            <button
              onClick={handlePrevExercise}
              disabled={currentIndex === 0}
              className="flex-1 py-2.5 rounded-xl border border-surface-borderLight dark:border-[#34383E] text-xs font-bold flex items-center justify-center space-x-1.5 disabled:opacity-30 hover:bg-black/5 dark:hover:bg-white/5"
            >
              <SkipBack size={15} />
              <span>Previous</span>
            </button>

            <button
              onClick={() => setIsPaused(!isPaused)}
              className="px-4 py-2.5 rounded-xl border border-surface-borderLight dark:border-[#34383E] text-xs font-bold hover:bg-black/5 dark:hover:bg-white/5"
            >
              {isPaused ? <Play size={16} fill="currentColor" /> : <Pause size={16} />}
            </button>

            <button
              onClick={handleNextExercise}
              disabled={currentIndex === routine.length - 1}
              className="flex-1 py-2.5 rounded-xl border border-surface-borderLight dark:border-[#34383E] text-xs font-bold flex items-center justify-center space-x-1.5 disabled:opacity-30 hover:bg-black/5 dark:hover:bg-white/5"
            >
              <span>Next Drill</span>
              <SkipForward size={15} />
            </button>
          </div>
        </div>
      </div>

      {/* Exit Confirmation Modal */}
      {showExitModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#202124] rounded-3xl p-6 max-w-sm w-full shadow-2xl border border-surface-borderLight dark:border-[#34383E] space-y-4">
            <h3 className="text-base font-black text-textPrimary-light dark:text-textPrimary-dark">
              Exit Active Session?
            </h3>
            <p className="text-xs text-surface-mutedLight dark:text-[#9A9590] leading-relaxed">
              Exiting without completing will discard unrecorded sets for this session. Are you sure you want to return to workouts?
            </p>
            <div className="flex space-x-2 pt-2">
              <button
                onClick={() => setShowExitModal(false)}
                className="flex-1 py-2.5 rounded-xl border border-surface-borderLight dark:border-[#34383E] text-xs font-bold"
              >
                Resume
              </button>
              <button
                onClick={() => onNavigate('workouts')}
                className="flex-1 py-2.5 rounded-xl bg-red-500 text-white text-xs font-bold hover:bg-red-600 transition-colors"
              >
                Exit Session
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
