import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Send,
  Sparkles,
  User,
  Bot,
  AlertCircle,
  Trash2,
  RefreshCw,
  Paperclip,
  Image as ImageIcon,
  X,
  Copy,
  Check,
  Square,
  Download
} from 'lucide-react';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { ChatMessage } from '../../types';

interface AiCoachScreenProps {
  onNavigate?: (screen: string) => void;
}

interface AiEngineStatus {
  configured: boolean;
  visionSupported?: boolean;
  imageGenConfigured?: boolean;
  model: string;
  imageModel?: string;
  engine: string;
  liveGeminiBlocked: boolean;
  status: string;
  userRole: string;
  contextType: string;
}

interface DisplayMessage extends ChatMessage {
  attachedImage?: string;
  generatedImage?: string;
  isError?: boolean;
}

export const AiCoachScreen: React.FC<AiCoachScreenProps> = () => {
  const { user } = useAuth();
  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  const [input, setInput] = useState('');
  const [attachedImage, setAttachedImage] = useState<string | null>(null);
  const [mode, setMode] = useState<'chat' | 'image'>('chat');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [aiStatus, setAiStatus] = useState<AiEngineStatus | null>(null);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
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
      console.error('Failed to load AI assistant:', err);
    }
  };

  useEffect(() => {
    fetchStatusAndHistory();
  }, [user?.id]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  const suggestedPrompts = useMemo(() => {
    if (mode === 'image') {
      return [
        'Modern dark navy and electric blue gym motivation poster, minimal luxury aesthetic',
        'Futuristic strength training banner with metallic silver barbell lighting',
        'Clean high-protein meal prep photography flat-lay on dark slate',
        'Minimalist athletic club emblem background with subtle gold rim light'
      ];
    }
    const cType = aiStatus?.contextType || user?.role || 'athlete';
    if (cType === 'super_admin') {
      return [
        'Explain multi-tenant Row Level Security best practices',
        'Summarize strategies for SaaS gym retention & billing',
        'Help me write a concise SQL query for monthly revenue',
        'Explain how JWT expiration and token revocation work'
      ];
    }
    if (cType === 'gym_owner') {
      return [
        'Write a 30-day member retention plan for my gym',
        'How should I price 12-session and 24-session PT packages?',
        'Draft a professional WhatsApp reminder for expiring memberships',
        'Explain how compound interest works for business savings'
      ];
    }
    if (cType === 'trainer') {
      return [
        'Build a 4-week progressive overload hypertrophy split',
        'Key cues to coach safer deadlift form for beginners',
        'How do I adjust training volume when a client is fatigued?',
        'Explain the science behind sleep and muscle recovery'
      ];
    }
    return [
      'Design a 4-day push/pull/legs workout routine',
      'Explain how to calculate daily protein & calorie needs',
      'Explain quantum computing in simple everyday terms',
      'Help me prepare for a software developer interview'
    ];
  }, [aiStatus, user, mode]);

  const handleImagePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!/^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type)) {
      setError('Unsupported image format for AI analysis. Please choose PNG, JPEG, WebP, or GIF.');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setError('Image is too large. Please select an image under 15MB.');
      return;
    }
    setError('');
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result || '');
      const img = new Image();
      img.onload = () => {
        const maxDim = 1280;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const scale = maxDim / Math.max(width, height);
          width = Math.max(1, Math.round(width * scale));
          height = Math.max(1, Math.round(height * scale));
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          setAttachedImage(raw);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        setAttachedImage(canvas.toDataURL('image/jpeg', 0.86));
      };
      img.onerror = () => setAttachedImage(raw);
      img.src = raw;
    };
    reader.readAsDataURL(file);
  };

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
  };

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const handleDownloadImage = (dataUrl: string, id: string) => {
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `shadow-hunter-ai-${id}.png`;
    a.click();
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (loading) return;
    if (mode === 'image') {
      if (text.length < 3) {
        setError('Please describe the image you want to generate.');
        return;
      }
      const userMsg: DisplayMessage = {
        id: `local-${Date.now()}-u`,
        role: 'user',
        content: `Generate image: ${text}`,
        timestamp: new Date().toISOString()
      };
      setMessages((prev) => [...prev, userMsg]);
      setInput('');
      setError('');
      setLoading(true);
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const res = await api.generateAiImage(text, controller.signal);
        setMessages((prev) => [
          ...prev,
          {
            id: `local-${Date.now()}-img`,
            role: 'assistant',
            content: `Generated image for: "${text}"`,
            generatedImage: res.imageUrl,
            timestamp: new Date().toISOString()
          }
        ]);
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          setError(err?.message || 'Image generation failed.');
        }
      } finally {
        abortRef.current = null;
        setLoading(false);
      }
      return;
    }

    if (!text && !attachedImage) return;

    const imageToSend = attachedImage;
    const userMsg: DisplayMessage = {
      id: `local-${Date.now()}-u`,
      role: 'user',
      content: text || 'Analyze this image.',
      attachedImage: imageToSend || undefined,
      timestamp: new Date().toISOString()
    };

    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setAttachedImage(null);
    setError('');
    setLoading(true);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await api.sendChatMessage(text, imageToSend, controller.signal);
      if (res?.reply) {
        setMessages((prev) => [...prev, res.reply]);
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        setError(err?.message || 'Unable to get AI response.');
      }
    } finally {
      abortRef.current = null;
      setLoading(false);
    }
  };

  const handleRegenerate = () => {
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    if (!lastUser || loading) return;
    handleSend(lastUser.content);
  };

  const handleClearHistory = async () => {
    setShowClearConfirm(false);
    setLoading(true);
    setError('');
    try {
      const res = await api.clearChatHistory();
      if (res?.history) setMessages(res.history);
    } catch (err: any) {
      setError(err?.message || 'Failed to reset conversation.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto h-[calc(100dvh-150px)] min-h-[460px] flex flex-col gap-3">
      {/* Premium Header */}
      <div className="p-3.5 sm:p-4 rounded-3xl sh-glass border border-[#C5D0DF]/15 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-[#C47A45] via-[#155EEF] to-[#26292E] flex items-center justify-center text-[#E5EAF2] shadow-[0_6px_18px_-4px_rgba(8,120,249,0.5)] shrink-0">
            <Sparkles size={19} />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-black text-[#E5EAF2] truncate">
              SHADOW HUNTER AI Assistant
            </h3>
            <p className="text-[10px] text-[#C5D0DF]/80 truncate">
              Chat &bull; Image Vision &bull; AI Image Generation
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {aiStatus?.configured ? (
            <span className="text-[10px] font-bold px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/25 flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              <span>Live AI ({aiStatus.model})</span>
            </span>
          ) : (
            <span className="text-[10px] font-bold px-2.5 py-1 rounded-full bg-[#D6B15E]/15 text-[#D6B15E] border border-[#D6B15E]/30">
              API Key Required (Server)
            </span>
          )}
          <button
            type="button"
            onClick={() => setShowClearConfirm(true)}
            title="New Conversation"
            className="sh-press p-2 rounded-xl border border-[#C5D0DF]/20 text-[#C5D0DF] hover:text-rose-400 hover:border-rose-400/30 transition-colors"
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>

      {/* Mode Switcher: Chat vs Image Gen */}
      <div className="flex items-center gap-1.5 p-1 rounded-2xl bg-[#152238] border border-[#C5D0DF]/15 w-fit">
        <button
          type="button"
          onClick={() => setMode('chat')}
          className={`sh-press px-3.5 py-1.5 rounded-xl text-[11px] font-bold transition-all flex items-center gap-1.5 ${
            mode === 'chat'
              ? 'bg-[#C47A45] text-white shadow-blue-sm'
              : 'text-[#C5D0DF] hover:text-white'
          }`}
        >
          <Bot size={13} />
          <span>Chat & Vision</span>
        </button>
        <button
          type="button"
          onClick={() => setMode('image')}
          className={`sh-press px-3.5 py-1.5 rounded-xl text-[11px] font-bold transition-all flex items-center gap-1.5 ${
            mode === 'image'
              ? 'bg-gradient-to-r from-[#155EEF] to-[#D6B15E]/90 text-white shadow-sm'
              : 'text-[#C5D0DF] hover:text-white'
          }`}
        >
          <ImageIcon size={13} />
          <span>Generate Image</span>
        </button>
      </div>

      {/* Messages Area */}
      <div className="flex-1 overflow-y-auto p-3.5 sm:p-5 rounded-3xl sh-glass border border-[#C5D0DF]/15 space-y-4">
        {messages.map((msg) => {
          const isUser = msg.role === 'user';
          return (
            <div
              key={msg.id}
              className={`flex items-start gap-2.5 ${isUser ? 'flex-row-reverse' : ''}`}
            >
              <div
                className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
                  isUser
                    ? 'bg-[#C47A45] text-white'
                    : 'bg-[#1C3150] text-[#D6B15E] border border-[#D6B15E]/30'
                }`}
              >
                {isUser ? <User size={15} /> : <Bot size={15} />}
              </div>

              <div className={`max-w-[85%] space-y-1.5 ${isUser ? 'items-end flex flex-col' : ''}`}>
                <div
                  className={`rounded-2xl p-3.5 text-xs leading-relaxed ${
                    isUser
                      ? 'bg-[#C47A45] text-white rounded-tr-sm shadow-blue-sm'
                      : 'bg-[#152238] text-[#E5EAF2] rounded-tl-sm border border-[#C5D0DF]/15'
                  }`}
                >
                  {msg.attachedImage && (
                    <img
                      src={msg.attachedImage}
                      alt="Uploaded attachment"
                      className="max-h-52 rounded-xl mb-2 object-contain border border-white/15"
                    />
                  )}
                  <div className="whitespace-pre-wrap font-medium">{msg.content}</div>
                  {msg.generatedImage && (
                    <div className="mt-2.5 space-y-2">
                      <img
                        src={msg.generatedImage}
                        alt={msg.content}
                        className="max-w-full max-h-80 rounded-2xl border border-[#D6B15E]/30 shadow-lg"
                      />
                      <button
                        type="button"
                        onClick={() => handleDownloadImage(msg.generatedImage!, msg.id)}
                        className="sh-press px-3 py-1.5 rounded-xl bg-[#C47A45] text-white text-[11px] font-bold inline-flex items-center gap-1.5"
                      >
                        <Download size={13} />
                        <span>Download Image</span>
                      </button>
                    </div>
                  )}
                </div>

                {!isUser && (
                  <div className="flex items-center gap-2 px-1">
                    <button
                      type="button"
                      onClick={() => handleCopy(msg.id, msg.content)}
                      className="text-[10px] font-semibold text-[#8FA1B8] hover:text-[#E5EAF2] inline-flex items-center gap-1"
                    >
                      {copiedId === msg.id ? <Check size={11} className="text-emerald-400" /> : <Copy size={11} />}
                      <span>{copiedId === msg.id ? 'Copied' : 'Copy'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleRegenerate}
                      disabled={loading}
                      className="text-[10px] font-semibold text-[#8FA1B8] hover:text-[#E5EAF2] inline-flex items-center gap-1 disabled:opacity-40"
                    >
                      <RefreshCw size={11} />
                      <span>Regenerate</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {messages.length <= 1 && !loading && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2">
            {suggestedPrompts.map((p, i) => (
              <button
                key={i}
                type="button"
                onClick={() => handleSend(p)}
                className="sh-press text-left p-3 rounded-2xl bg-[#152238]/80 hover:bg-[#1C3150] border border-[#C5D0DF]/15 text-[11px] font-medium text-[#C5D0DF] hover:text-[#E5EAF2] transition-colors"
              >
                {p}
              </button>
            ))}
          </div>
        )}

        {loading && (
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-full bg-[#1C3150] text-[#D6B15E] border border-[#D6B15E]/30 flex items-center justify-center">
              <Bot size={15} />
            </div>
            <div className="px-4 py-3 rounded-2xl bg-[#152238] border border-[#C5D0DF]/15 flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#C47A45] animate-bounce" />
              <span className="w-2 h-2 rounded-full bg-[#C47A45] animate-bounce [animation-delay:0.15s]" />
              <span className="w-2 h-2 rounded-full bg-[#D6B15E] animate-bounce [animation-delay:0.3s]" />
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {error && (
        <div className="p-3 rounded-2xl bg-rose-500/12 border border-rose-500/30 text-rose-300 text-xs font-semibold flex items-center gap-2">
          <AlertCircle size={15} className="shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Composer */}
      <div className="p-2.5 sm:p-3 rounded-3xl sh-glass border border-[#C5D0DF]/20 space-y-2">
        {attachedImage && (
          <div className="relative inline-block">
            <img
              src={attachedImage}
              alt="Preview"
              className="h-16 w-16 rounded-xl object-cover border border-[#C47A45]/40"
            />
            <button
              type="button"
              onClick={() => setAttachedImage(null)}
              className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-rose-600 text-white flex items-center justify-center shadow"
            >
              <X size={11} />
            </button>
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSend();
          }}
          className="flex items-center gap-2"
        >
          {mode === 'chat' && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={handleImagePick}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="Attach Image for AI Analysis"
                className="sh-press p-2.5 rounded-2xl bg-[#152238] border border-[#C5D0DF]/20 text-[#C5D0DF] hover:text-[#C47A45] hover:border-[#C47A45]/40 transition-colors shrink-0"
              >
                <Paperclip size={17} />
              </button>
            </>
          )}

          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              mode === 'image'
                ? 'Describe the image you want to generate...'
                : 'Ask anything, or attach a photo to analyze...'
            }
            className="flex-1 min-w-0 px-3.5 py-2.5 rounded-2xl bg-[#151719]/80 border border-[#C5D0DF]/15 text-xs text-[#E5EAF2] placeholder:text-[#8FA1B8] focus:outline-none focus:border-[#C47A45]"
          />

          {loading ? (
            <button
              type="button"
              onClick={handleStop}
              className="sh-press px-4 py-2.5 rounded-2xl bg-rose-600 text-white text-xs font-bold flex items-center gap-1.5 shrink-0"
            >
              <Square size={13} fill="currentColor" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="submit"
              disabled={mode === 'chat' ? !input.trim() && !attachedImage : input.trim().length < 3}
              className="sh-press px-4 py-2.5 rounded-2xl gradient-btn-primary text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-40 shrink-0"
            >
              {mode === 'image' ? <ImageIcon size={15} /> : <Send size={15} />}
              <span className="hidden sm:inline">{mode === 'image' ? 'Generate' : 'Send'}</span>
            </button>
          )}
        </form>
      </div>

      {/* Clear Confirm Modal */}
      {showClearConfirm && (
        <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="sh-glass-modal rounded-3xl p-6 max-w-sm w-full border border-[#C5D0DF]/20 space-y-4">
            <h4 className="text-base font-black text-[#E5EAF2]">Start New Conversation?</h4>
            <p className="text-xs text-[#C5D0DF]">
              This clears your current chat history and starts a fresh session.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setShowClearConfirm(false)}
                className="flex-1 py-2.5 rounded-xl border border-[#C5D0DF]/25 text-xs font-bold text-[#E5EAF2]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleClearHistory}
                className="flex-1 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-bold"
              >
                Clear Chat
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
