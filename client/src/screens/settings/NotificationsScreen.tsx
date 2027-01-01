import React, { useEffect, useState } from 'react';
import { Bell, CheckCheck, Flame, Trophy, Building2, CreditCard, Trash2, AlertCircle } from 'lucide-react';
import { api } from '../../services/api';
import { AppNotification } from '../../types';

interface NotificationsScreenProps {
  onNavigate: (screen: string) => void;
}

export const NotificationsScreen: React.FC<NotificationsScreenProps> = ({ onNavigate }) => {
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const notifyHeader = () => {
    window.dispatchEvent(new Event('sh:notifications-updated'));
  };

  const fetchNotifs = async () => {
    try {
      setError(null);
      const res = await api.getNotifications();
      setNotifications(res.notifications || []);
      notifyHeader();
    } catch (err: any) {
      console.error('Failed to load notifications:', err);
      setError(err?.message || 'Unable to load notifications.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchNotifs();
  }, []);

  const handleMarkAll = async () => {
    try {
      setError(null);
      await api.markAllNotificationsRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
      notifyHeader();
    } catch (err: any) {
      setError(err?.message || 'Failed to mark notifications as read.');
    }
  };

  const resolveDestination = (n: AppNotification): string | null => {
    if ((n as any).link) return String((n as any).link);
    switch (n.type) {
      case 'workout': return 'workouts';
      case 'challenge': return 'achievements';
      case 'gym': return 'gym';
      case 'payment': return 'payment-history';
      default: return null;
    }
  };

  const handleOpenNotification = async (n: AppNotification) => {
    if (!n.read) {
      try {
        await api.markNotificationRead(n.id);
        setNotifications((prev) => prev.map((item) => (item.id === n.id ? { ...item, read: true } : item)));
        notifyHeader();
      } catch (err: any) {
        setError(err?.message || 'Failed to mark notification as read.');
      }
    }
    const dest = resolveDestination(n);
    if (dest) onNavigate(dest);
  };

  const handleDelete = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setBusyId(id);
    try {
      await api.deleteNotification(id);
      setNotifications((prev) => prev.filter((item) => item.id !== id));
      notifyHeader();
    } catch (err: any) {
      setError(err?.message || 'Failed to delete notification.');
    } finally {
      setBusyId(null);
    }
  };

  const getIcon = (type: string) => {
    switch (type) {
      case 'workout': return Flame;
      case 'challenge': return Trophy;
      case 'gym': return Building2;
      case 'payment': return CreditCard;
      default: return Bell;
    }
  };

  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <div className="max-w-2xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h2 className="sh-section-title font-bold text-[#202124] dark:text-white flex items-center gap-2">
            <span>Notification Center</span>
            {unreadCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-[#C47A45] text-white text-[10px] font-bold">
                {unreadCount} new
              </span>
            )}
          </h2>
          <p className="text-xs text-[#77736E] dark:text-[#9A9590] mt-1">
            Workout reminders, challenge achievements, payment confirmations, and system notices.
          </p>
        </div>

        <button
          type="button"
          onClick={handleMarkAll}
          disabled={unreadCount === 0}
          className="sh-press px-3.5 py-1.5 rounded-lg border border-[#E3DDD4] dark:border-[#34383E] bg-[#FFFEFC] dark:bg-[#202124] text-xs font-semibold flex items-center space-x-1.5 hover:border-[#D6B15E]/50 disabled:opacity-40 transition-colors"
        >
          <CheckCheck size={14} />
          <span>Mark All Read</span>
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-[#F07862]/10 border border-[#F07862]/30 text-[#F07862] text-xs font-semibold flex items-center gap-2">
          <AlertCircle size={15} />
          <span>{error}</span>
        </div>
      )}

      {/* Notifications Stream */}
      <div className="space-y-2.5">
        {loading ? (
          <div className="space-y-2.5">
            <div className="h-20 rounded-xl sh-skeleton" />
            <div className="h-20 rounded-xl sh-skeleton" />
          </div>
        ) : notifications.length === 0 ? (
          <div className="sh-exec-panel p-8 text-center text-xs font-semibold text-[#77736E] dark:text-[#9A9590]">
            No notifications at this time. You're all caught up!
          </div>
        ) : (
          notifications.map((n) => {
            const Icon = getIcon(n.type);
            const dateVal = n.createdAt ? new Date(n.createdAt) : null;
            const dateLabel =
              dateVal && !isNaN(dateVal.getTime())
                ? dateVal.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
                : '';
            return (
              <div
                key={n.id}
                role="button"
                tabIndex={0}
                onClick={() => handleOpenNotification(n)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') handleOpenNotification(n);
                }}
                className={`sh-exec-panel sh-press p-4 transition-colors flex items-start space-x-3.5 cursor-pointer ${
                  n.read ? 'opacity-80' : 'border-[#D6B15E]/45'
                }`}
              >
                <div className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5 ${
                  n.read
                    ? 'bg-[#ECE9E3] dark:bg-[#2A2D32] text-[#77736E]'
                    : 'bg-[#D6B15E]/15 text-[#A66B3F] dark:text-[#D6B15E]'
                }`}>
                  <Icon size={17} strokeWidth={1.75} />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex justify-between items-start gap-2">
                    <h4 className="text-xs font-bold text-[#202124] dark:text-white flex items-center gap-1.5">
                      {!n.read && <span className="w-1.5 h-1.5 rounded-full bg-[#C47A45] shrink-0" />}
                      <span className="truncate">{n.title}</span>
                    </h4>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {dateLabel && (
                        <span className="text-[10px] text-[#77736E] dark:text-[#9A9590] whitespace-nowrap">
                          {dateLabel}
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label="Delete notification"
                        disabled={busyId === n.id}
                        onClick={(e) => handleDelete(e, n.id)}
                        className="p-1 rounded-md text-[#77736E] hover:text-[#F07862] hover:bg-[#F07862]/10 transition-colors disabled:opacity-40"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                  <p className="text-xs text-[#77736E] dark:text-[#B5B0AA] mt-1 leading-relaxed">
                    {n.message}
                  </p>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
