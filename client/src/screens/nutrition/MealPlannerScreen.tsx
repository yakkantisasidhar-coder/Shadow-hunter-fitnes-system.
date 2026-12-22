import React, { useState, useMemo, useEffect } from 'react';
import { Calendar, Plus, ChevronRight, Apple, Check, Sparkles, AlertCircle, CheckCircle2 } from 'lucide-react';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';

interface MealPlannerScreenProps {
  onNavigate: (screen: string) => void;
}

interface PlannedMeal {
  name: string;
  cals: number;
  protein: number;
  carbs: number;
  fat: number;
  items: string[];
}

export const MealPlannerScreen: React.FC<MealPlannerScreenProps> = ({ onNavigate }) => {
  const { user } = useAuth();
  const [selectedDay, setSelectedDay] = useState('Today');
  const [loggingMeal, setLoggingMeal] = useState<string | null>(null);
  const [logSuccess, setLogSuccess] = useState<string | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const [showAddCustomModal, setShowAddCustomModal] = useState(false);

  // Custom meal modal state
  const [customCategory, setCustomCategory] = useState<'breakfast' | 'lunch' | 'dinner' | 'snacks'>('breakfast');
  const [customName, setCustomName] = useState('');
  const [customCals, setCustomCals] = useState<number>(450);
  const [customProtein, setCustomProtein] = useState<number>(35);
  const [customCarbs, setCustomCarbs] = useState<number>(45);
  const [customFat, setCustomFat] = useState<number>(12);
  const [customIngredients, setCustomIngredients] = useState('');

  const days = ['Today', 'Tomorrow', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

  const defaultMeals: Record<string, PlannedMeal> = {
    breakfast: {
      name: 'Power Protein Oats Bowl',
      cals: 520,
      protein: 38,
      carbs: 65,
      fat: 11,
      items: ['Rolled Oats (80g)', 'Whey Isolate Vanilla (30g)', 'Fresh Blueberries (50g)', 'Chia Seeds (10g)']
    },
    lunch: {
      name: 'Mediterranean Salmon & Quinoa',
      cals: 680,
      protein: 48,
      carbs: 62,
      fat: 22,
      items: ['Baked Atlantic Salmon (180g)', 'Cooked Quinoa (150g)', 'Steamed Asparagus', 'Extra Virgin Olive Oil']
    },
    dinner: {
      name: 'Grilled Herb Chicken & Sweet Potato',
      cals: 620,
      protein: 54,
      carbs: 58,
      fat: 14,
      items: ['Grilled Chicken Breast (220g)', 'Roasted Sweet Potato (200g)', 'Steamed Broccoli & Garlic']
    },
    snacks: {
      name: 'High-Protein Greek Yogurt Parfait',
      cals: 280,
      protein: 26,
      carbs: 22,
      fat: 7,
      items: ['Greek Yogurt 0% (200g)', 'Crushed Raw Almonds (15g)', 'Raw Honey (1 tsp)']
    }
  };

  // State with local persistence per day
  const [plannedMeals, setPlannedMeals] = useState<Record<string, Record<string, PlannedMeal>>>(() => {
    try {
      const saved = localStorage.getItem(`shadow_meal_plan_${user?.id || 'guest'}`);
      if (saved) return JSON.parse(saved);
    } catch (e) {
      // fallback
    }
    const initial: Record<string, Record<string, PlannedMeal>> = {};
    days.forEach(d => {
      initial[d] = { ...defaultMeals };
    });
    return initial;
  });

  const savePlansToStorage = (updated: Record<string, Record<string, PlannedMeal>>) => {
    setPlannedMeals(updated);
    try {
      localStorage.setItem(`shadow_meal_plan_${user?.id || 'guest'}`, JSON.stringify(updated));
    } catch (e) {}
  };

  const currentDayMeals = plannedMeals[selectedDay] || defaultMeals;

  // Day total calculations
  const dayTotals = useMemo(() => {
    const meals = Object.values(currentDayMeals);
    const totalCals = meals.reduce((acc, m) => acc + m.cals, 0);
    const totalProtein = meals.reduce((acc, m) => acc + m.protein, 0);
    const totalCarbs = meals.reduce((acc, m) => acc + m.carbs, 0);
    const totalFat = meals.reduce((acc, m) => acc + m.fat, 0);
    return { totalCals, totalProtein, totalCarbs, totalFat };
  }, [currentDayMeals]);

  // Target values based on user profile or calibrated baseline
  const dailyTargetCalories = user?.targetWeight ? Math.round(user.targetWeight * 28) : 2100;
  const targetProtein = user?.currentWeight ? Math.round(user.currentWeight * 2) : 160;

  const handleDirectLogMeal = async (catKey: string, meal: PlannedMeal) => {
    setLoggingMeal(catKey);
    setLogError(null);
    setLogSuccess(null);

    try {
      await api.logFood({
        mealType: catKey as any,
        name: meal.name,
        calories: meal.cals,
        proteinGrams: meal.protein,
        carbsGrams: meal.carbs,
        fatGrams: meal.fat,
        servingSize: '1 planned meal serving'
      });
      setLogSuccess(`Successfully logged ${meal.name} directly to today's diary!`);
      setTimeout(() => setLogSuccess(null), 4000);
    } catch (err: any) {
      console.error('Error direct logging meal:', err);
      setLogError(err?.message || 'Failed to log planned meal to server.');
    } finally {
      setLoggingMeal(null);
    }
  };

  const handleAddCustomMeal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customName.trim()) return;

    const items = customIngredients.split(',').map(s => s.trim()).filter(Boolean);
    const newMeal: PlannedMeal = {
      name: customName.trim(),
      cals: Math.max(0, Number(customCals) || 0),
      protein: Math.max(0, Number(customProtein) || 0),
      carbs: Math.max(0, Number(customCarbs) || 0),
      fat: Math.max(0, Number(customFat) || 0),
      items: items.length > 0 ? items : ['Custom athlete meal recipe']
    };

    const updated = {
      ...plannedMeals,
      [selectedDay]: {
        ...currentDayMeals,
        [customCategory]: newMeal
      }
    };
    savePlansToStorage(updated);
    setShowAddCustomModal(false);
    setCustomName('');
    setCustomIngredients('');
  };

  return (
    <div className="space-y-6">
      {/* Title */}
      <div className="flex flex-col md:flex-row justify-between md:items-center gap-4">
        <div>
          <h2 className="text-2xl font-black text-textPrimary-light dark:text-textPrimary-dark">
            Weekly Meal Planner
          </h2>
          <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark mt-1">
            Structured meal prep strategy to hit exact protein, carbohydrate, and caloric budgets.
          </p>
        </div>

        <div className="flex items-center space-x-2">
          <button
            onClick={() => setShowAddCustomModal(true)}
            className="px-4 py-2.5 rounded-xl border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
          >
            + Customize Plan
          </button>
          <button
            onClick={() => onNavigate('food-log')}
            className="px-4 py-2.5 rounded-xl gradient-btn-primary text-white text-xs font-bold"
          >
            + Log Custom Food
          </button>
        </div>
      </div>

      {/* Notifications */}
      {logSuccess && (
        <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-500 text-xs font-bold flex items-center space-x-2">
          <CheckCircle2 size={16} className="shrink-0" />
          <span>{logSuccess}</span>
        </div>
      )}

      {logError && (
        <div className="p-4 rounded-2xl bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400 text-xs font-semibold flex items-center space-x-2">
          <AlertCircle size={16} className="shrink-0" />
          <span>{logError}</span>
        </div>
      )}

      {/* Daily Macro Budget Comparison Bar */}
      <div className="p-5 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark shadow-sm space-y-3">
        <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-2">
          <div>
            <span className="text-[10px] font-black uppercase tracking-wider text-surface-mutedLight dark:text-surface-mutedDark block">
              {selectedDay} &bull; Daily Macro Allocation
            </span>
            <span className="text-base font-black text-textPrimary-light dark:text-textPrimary-dark">
              {dayTotals.totalCals} / {dailyTargetCalories} kcal Planned
            </span>
          </div>
          <div className="flex items-center space-x-4 text-xs font-extrabold">
            <span className="text-primary dark:text-primary-light">Protein: {dayTotals.totalProtein}g / {targetProtein}g</span>
            <span className="text-indigo-400">Carbs: {dayTotals.totalCarbs}g</span>
            <span className="text-amber-500">Fat: {dayTotals.totalFat}g</span>
          </div>
        </div>

        {/* Progress Fill Bar */}
        <div className="h-2 rounded-full bg-surface-borderLight dark:bg-surface-borderDark overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-500 ${
              dayTotals.totalCals > dailyTargetCalories ? 'bg-orange-500' : 'bg-primary'
            }`}
            style={{ width: `${Math.min(100, Math.round((dayTotals.totalCals / dailyTargetCalories) * 100))}%` }}
          />
        </div>
      </div>

      {/* Day Selector */}
      <div className="flex items-center space-x-2 overflow-x-auto pb-2 scrollbar-none">
        {days.map((day) => {
          const isSelected = selectedDay === day;
          return (
            <button
              key={day}
              onClick={() => setSelectedDay(day)}
              className={`px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all ${
                isSelected
                  ? 'bg-primary text-white shadow-md shadow-primary/25 scale-105'
                  : 'bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark text-surface-mutedLight dark:text-surface-mutedDark hover:border-primary/40'
              }`}
            >
              {day}
            </button>
          );
        })}
      </div>

      {/* Planned Meals Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {Object.entries(currentDayMeals).map(([catKey, meal]) => (
          <div
            key={catKey}
            className="p-5 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark shadow-sm flex flex-col justify-between"
          >
            <div>
              <div className="flex justify-between items-center mb-2">
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-primary/10 text-primary dark:text-primary-light uppercase">
                  {catKey}
                </span>
                <span className="text-xs font-bold text-orange-500">
                  {meal.cals} kcal
                </span>
              </div>

              <h4 className="text-base font-black text-textPrimary-light dark:text-textPrimary-dark">
                {meal.name}
              </h4>

              <div className="flex items-center space-x-3 text-xs font-bold text-surface-mutedLight dark:text-surface-mutedDark mt-1">
                <span>P: {meal.protein}g</span>
                <span>&bull;</span>
                <span>C: {meal.carbs}g</span>
                <span>&bull;</span>
                <span>F: {meal.fat}g</span>
              </div>

              <div className="mt-3 p-3 rounded-2xl bg-surface-light dark:bg-[#1b1926] space-y-1">
                <span className="text-[10px] uppercase font-bold text-surface-mutedLight dark:text-surface-mutedDark block">
                  Ingredients / Portions:
                </span>
                {meal.items.map((item, idx) => (
                  <div key={idx} className="text-xs text-textPrimary-light dark:text-textPrimary-dark flex items-center space-x-1.5">
                    <span className="text-primary font-bold">&bull;</span>
                    <span>{item}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-4 pt-3 border-t border-surface-borderLight dark:border-surface-borderDark flex justify-between items-center">
              <span className="text-[11px] font-semibold text-emerald-500 flex items-center space-x-1">
                <Check size={14} />
                <span>Macro Aligned</span>
              </span>
              <button
                disabled={loggingMeal === catKey}
                onClick={() => handleDirectLogMeal(catKey, meal)}
                className="px-3 py-1.5 rounded-xl bg-primary/10 text-primary dark:text-primary-light text-xs font-bold hover:bg-primary hover:text-white transition-all disabled:opacity-50"
              >
                {loggingMeal === catKey ? 'Logging...' : 'Log This Meal →'}
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Customize Plan Modal */}
      {showAddCustomModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#252330] rounded-3xl p-6 max-w-md w-full shadow-2xl border border-surface-borderLight dark:border-surface-borderDark space-y-4">
            <h3 className="text-base font-black text-textPrimary-light dark:text-textPrimary-dark">
              Customize Meal for {selectedDay}
            </h3>
            <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark">
              Replace or customize your planned meal macros for this specific training day.
            </p>

            <form onSubmit={handleAddCustomMeal} className="space-y-3">
              <div>
                <label className="block text-[11px] font-bold mb-1">Target Meal Slot</label>
                <select
                  value={customCategory}
                  onChange={(e: any) => setCustomCategory(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold capitalize"
                >
                  <option value="breakfast">Breakfast</option>
                  <option value="lunch">Lunch</option>
                  <option value="dinner">Dinner</option>
                  <option value="snacks">Snacks</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold mb-1">Meal Title</label>
                <input
                  type="text"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="e.g., Lean Turkey Meatballs & Rice"
                  className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-semibold"
                  required
                />
              </div>

              <div className="grid grid-cols-4 gap-2">
                <div>
                  <label className="block text-[10px] font-bold mb-1 text-orange-500">Cals</label>
                  <input
                    type="number"
                    min="0"
                    value={customCals}
                    onChange={(e) => setCustomCals(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold mb-1 text-primary">Protein</label>
                  <input
                    type="number"
                    min="0"
                    value={customProtein}
                    onChange={(e) => setCustomProtein(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold mb-1 text-indigo-400">Carbs</label>
                  <input
                    type="number"
                    min="0"
                    value={customCarbs}
                    onChange={(e) => setCustomCarbs(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold mb-1 text-amber-500">Fat</label>
                  <input
                    type="number"
                    min="0"
                    value={customFat}
                    onChange={(e) => setCustomFat(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold mb-1">Ingredients (comma-separated)</label>
                <input
                  type="text"
                  value={customIngredients}
                  onChange={(e) => setCustomIngredients(e.target.value)}
                  placeholder="Lean Ground Turkey (200g), Jasmine Rice (150g), Broccoli"
                  className="w-full px-3 py-2 rounded-xl bg-surface-light dark:bg-[#1b1926] border border-surface-borderLight dark:border-surface-borderDark text-xs"
                />
              </div>

              <div className="flex space-x-2 pt-3">
                <button
                  type="button"
                  onClick={() => setShowAddCustomModal(false)}
                  className="flex-1 py-2.5 rounded-xl border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 py-2.5 rounded-xl gradient-btn-primary text-white text-xs font-bold"
                >
                  Save to Plan
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
