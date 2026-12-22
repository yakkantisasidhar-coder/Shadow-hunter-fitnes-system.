import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Send, Sparkles, User, Bot, AlertCircle, Trash2, RefreshCw, Shield, HelpCircle } from 'lucide-react';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { ChatMessage } from '../../types';

interface AiCoachScreenProps {
  onNavigate?: (screen: string) => void;
}

interface AiEngineStatus {
  configured: boolean;
  model: string;
  engine: string;
  liveGeminiBlocked: boolean;
  status: string;
  userRole: string;
  contextType: string;
  rateLimitRemaining?: number;
}

export const AiCoachScreen: React.FC<AiCoachScreenProps> = () => {
  const { user } = useAuth();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [aiStatus, setAiStatus] = useState<AiEngineStatus | null>(null);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const fetchStatusAndHistory = async () => {
    try {
      const [statusRes, historyRes] = await Promise.all([
        api.getAiStatus().catch(() => null),
        api.getChatHistory().catch(() => ({ history: [] }))
      ]);

      if (statusRes) setAiStatus(statusRes);
      if (historyRes?.history) setMessages(historyRes.history);
    } catch (err) {
      console.error('Failed to load AI coach context:', err);
    }
  };

  useEffect(() => {
    fetchStatusAndHistory();
  }, [user]);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, loading]);

  // Role-Specific Dynamic Prompts
  const suggestedPrompts = useMemo(() => {
    const cType = aiStatus?.contextType || user?.role || 'athlete';

    switch (cType) {
      case 'super_admin':
        return [
          'Provide platform-wide compliance overview and facility benchmark',
          'What are key indicators of multi-tenant security health?',
          'How should we audit cross-gym access and authorization logs?',
          'Analyze platform subscription churn trends'
        ];
      case 'gym_owner':
        return [
          'What are top member retention strategies for my fitness center?',
          'How should I optimize peak hours equipment and floor distribution?',
          'How to structure tiered 12-session and 24-session PT packages?',
          'What automated communication reduces 30-day member drop-off?'
        ];
      case 'trainer':
        return [
          'How should I structure a 4-week periodized split for my assigned students?',
          'What are key biomechanical form cues for beginner deadlifts?',
          'How do I assess recovery when a client plateaus on compound lifts?',
          'Recommend active recovery protocols between intense sessions'
        ];
      case 'gym_member':
        return [
          'Design an optimal 4-day barbell split utilizing gym equipment',
          'How much daily protein do I need based on my bodyweight?',
          'What is the ideal warm-up protocol before heavy barbell squats?',
          'What should I eat 60 minutes before my gym training session?'
        ];
      default:
        return [
          'What is my optimal daily protein and calorie target?',
          'How to safely apply progressive overload to barbell squats?',
          'Design an express 30-minute chest and push hypertrophy session',
          'What should I eat 60 minutes before training?'
        ];
    }
  }, [aiStatus, user]);

  const roleBadgeInfo = useMemo(() => {
    const cType = aiStatus?.contextType || user?.role || 'athlete';
    switch (cType) {
      case 'super_admin':
        return { label: 'Platform Super Host Context', color: 'bg-purple-500/10 text-purple-500 border-purple-500/20' };
      case 'gym_owner':
        return { label: 'Facility Owner Context (Scoped to Your Gym)', color: 'bg-blue-500/10 text-blue-500 border-blue-500/20' };
      case 'trainer':
        return { label: 'Athletic Trainer Context (Assigned Roster Only)', color: 'bg-amber-500/10 text-amber-500 border-amber-500/20' };
      case 'gym_member':
        return { label: 'Gym Member Athlete Context', color: 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20' };
      default:
        return { label: 'Individual Athlete Context', color: 'bg-primary/10 text-primary border-primary/20' };
    }
  }, [aiStatus, user]);

  const handleSend = async (textToSend?: string) => {
    const prompt = (textToSend || input).trim();
    if (!prompt || loading) return;

    if (prompt.length < 2) {
      setError('Please enter a longer question.');
      return;
    }

    const userMsg: ChatMessage = {
      id: `local-${Date.now()}`,
      role: 'user',
      content: prompt,
      timestamp: new Date().toISOString()
    };

    setMessages(prev => [...prev, userMsg]);
    setInput('');
    setLoading(true);
    setError('');

    try {
      const res = await api.sendChatMessage(prompt);
      if (res?.reply) {
        setMessages(prev => [...prev, res.reply]);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to receive coach response. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleClearHistory = async () => {
    setShowClearConfirm(false);
    setLoading(true);
    setError('');
    try {
      const res = await api.clearChatHistory();
      if (res?.history) {
        setMessages(res.history);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to reset conversation history.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto h-[calc(100vh-140px)] flex flex-col space-y-3">
      {/* Header Info Banner */}
      <div className="p-4 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm">
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-primary to-secondary flex items-center justify-center text-white shadow-md shadow-primary/25 shrink-0">
            <Sparkles size={20} />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <h3 className="text-sm font-black text-textPrimary-light dark:text-textPrimary-dark">
                SHADOW HUNTER AI Performance Copilot
              </h3>
              <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full border ${roleBadgeInfo.color}`}>
                {roleBadgeInfo.label}
              </span>
            </div>
            <p className="text-[11px] text-surface-mutedLight dark:text-surface-mutedDark mt-0.5">
              Calibrated to: {user?.fullName || 'Athlete'} &bull; Goal: {user?.fitnessGoal?.replace('_', ' ').toUpperCase() || 'GENERAL FITNESS'}
            </p>
          </div>
        </div>

        <div className="flex items-center space-x-2">
          {/* Honest Live Status Badge */}
          {aiStatus?.configured ? (
            <span className="text-[10px] font-bold px-2.5 py-1 rounded-xl bg-emerald-500/10 text-emerald-500 border border-emerald-500/20 flex items-center space-x-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block animate-pulse" />
              <span>Gemini AI Active</span>
            </span>
          ) : (
            <span className="text-[10px] font-bold px-2.5 py-1 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 flex items-center space-x-1">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 inline-block" />
              <span>Deterministic Coach &bull; Live Gemini Key Pending</span>
            </span>
          )}

          {/* Clear History Button */}
          <button
            onClick={() => setShowClearConfirm(true)}
            className="p-2 rounded-xl border border-surface-borderLight dark:border-surface-borderDark text-surface-mutedLight dark:text-surface-mutedDark hover:text-red-500 hover:border-red-500/30 transition-colors"
            title="Reset Conversation"
          >
            <Trash2 size={16} />
          </button>
        </div>
      </div>

      {/* Messages Scroll Area */}
      <div className="flex-1 overflow-y-auto p-4 md:p-6 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark space-y-4 shadow-sm">
        {messages.map((msg) => {
          const isUser = msg.role === 'user';
          return (
            <div
              key={msg.id}
              className={`flex items-start space-x-3 ${isUser ? 'flex-row-reverse space-x-reverse' : ''}`}
            >
              <div
                className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 text-xs font-bold ${
                  isUser
                    ? 'bg-primary text-white shadow-sm'
                    : 'bg-primary/10 text-primary dark:text-primary-light ring-1 ring-primary/30'
                }`}
              >
                {isUser ? <User size={15} /> : <Bot size={15} />}
              </div>

              <div
                className={`max-w-[85%] rounded-3xl p-4 text-xs leading-relaxed ${
                  isUser
                    ? 'bg-primary text-white rounded-tr-none shadow-md shadow-primary/20'
                    : 'bg-surface-light dark:bg-[#1b1926] text-textPrimary-light dark:text-textPrimary-dark rounded-tl-none border border-surface-borderLight dark:border-surface-borderDark'
                }`}
              >
                <div className="whitespace-pre-wrap font-medium">
                  {msg.content}
                </div>
                <span className={`block text-[9px] mt-2 opacity-60 text-right ${isUser ? 'text-white' : ''}`}>
                  {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
            </div>
          );
        })}

        {loading && (
          <div className="flex items-center space-x-3">
            <div className="w-8 h-8 rounded-full bg-primary/10 text-primary flex items-center justify-center ring-1 ring-primary/30">
              <Bot size={15} />
            </div>
            <div className="px-4 py-3 rounded-2xl bg-surface-light dark:bg-[#1b1926] rounded-tl-none flex items-center space-x-1.5 border border-surface-borderLight dark:border-surface-borderDark">
              <span className="w-2 h-2 rounded-full bg-primary animate-bounce" />
              <span className="w-2 h-2 rounded-full bg-primary animate-bounce [animation-delay:0.2s]" />
              <span className="w-2 h-2 rounded-full bg-primary animate-bounce [animation-delay:0.4s]" />
            </div>
          </div>
        )}

        {error && (
          <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400 text-xs font-semibold flex items-center space-x-2">
            <AlertCircle size={16} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Suggested Prompts Strip */}
      <div className="flex items-center space-x-2 overflow-x-auto pb-1 scrollbar-none">
        {suggestedPrompts.map((prompt, i) => (
          <button
            key={i}
            onClick={() => handleSend(prompt)}
            className="px-3 py-1.5 rounded-xl text-[11px] font-semibold bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark hover:border-primary text-surface-mutedLight dark:text-surface-mutedDark hover:text-primary whitespace-nowrap transition-colors"
          >
            {prompt}
          </button>
        ))}
      </div>

      {/* Input Form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleSend();
        }}
        className="flex items-center space-x-2"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask for custom workouts, macro targets, student periodization, or gym analytics..."
          className="flex-1 px-4 py-3 rounded-2xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark text-xs font-medium focus:outline-none focus:ring-2 focus:ring-primary shadow-sm"
        />
        <button
          type="submit"
          disabled={!input.trim() || loading}
          className="p-3 rounded-2xl gradient-btn-primary text-white disabled:opacity-40 transition-transform active:scale-95 shadow-md shadow-primary/20 cursor-pointer"
        >
          <Send size={16} />
        </button>
      </form>

      {/* Health & Clinical Disclaimer */}
      <p className="text-[10px] text-center text-surface-mutedLight dark:text-surface-mutedDark opacity-75">
        Educational athletic and operational guidance only. Not medical diagnosis or prescription. Multi-tenant privacy boundaries strictly enforced.
      </p>

      {/* Clear Conversation Confirmation Modal */}
      {showClearConfirm && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#252330] rounded-3xl p-6 max-w-sm w-full shadow-2xl border border-surface-borderLight dark:border-surface-borderDark space-y-4">
            <h3 className="text-base font-black text-textPrimary-light dark:text-textPrimary-dark">
              Reset Conversation?
            </h3>
            <p className="text-xs text-surface-mutedLight dark:text-surface-mutedDark leading-relaxed">
              This will clear your current chat history and restart your AI coach calibration session. This cannot be undone.
            </p>
            <div className="flex space-x-2 pt-2">
              <button
                type="button"
                onClick={() => setShowClearConfirm(false)}
                className="flex-1 py-2.5 rounded-xl border border-surface-borderLight dark:border-surface-borderDark text-xs font-bold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleClearHistory}
                className="flex-1 py-2.5 rounded-xl bg-red-500 text-white text-xs font-bold hover:bg-red-600 transition-colors"
              >
                Reset Chat
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
