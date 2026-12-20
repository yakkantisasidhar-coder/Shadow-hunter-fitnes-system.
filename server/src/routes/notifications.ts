import { Router, Response, NextFunction } from 'express';
import { dbStore } from '../db/store.js';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import { getActiveBackend } from '../db/pg.js';
import { communicationRepository } from '../db/repositories/index.js';

export const notificationsRouter = Router();

// Get Notifications
notificationsRouter.get('/', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  if (getActiveBackend() === 'postgres') {
    try {
      const notifications = await communicationRepository.listOwnNotifications({ userId: req.user.id }, req.query);
      const unreadCount = notifications.filter((n: any) => !n.read).length;
      return res.json({ notifications, unreadCount });
    } catch (err) {
      return next(err);
    }
  }

  const notifications = dbStore.getData().notifications.filter(n => n.userId === req.user?.id);
  const unreadCount = notifications.filter(n => !n.read).length;

  res.json({ notifications, unreadCount });
});

// Mark Single As Read
notificationsRouter.post('/:id/read', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  if (getActiveBackend() === 'postgres') {
    try {
      const notif = await communicationRepository.markNotificationRead({ userId: req.user.id }, String(req.params.id));
      return res.json({ success: true, notification: notif });
    } catch (err) {
      return next(err);
    }
  }

  const notif = dbStore.getData().notifications.find(n => n.id === req.params.id && n.userId === req.user?.id);
  if (notif) {
    notif.read = true;
    dbStore.save();
  }
  res.json({ success: true, notification: notif });
});

// Mark All As Read
notificationsRouter.post('/mark-all-read', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  if (getActiveBackend() === 'postgres') {
    try {
      const updatedCount = await communicationRepository.markAllNotificationsRead({ userId: req.user.id });
      return res.json({ success: true, updatedCount });
    } catch (err) {
      return next(err);
    }
  }

  dbStore.getData().notifications.forEach(n => {
    if (n.userId === req.user?.id) {
      n.read = true;
    }
  });
  dbStore.save();
  res.json({ success: true });
});
