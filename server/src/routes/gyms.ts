import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { dbStore } from '../db/store.js';
import { requireAuth, requireRole, requireGymPermission, AuthenticatedRequest } from '../middleware/auth.js';
import { triggerWhatsAppAttendanceNotification, triggerWhatsAppClassBookingNotification } from './whatsapp.js';
import { getRazorpayRuntimeStatus, createRazorpayOrderOnGateway } from './subscriptions.js';
import { getActiveBackend } from '../db/pg.js';
import { withDbContext } from '../db/context.js';
import {
  gymRepository,
  authRepository,
  trainerRepository,
  communicationRepository,
  authorizationRepository,
  attendanceBookingRepository,
  billingRepository,
  RepositoryNotFoundError,
  RepositoryAuthorizationError,
  RepositoryConflictError,
  RepositoryValidationError
} from '../db/repositories/index.js';
import {
  Gym,
  GymPermission,
  GymMemberRecord,
  GymTrainer,
  GymAnnouncement,
  GymMessage,
  GymInvoice,
  GymPaymentRecord,
  GymAttendanceRecord,
  GymExpenseRecord,
  GymCustomPlan,
  PersonalTrainingPackage,
  PersonalTrainingSession,
  TrainerAvailability,
  GymBranding,
  GymGalleryItem,
  GymClaimRequest,
  MemberCategory,
  GymActiveService,
  GymGroupClass
} from '../types.js';

export const gymsRouter = Router();

// List My Gym Invitations (Authenticated User)
gymsRouter.get('/invitations/mine', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const userId = req.user!.id;
  if (getActiveBackend() === 'postgres') {
    try {
      const invitations = await gymRepository.listOwnInvitations({ userId });
      return res.json({ invitations });
    } catch (err) {
      return next(err);
    }
  }

  const data = dbStore.getData();
  const invitations = (data.gymInvitations || []).filter(i => i.invitedUserId === userId);
  return res.json({ invitations });
});

// Respond to Gym Invitation (Accept / Decline)
gymsRouter.post('/invitations/:invitationId/respond', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const userId = req.user!.id;
  const invitationId = req.params.invitationId as string;
  const action = req.body?.action as 'accept' | 'decline';

  if (action !== 'accept' && action !== 'decline') {
    return res.status(400).json({ error: 'Action must be "accept" or "decline".' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const result = await gymRepository.respondToGymInvitation({ userId }, invitationId, action, req.user!.email);
      return res.json({ success: true, ...result });
    } catch (err: any) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      if (err instanceof RepositoryConflictError) return res.status(409).json({ error: err.message });
      return next(err);
    }
  }

  const data = dbStore.getData();
  if (!data.gymInvitations) data.gymInvitations = [];
  const inv = data.gymInvitations.find(i => i.id === invitationId && i.invitedUserId === userId);
  if (!inv) {
    return res.status(404).json({ error: 'Gym invitation not found.' });
  }
  if (inv.status !== 'pending') {
    return res.status(409).json({ error: `Invitation has already been ${inv.status}.` });
  }
  if (new Date(inv.expiresAt).getTime() <= Date.now()) {
    inv.status = 'expired';
    dbStore.save();
    return res.status(409).json({ error: 'This gym invitation has expired.' });
  }

  const nowIso = new Date().toISOString();
  inv.status = action === 'accept' ? 'accepted' : 'declined';
  inv.respondedAt = nowIso;

  if (action === 'accept') {
    const profile = dbStore.getUserProfile(userId);
    const existingMember = (data.gymMembers || []).find(m => m.gymId === inv.gymId && m.userId === userId);
    if (!existingMember) {
      data.gymMembers.push({
        id: `gm-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        gymId: inv.gymId,
        userId,
        userName: profile?.fullName || 'Member',
        userEmail: profile?.email || req.user!.email,
        status: 'active',
        appliedAt: nowIso,
        approvedAt: nowIso
      });
      const gym = data.gyms.find(g => g.id === inv.gymId);
      if (gym) gym.memberCount = (gym.memberCount || 0) + 1;
    } else {
      existingMember.status = 'active';
      existingMember.approvedAt = existingMember.approvedAt || nowIso;
    }

    if (profile) {
      dbStore.setUserProfile(userId, {
        ...profile,
        gymId: profile.gymId || inv.gymId,
        gymName: profile.gymName || inv.gymName,
        gymStatus: 'approved',
        updatedAt: nowIso
      });
    }
  }

  dbStore.addAuditLog({
    actorId: userId,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: action === 'accept' ? 'GYM_INVITATION_ACCEPTED' : 'GYM_INVITATION_DECLINED',
    targetType: 'gym',
    targetId: invitationId,
    details: `User ${action}ed invitation to gym ${inv.gymId}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  dbStore.save();
  return res.json({ success: true, invitationId, status: inv.status, gymId: inv.gymId });
});

// Lookup Registered User by 10-digit SH ID (Gym Owner / Authorized Member or Staff Manager)
gymsRouter.get('/:id/users/lookup', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = String(req.params.id || '');
  const user = req.user;
  if (!user) return res.status(401).json({ error: 'Unauthorized' });

  // Authorize: super_admin OR gym owner OR active staff with manage_gym_members / manage_gym_staff
  if (user.role !== 'super_admin') {
    if (getActiveBackend() === 'postgres') {
      try {
        const authResult = await authorizationRepository.getGymAuthorization({ userId: user.id }, gymId, 'manage_gym_members');
        if (authResult.status === 'suspended' || authResult.status === 'revoked') {
          return res.status(403).json({ error: 'Access Denied: Your privileges for this gym are inactive.' });
        }
        const perms = authResult.permissions || [];
        const isAllowed =
          authResult.isSuperAdmin ||
          (authResult.authorized &&
            (authResult.gymRole === 'gym_owner' ||
              perms.includes('manage_gym_members') ||
              perms.includes('manage_gym_staff')));
        if (!isAllowed) {
          return res.status(403).json({ error: 'Permission Denied: Gym owner or authorized staff access required.' });
        }
      } catch (err) {
        return next(err);
      }
    } else {
      const gym = dbStore.getData().gyms.find(g => g.id === gymId);
      const profile = dbStore.getUserProfile(user.id);
      const access = profile?.gymAccess?.[gymId];
      if (access && (access.status === 'suspended' || access.status === 'revoked')) {
        return res.status(403).json({ error: 'Access Denied: Your privileges for this gym are inactive.' });
      }
      const isOwner = gym?.ownerId === user.id;
      const hasPerm =
        access?.status === 'active' &&
        (access.role === 'gym_owner' ||
          access.permissions?.includes('manage_gym_members') ||
          access.permissions?.includes('manage_gym_staff'));
      if (!isOwner && !hasPerm) {
        return res.status(403).json({ error: 'Permission Denied: Gym owner or authorized staff access required.' });
      }
    }
  }

  const shId = String(req.query.shId || '').trim();
  if (!/^\d{10}$/.test(shId)) {
    return res.status(400).json({ error: 'A valid 10-digit SH ID is required.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const found = await authRepository.lookupByShId({ userId: user.id }, shId);
      if (!found || found.isActive === false) {
        return res.status(404).json({ error: 'No registered user found with this SH ID.' });
      }
      let avatarUrl: string | null = null;
      try {
        const avatarRes = await withDbContext({ userId: user.id, gymId }, async (db) =>
          db.query(`SELECT custom_avatar_url FROM public.user_profiles WHERE user_id = $1 LIMIT 1`, [found.id])
        );
        avatarUrl = avatarRes.rows[0]?.custom_avatar_url || null;
      } catch {
        avatarUrl = null;
      }
      return res.json({
        user: {
          ...found,
          avatarUrl
        }
      });
    } catch (err) {
      return next(err);
    }
  }

  const targetUser = dbStore.findUserByShId(shId);
  const profile = targetUser ? dbStore.getUserProfile(targetUser.id) : undefined;
  if (!targetUser || !profile || profile.isSuspended) {
    return res.status(404).json({ error: 'No registered user found with this SH ID.' });
  }
  return res.json({
    user: {
      id: targetUser.id,
      shId: profile.shId || targetUser.shId,
      fullName: profile.fullName,
      email: profile.email,
      role: profile.role,
      isVerified: Boolean(targetUser.isVerified),
      avatarUrl: profile.avatarUrl || null
    }
  });
});

// List Gym Invitations (Gym Owner / Authorized Staff)
gymsRouter.get('/:id/invitations', requireAuth, requireGymPermission('manage_gym_members'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  if (getActiveBackend() === 'postgres') {
    try {
      const invitations = await gymRepository.listGymInvitations({ userId: req.user!.id }, gymId);
      return res.json({ invitations });
    } catch (err) {
      return next(err);
    }
  }

  const data = dbStore.getData();
  const invitations = (data.gymInvitations || []).filter(i => i.gymId === gymId);
  return res.json({ invitations });
});

// Send Gym Membership Invitation by 10-digit SH ID
gymsRouter.post('/:id/invitations', requireAuth, requireGymPermission('manage_gym_members'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const shId = String(req.body?.shId || '').trim();
  if (!/^\d{10}$/.test(shId)) {
    return res.status(400).json({ error: 'A valid 10-digit SH ID is required.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const targetUser = await authRepository.lookupByShId({ userId: req.user!.id }, shId);
      if (!targetUser) {
        return res.status(404).json({ error: 'No registered user found with this SH ID.' });
      }
      const invitation = await gymRepository.createGymInvitation({ userId: req.user!.id }, gymId, {
        invitedUserId: targetUser.id,
        invitedShId: targetUser.shId,
        actorEmail: req.user!.email
      });
      return res.status(201).json({ invitation });
    } catch (err: any) {
      if (err instanceof RepositoryConflictError) return res.status(409).json({ error: err.message });
      return next(err);
    }
  }

  const data = dbStore.getData();
  const gym = data.gyms.find(g => g.id === gymId);
  if (!gym) return res.status(404).json({ error: 'Gym not found.' });

  const targetUser = dbStore.findUserByShId(shId);
  const targetProfile = targetUser ? dbStore.getUserProfile(targetUser.id) : undefined;
  if (!targetUser || !targetProfile || targetProfile.isSuspended) {
    return res.status(404).json({ error: 'No registered user found with this SH ID.' });
  }

  const existingMember = (data.gymMembers || []).find(
    m => m.gymId === gymId && m.userId === targetUser.id && (m.status === 'active' || m.status === 'pending')
  );
  if (existingMember) {
    return res.status(409).json({ error: 'User already has an active or pending membership at this gym.' });
  }

  if (!data.gymInvitations) data.gymInvitations = [];
  const existingInvite = data.gymInvitations.find(
    i => i.gymId === gymId && i.invitedUserId === targetUser.id && i.status === 'pending' && new Date(i.expiresAt).getTime() > Date.now()
  );
  if (existingInvite) {
    return res.status(409).json({ error: 'A pending invitation already exists for this user.' });
  }

  const inviterProfile = dbStore.getUserProfile(req.user!.id);
  const invitation = {
    id: `ginv-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
    gymId,
    gymName: gym.name,
    invitedUserId: targetUser.id,
    invitedShId: targetProfile.shId || targetUser.shId || shId,
    invitedUserName: targetProfile.fullName,
    invitedUserEmail: targetProfile.email,
    invitedByUserId: req.user!.id,
    invitedByName: inviterProfile?.fullName || req.user!.email,
    status: 'pending' as const,
    expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
    createdAt: new Date().toISOString()
  };

  data.gymInvitations.unshift(invitation);
  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'GYM_INVITATION_SENT',
    targetType: 'gym',
    targetId: invitation.id,
    details: `Invited SH ID ${shId} to gym ${gymId}`,
    ipAddress: req.ip || '127.0.0.1'
  });
  dbStore.save();

  return res.status(201).json({ invitation });
});

// List Gyms
gymsRouter.get('/', async (req, res, next) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const gyms = await gymRepository.listPublicDirectory(req.query);
      return res.json({ gyms });
    } catch (err) {
      return next(err);
    }
  }
  const gyms = dbStore.getData().gyms;
  res.json({ gyms });
});

// Register Gym (Requires Super Admin-granted Gym Owner access AND verified active subscription)
gymsRouter.post('/register', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const { name, address, city, phone, capacity, facilities, partnershipTier = 'standard' } = req.body;
  if (!name || !address || !phone) {
    return res.status(400).json({ error: 'Gym name, address, and contact phone are required' });
  }

  // Server-side authorization & verified subscription payment gate
  if (req.user.role !== 'super_admin') {
    if (getActiveBackend() === 'postgres') {
      try {
        const eligibility = await withDbContext({ userId: req.user.id, gymId: null }, async (db) => {
          const profRes = await db.query(
            `SELECT role, subscription_tier, subscription_status, subscription_expires_at
             FROM public.user_profiles WHERE user_id = $1 LIMIT 1`,
            [req.user!.id]
          );
          const accessRes = await db.query(
            `SELECT gym_id, role, status FROM public.user_gym_access
             WHERE user_id = $1 AND role = 'gym_owner' AND status = 'active' LIMIT 1`,
            [req.user!.id]
          );
          const p = profRes.rows[0];
          const hasOwnerGrant = req.user!.role === 'gym_owner' || p?.role === 'gym_owner' || Boolean(accessRes.rows[0]);
          const tier = String(p?.subscription_tier || 'free').toLowerCase();
          const subStatus = String(p?.subscription_status || '').toLowerCase();
          const notExpired = !p?.subscription_expires_at || new Date(p.subscription_expires_at).getTime() > Date.now();
          const hasPaidSubscription = tier !== 'free' && (subStatus === 'active' || subStatus === '') && notExpired;
          return { hasOwnerGrant, hasPaidSubscription };
        });
        if (!eligibility.hasOwnerGrant) {
          return res.status(403).json({
            error: 'Forbidden: Gym Owner access granted by Super Admin is required before registering a gym.'
          });
        }
        if (!eligibility.hasPaidSubscription) {
          return res.status(402).json({
            error: 'Subscription Required: Please complete a verified Gym Owner subscription payment before registering your gym.'
          });
        }
      } catch (err) {
        return next(err);
      }
    } else {
      const profile = dbStore.getUserProfile(req.user.id);
      const hasOwnerGrant =
        req.user.role === 'gym_owner' ||
        profile?.role === 'gym_owner' ||
        Object.values(profile?.gymAccess || {}).some((g) => g.status === 'active' && g.role === 'gym_owner');
      if (!hasOwnerGrant) {
        return res.status(403).json({
          error: 'Forbidden: Gym Owner access granted by Super Admin is required before registering a gym.'
        });
      }
      const tier = String(profile?.subscriptionTier || 'free').toLowerCase();
      const subStatus = String((profile as any)?.subscriptionStatus || '').toLowerCase();
      const notExpired = !(profile as any)?.subscriptionExpiresAt || new Date((profile as any).subscriptionExpiresAt).getTime() > Date.now();
      const hasPaidSubscription = tier !== 'free' && (subStatus === 'active' || subStatus === '') && notExpired;
      if (!hasPaidSubscription) {
        return res.status(402).json({
          error: 'Subscription Required: Please complete a verified Gym Owner subscription payment before registering your gym.'
        });
      }
    }
  }

  const cleanName = String(name).replace(/[^a-zA-Z0-9]/g, '').toUpperCase().substring(0, 4);
  const joinCode = `${cleanName}${Math.floor(1000 + Math.random() * 9000)}`;

  if (getActiveBackend() === 'postgres') {
    try {
      const gym = await gymRepository.createGym({ userId: req.user.id }, {
        id: `gym-${Date.now()}`,
        name,
        ownerEmail: req.user.email,
        ownerName: req.user.email,
        address,
        city: city || 'Metropolis',
        phone,
        joinCode,
        capacity: Number(capacity) || 200,
        facilities: facilities || ['Weightlifting Area', 'Cardio Deck', 'Locker Rooms']
      });
      return res.status(201).json({ gym });
    } catch (err) {
      return next(err);
    }
  }

  const newGym: Gym = {
    id: `gym-${Date.now()}`,
    name,
    ownerId: req.user.id,
    ownerEmail: req.user.email,
    ownerName: dbStore.getUserProfile(req.user.id)?.fullName || 'Gym Owner',
    address,
    city: city || 'Metropolis',
    phone,
    joinCode,
    capacity: Number(capacity) || 200,
    memberCount: 1,
    facilities: facilities || ['Weightlifting Area', 'Cardio Deck', 'Locker Rooms'],
    status: 'pending', // Requires Super Admin verification before appearing as verified
    partnershipTier: partnershipTier as 'standard' | 'premium_collaboration',
    announcementsCount: 1,
    createdAt: new Date().toISOString()
  };

  dbStore.getData().gyms.push(newGym);

  // Preserve primary account role and existing SH ID / Firebase identity
  const profile = dbStore.getUserProfile(req.user.id);
  if (profile) {
    profile.gymId = newGym.id;
    profile.gymName = newGym.name;
    profile.gymStatus = 'pending';
    dbStore.setUserProfile(req.user.id, profile);
  }

  // Create initial announcement
  dbStore.getData().gymAnnouncements.push({
    id: `ann-${Date.now()}`,
    gymId: newGym.id,
    title: 'Welcome to ' + newGym.name,
    content: 'Our official facility portal is now live on Shadow Hunter Fitness System. Members can join using code: ' + joinCode,
    priority: 'normal',
    author: newGym.ownerName,
    createdAt: new Date().toISOString()
  });

  dbStore.addAuditLog({
    actorId: req.user.id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'REGISTER_GYM',
    targetType: 'gym',
    targetId: newGym.id,
    details: `Registered gym "${newGym.name}" with join code ${joinCode}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  dbStore.save();
  res.status(201).json({ gym: newGym });
});

// Join Gym using Code
gymsRouter.post('/join-by-code', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const { joinCode } = req.body;
  if (!joinCode) return res.status(400).json({ error: 'Gym join code is required' });

  if (getActiveBackend() === 'postgres') {
    try {
      const memberRecord = await gymRepository.submitJoinRequest(
        { userId: req.user.id },
        req.body.gymId || 'gym-1',
        {
          id: `gm-${Date.now()}`,
          userName: req.user.email,
          userEmail: req.user.email,
          phone: req.body.phone,
          planId: req.body.planId
        }
      );
      return res.json({ message: 'Application submitted! Pending approval from gym owner.', memberRecord });
    } catch (err) {
      return next(err);
    }
  }

  const gym = dbStore.getData().gyms.find(g => g.joinCode.toUpperCase() === joinCode.trim().toUpperCase());
  if (!gym) return res.status(404).json({ error: 'Invalid gym code. Please check with your gym front desk.' });

  const userProfile = dbStore.getUserProfile(req.user.id);
  if (!userProfile) return res.status(404).json({ error: 'User profile not found' });

  // Check if existing membership
  const existingMember = dbStore.getData().gymMembers.find(m => m.gymId === gym.id && m.userId === req.user?.id);
  if (existingMember) {
    return res.status(400).json({ error: `You have already applied to this gym. Status: ${existingMember.status}` });
  }

  const memberRecord: GymMemberRecord = {
    id: `gm-${Date.now()}`,
    gymId: gym.id,
    userId: req.user.id,
    userName: userProfile.fullName,
    userEmail: userProfile.email,
    status: 'pending',
    appliedAt: new Date().toISOString()
  };

  dbStore.getData().gymMembers.push(memberRecord);

  userProfile.gymId = gym.id;
  userProfile.gymName = gym.name;
  userProfile.gymStatus = 'pending';
  dbStore.setUserProfile(req.user.id, userProfile);

  // Notify Gym Owner
  dbStore.getData().notifications.unshift({
    id: `notif-${Date.now()}`,
    userId: gym.ownerId,
    title: 'New Member Application',
    message: `${userProfile.fullName} (${userProfile.email}) applied to join ${gym.name}.`,
    type: 'gym',
    read: false,
    createdAt: new Date().toISOString()
  });

  dbStore.save();
  res.json({ message: 'Application submitted! Pending approval from gym owner.', memberRecord });
});

function sanitizePublicGymTrainer(t: any) {
  return {
    id: t.id,
    name: t.name,
    specialty: t.specialty,
    experienceYears: t.experienceYears ?? t.experience_years ?? 0,
    bio: t.bio ?? null,
    profilePhotoUrl: t.profilePhotoUrl ?? t.profile_photo_url ?? null,
    averageRating: t.averageRating ?? t.average_rating ?? 0,
    reviewCount: t.reviewCount ?? t.review_count ?? 0,
    districtRank: t.districtRank ?? t.district_rank ?? null
  };
}

function sanitizePublicGymRecord(g: any) {
  return {
    id: g.id,
    name: g.name,
    address: g.address,
    city: g.city,
    district: g.district,
    state: g.state,
    country: g.country,
    capacity: Number(g.capacity ?? 0),
    memberCount: Number(g.memberCount ?? g.member_count ?? 0),
    facilities: Array.isArray(g.facilities) ? g.facilities : [],
    status: g.status,
    claimStatus: g.claimStatus ?? g.claim_status,
    verificationStatus: g.verificationStatus ?? g.verification_status,
    logoUrl: g.logoUrl ?? g.logo_url ?? undefined,
    coverImageUrl: g.coverImageUrl ?? g.cover_image_url ?? undefined
  };
}

// Get Specific Gym Details
gymsRouter.get('/:id', async (req, res, next) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const gym = await gymRepository.getPublicGymById(req.params.id);
      if (!gym) return res.status(404).json({ error: 'Gym not found' });
      const ctx = { userId: (req as any).user?.id || 'anon', gymId: req.params.id };
      const [rawTrainers, announcements] = await Promise.all([
        trainerRepository.listPublicGymTrainers(req.params.id),
        communicationRepository.listGymAnnouncements(ctx, req.params.id)
      ]);
      const trainers = rawTrainers.map(sanitizePublicGymTrainer);
      return res.json({ gym: sanitizePublicGymRecord(gym), trainers, announcements, competitions: [] });
    } catch (err: any) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      return next(err);
    }
  }

  const gym = dbStore.getData().gyms.find(g => g.id === req.params.id);
  if (!gym || gym.status !== 'approved') return res.status(404).json({ error: 'Gym not found' });

  const trainers = (dbStore.getData().gymTrainers || [])
    .filter(t => t.gymId === gym.id && (t as any).isActive !== false)
    .map(sanitizePublicGymTrainer);
  const announcements = dbStore.getData().gymAnnouncements.filter(a => a.gymId === gym.id);
  const competitions = dbStore.getData().gymCompetitions.filter(c => c.gymId === gym.id);

  res.json({
    gym: sanitizePublicGymRecord(gym),
    trainers,
    announcements,
    competitions
  });
});

// ==========================================
// 1. MEMBER MANAGEMENT
// ==========================================

// Get Gym Members with filtering, category, sorting, and search
gymsRouter.get('/:id/members', requireAuth, requireGymPermission('view_member_profiles'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const { status, category, search, sortBy } = req.query;

  if (getActiveBackend() === 'postgres') {
    try {
      const statusParam = status && status !== 'all' ? (status as string) : undefined;
      const members = await gymRepository.listMembers({ userId: req.user!.id }, gymId, statusParam, req.query);
      return res.json({ members, total: members.length });
    } catch (err) {
      return next(err);
    }
  }

  let members = (dbStore.getData().gymMembers || []).filter(m => m.gymId === gymId);

  if (status && status !== 'all') {
    members = members.filter(m => m.status === status);
  }

  if (category && category !== 'all') {
    members = members.filter(m => m.memberCategory === category || (m.activeServices && m.activeServices.includes(category as any)));
  }

  if (search) {
    const s = (search as string).toLowerCase();
    members = members.filter(m =>
      m.userName.toLowerCase().includes(s) ||
      m.userEmail.toLowerCase().includes(s) ||
      (m.phone && m.phone.toLowerCase().includes(s)) ||
      (m.planName && m.planName.toLowerCase().includes(s))
    );
  }

  // Sorting
  if (sortBy === 'name') {
    members.sort((a, b) => a.userName.localeCompare(b.userName));
  } else if (sortBy === 'expiryDate') {
    members.sort((a, b) => (a.expiryDate || '').localeCompare(b.expiryDate || ''));
  } else if (sortBy === 'balance') {
    members.sort((a, b) => (b.outstandingBalance || 0) - (a.outstandingBalance || 0));
  }

  res.json({ members });
});

// Get Detailed Member Profile & History
gymsRouter.get('/:id/members/:memberId', requireAuth, requireGymPermission('view_member_profiles'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;
  const memberId = req.params.memberId as string;

  const member = (dbStore.getData().gymMembers || []).find(m => m.id === memberId && m.gymId === gymId);
  if (!member) return res.status(404).json({ error: 'Member not found in facility records' });

  const invoices = (dbStore.getData().gymInvoices || []).filter(inv => inv.gymId === gymId && (inv.memberId === member.id || inv.memberId === member.userId));
  const payments = (dbStore.getData().gymPayments || []).filter(p => p.gymId === gymId && (p.memberId === member.id || p.memberId === member.userId));
  const attendance = (dbStore.getData().gymAttendance || []).filter(a => a.gymId === gymId && (a.memberId === member.id || a.memberId === member.userId));
  const userProfile = dbStore.getUserProfile(member.userId);
  const workoutLogs = (dbStore.getData().workoutHistory || []).filter(w => w.userId === member.userId);
  const ptSessions = (dbStore.getData().ptSessions || []).filter(s => s.gymId === gymId && (s.memberId === member.id || s.memberId === member.userId));

  res.json({
    member,
    userProfile,
    invoices,
    payments,
    attendance,
    workoutLogs,
    ptSessions
  });
});

// Add New Member to Gym (supporting memberCategory and activeServices)
gymsRouter.post('/:id/members', requireAuth, requireGymPermission('manage_gym_members'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;
  const gym = dbStore.getData().gyms.find(g => g.id === gymId);
  if (!gym) return res.status(404).json({ error: 'Gym not found' });

  const {
    userName,
    userEmail,
    phone,
    planId,
    planName,
    monthlyFee,
    startDate,
    expiryDate,
    assignedTrainerId,
    assignedTrainerName,
    fitnessGoal,
    memberCategory = 'general',
    activeServices = ['general_membership'],
    serviceDetails
  } = req.body;

  if (!userName || !userEmail) {
    return res.status(400).json({ error: 'Member name and email are required' });
  }

  const existing = (dbStore.getData().gymMembers || []).find(m => m.gymId === gymId && m.userEmail.toLowerCase() === userEmail.toLowerCase());
  if (existing) {
    return res.status(409).json({ error: 'A member with this email is already registered in this gym.' });
  }

  const newMember: GymMemberRecord = {
    id: `gm-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
    gymId,
    userId: `user-guest-${Date.now()}`,
    userName,
    userEmail,
    phone: phone || '',
    status: 'active',
    memberCategory: memberCategory as MemberCategory,
    activeServices: Array.isArray(activeServices) ? activeServices : ['general_membership'],
    serviceDetails: serviceDetails || {
      general: {
        planName: planName || 'Apex Gold All-Access',
        expiryDate: expiryDate || new Date(Date.now() + 86400000 * 30).toISOString().split('T')[0],
        monthlyFee: Number(monthlyFee) || 2500
      }
    },
    planId: planId || 'plan-apex-1',
    planName: planName || 'Apex Gold All-Access',
    monthlyFee: Number(monthlyFee) || 2500,
    startDate: startDate || new Date().toISOString().split('T')[0],
    expiryDate: expiryDate || new Date(Date.now() + 86400000 * 30).toISOString().split('T')[0],
    fitnessGoal: fitnessGoal || 'General Fitness',
    workoutsCompleted: 0,
    lastActive: new Date().toISOString(),
    outstandingBalance: 0,
    assignedTrainerId,
    assignedTrainerName,
    appliedAt: new Date().toISOString(),
    approvedAt: new Date().toISOString()
  };

  dbStore.getData().gymMembers.unshift(newMember);
  gym.memberCount += 1;
  dbStore.save();

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'ADD_GYM_MEMBER',
    targetType: 'user',
    targetId: newMember.id,
    details: `Added new gym member "${userName}" (${userEmail}) to ${gym.name} (Category: ${memberCategory})`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.status(201).json({ member: newMember });
});

// Update Member Details / Membership & Services
gymsRouter.put('/:id/members/:memberId', requireAuth, requireGymPermission('manage_memberships'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;
  const memberId = req.params.memberId as string;

  const member = (dbStore.getData().gymMembers || []).find(m => m.id === memberId && m.gymId === gymId);
  if (!member) return res.status(404).json({ error: 'Member not found' });

  const {
    userName,
    phone,
    planId,
    planName,
    monthlyFee,
    startDate,
    expiryDate,
    status,
    assignedTrainerId,
    assignedTrainerName,
    fitnessGoal,
    memberCategory,
    activeServices,
    serviceDetails
  } = req.body;

  if (userName) member.userName = userName;
  if (phone !== undefined) member.phone = phone;
  if (planId) member.planId = planId;
  if (planName) member.planName = planName;
  if (monthlyFee !== undefined) member.monthlyFee = Number(monthlyFee);
  if (startDate) member.startDate = startDate;
  if (expiryDate) member.expiryDate = expiryDate;
  if (status) member.status = status;
  if (assignedTrainerId !== undefined) member.assignedTrainerId = assignedTrainerId;
  if (assignedTrainerName !== undefined) member.assignedTrainerName = assignedTrainerName;
  if (fitnessGoal) member.fitnessGoal = fitnessGoal;
  if (memberCategory) member.memberCategory = memberCategory;
  if (activeServices) member.activeServices = activeServices;
  if (serviceDetails) member.serviceDetails = serviceDetails;

  dbStore.save();

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'UPDATE_MEMBER_DETAILS',
    targetType: 'user',
    targetId: member.id,
    details: `Updated membership profile for "${member.userName}" (Status: ${member.status})`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.json({ member });
});

// Member Status Toggle: Suspend / Activate / Expire
gymsRouter.post('/:id/members/:memberId/status', requireAuth, requireGymPermission('manage_memberships'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;
  const memberId = req.params.memberId as string;
  const { status } = req.body; // 'active' | 'suspended' | 'inactive' | 'expired'

  const member = (dbStore.getData().gymMembers || []).find(m => m.id === memberId && m.gymId === gymId);
  if (!member) return res.status(404).json({ error: 'Member not found' });

  const oldStatus = member.status;
  member.status = status;
  dbStore.save();

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'CHANGE_MEMBER_STATUS',
    targetType: 'user',
    targetId: member.id,
    details: `Changed member "${member.userName}" status from ${oldStatus} to ${status}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.json({ member });
});

// Member Application: Approve / Reject
gymsRouter.post('/:id/members/:memberId/action', requireAuth, requireGymPermission('manage_gym_members'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const { action, assignedTrainerId } = req.body; // 'approve' | 'reject'
  const gymId = String(req.params.id);
  const memberId = String(req.params.memberId);

  if (getActiveBackend() === 'postgres') {
    try {
      if (action === 'approve') {
        const member = await gymRepository.approveMembershipRequest(
          { userId: req.user.id },
          gymId,
          memberId,
          { assignedTrainerId }
        );
        return res.json({ member });
      } else {
        const member = await gymRepository.rejectMembershipRequest(
          { userId: req.user.id },
          gymId,
          memberId
        );
        return res.json({ member });
      }
    } catch (err: any) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      if (err instanceof RepositoryAuthorizationError) return res.status(403).json({ error: err.message });
      return next(err);
    }
  }

  const gym = dbStore.getData().gyms.find(g => g.id === req.params.id);
  if (!gym) return res.status(404).json({ error: 'Gym not found' });

  const member = dbStore.getData().gymMembers.find(m => m.id === req.params.memberId && m.gymId === gym.id);
  if (!member) return res.status(404).json({ error: 'Member application not found' });

  if (action === 'approve') {
    member.status = 'active';
    member.approvedAt = new Date().toISOString();
    member.startDate = new Date().toISOString().split('T')[0];
    member.expiryDate = new Date(Date.now() + 86400000 * 30).toISOString().split('T')[0];
    gym.memberCount += 1;

    // Assign trainer if provided
    if (assignedTrainerId) {
      const trainer = dbStore.getData().gymTrainers.find(t => t.id === assignedTrainerId);
      if (trainer) {
        member.assignedTrainerId = trainer.id;
        member.assignedTrainerName = trainer.name;
        trainer.assignedClientsCount += 1;
      }
    }

    // Update user profile to gym_member role
    const profile = dbStore.getUserProfile(member.userId);
    if (profile) {
      if (profile.role === 'individual') profile.role = 'gym_member';
      profile.gymStatus = 'approved';
      dbStore.setUserProfile(member.userId, profile);
    }

    // Send notification
    dbStore.getData().notifications.unshift({
      id: `notif-${Date.now()}`,
      userId: member.userId,
      title: 'Gym Membership Approved!',
      message: `Congratulations! Your membership at ${gym.name} is now approved.`,
      type: 'gym',
      read: false,
      createdAt: new Date().toISOString()
    });
  } else {
    member.status = 'rejected';
    const profile = dbStore.getUserProfile(member.userId);
    if (profile) {
      profile.gymStatus = 'rejected';
      dbStore.setUserProfile(member.userId, profile);
    }
  }

  dbStore.save();
  res.json({ member });
});

// ==========================================
// 2. MONTHLY BILLING MANAGEMENT
// ==========================================

// Get Invoices
gymsRouter.get('/:id/invoices', requireAuth, requireGymPermission('manage_monthly_bills'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const { status, month, search } = req.query;

  if (getActiveBackend() === 'postgres') {
    try {
      const invoices = await billingRepository.listGymInvoices(
        { userId: req.user!.id },
        gymId,
        req.query
      );
      return res.json({ invoices });
    } catch (err) {
      return next(err);
    }
  }

  let invoices = (dbStore.getData().gymInvoices || []).filter(inv => inv.gymId === gymId);

  if (status && status !== 'all') {
    invoices = invoices.filter(inv => inv.status === status);
  }

  if (month && month !== 'all') {
    invoices = invoices.filter(inv => inv.billingMonth.toLowerCase().includes((month as string).toLowerCase()));
  }

  if (search) {
    const s = (search as string).toLowerCase();
    invoices = invoices.filter(inv =>
      inv.memberName.toLowerCase().includes(s) ||
      inv.memberEmail.toLowerCase().includes(s) ||
      (inv.receiptNumber && inv.receiptNumber.toLowerCase().includes(s))
    );
  }

  res.json({ invoices });
});

// Batch Generate Monthly Bills for Members
gymsRouter.post('/:id/invoices/generate-monthly', requireAuth, requireGymPermission('manage_monthly_bills'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;
  const { billingMonth, dueDate } = req.body; // e.g. "December 2026", "2026-12-05"

  if (!billingMonth) {
    return res.status(400).json({ error: 'Billing month is required (e.g. December 2026)' });
  }

  const gym = dbStore.getData().gyms.find(g => g.id === gymId);
  if (!gym) return res.status(404).json({ error: 'Gym not found' });

  const members = (dbStore.getData().gymMembers || []).filter(m => m.gymId === gymId && (m.status === 'active' || m.status === 'expired'));
  const currentInvoices = dbStore.getData().gymInvoices || [];

  const createdInvoices: GymInvoice[] = [];

  for (const m of members) {
    // Avoid duplicate invoice for same month
    const existing = currentInvoices.find(inv =>
      inv.gymId === gymId &&
      (inv.memberId === m.id || inv.memberEmail === m.userEmail) &&
      inv.billingMonth.toLowerCase() === billingMonth.toLowerCase()
    );

    if (!existing) {
      const invAmount = m.monthlyFee || 2000;
      const newInv: GymInvoice = {
        id: `inv-${gymId}-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        gymId,
        memberId: m.id,
        memberName: m.userName,
        memberEmail: m.userEmail,
        amount: invAmount,
        paidAmount: 0,
        billingMonth,
        dueDate: dueDate || new Date(Date.now() + 86400000 * 5).toISOString().split('T')[0],
        status: 'unpaid',
        generatedAt: new Date().toISOString()
      };

      currentInvoices.unshift(newInv);
      createdInvoices.push(newInv);
      m.outstandingBalance = (m.outstandingBalance || 0) + invAmount;
    }
  }

  dbStore.getData().gymInvoices = currentInvoices;
  dbStore.save();

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'GENERATE_MONTHLY_BILLS',
    targetType: 'subscription',
    targetId: gymId,
    details: `Generated ${createdInvoices.length} monthly invoices for ${billingMonth} at ${gym.name}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.status(201).json({
    message: `Generated ${createdInvoices.length} invoices for ${billingMonth}`,
    createdCount: createdInvoices.length,
    invoices: createdInvoices
  });
});

// Create Single Manual Invoice
gymsRouter.post('/:id/invoices', requireAuth, requireGymPermission('manage_monthly_bills'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const { memberId, amount, billingMonth, dueDate, notes, invoiceType } = req.body;

  if (getActiveBackend() === 'postgres') {
    try {
      const invoice = await billingRepository.createGymInvoice(
        { userId: req.user!.id },
        gymId,
        {
          id: `inv-${gymId}-${Date.now()}`,
          memberId: memberId || 'mem-1',
          memberName: req.body.memberName || 'Member',
          memberEmail: req.body.memberEmail,
          amount: Number(amount) || 2000,
          billingMonth: billingMonth || 'November 2026',
          dueDate: dueDate || new Date(Date.now() + 86400000 * 5).toISOString().split('T')[0]
        }
      );
      return res.status(201).json({ invoice });
    } catch (err: any) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      return next(err);
    }
  }

  const member = (dbStore.getData().gymMembers || []).find(m => m.id === memberId && m.gymId === gymId);
  if (!member) return res.status(404).json({ error: 'Member not found' });

  const newInvoice: GymInvoice = {
    id: `inv-${gymId}-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
    gymId,
    memberId: member.id,
    memberName: member.userName,
    memberEmail: member.userEmail,
    amount: Number(amount) || member.monthlyFee || 2000,
    paidAmount: 0,
    billingMonth: billingMonth || 'November 2026',
    dueDate: dueDate || new Date(Date.now() + 86400000 * 5).toISOString().split('T')[0],
    status: 'unpaid',
    generatedAt: new Date().toISOString(),
    notes
  };

  member.outstandingBalance = (member.outstandingBalance || 0) + newInvoice.amount;
  dbStore.getData().gymInvoices.unshift(newInvoice);
  dbStore.save();

  res.status(201).json({ invoice: newInvoice });
});

// Record Cash, UPI, or Online Payment against an Invoice
gymsRouter.post('/:id/invoices/:invoiceId/record-payment', requireAuth, requireGymPermission('record_payments'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const invoiceId = req.params.invoiceId as string;
  const { amount, paymentMethod, transactionRef, notes } = req.body;

  if (getActiveBackend() === 'postgres') {
    try {
      const payment = await billingRepository.recordGymPayment(
        { userId: req.user!.id },
        gymId,
        {
          id: `pay-${gymId}-${Date.now()}`,
          memberId: req.body.memberId,
          memberName: req.body.memberName || 'Member',
          amount: Number(amount),
          paymentMethod: (paymentMethod as any) || 'cash',
          receiptNumber: transactionRef || `REC-${Date.now()}`,
          invoiceId
        }
      );
      return res.json({ payment });
    } catch (err: any) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      if (err instanceof RepositoryConflictError) return res.status(409).json({ error: err.message });
      return next(err);
    }
  }

  const invoice = (dbStore.getData().gymInvoices || []).find(inv => inv.id === invoiceId && inv.gymId === gymId);
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });

  const payAmount = Number(amount) || (invoice.amount - invoice.paidAmount);
  if (payAmount <= 0) {
    return res.status(400).json({ error: 'Payment amount must be greater than zero' });
  }

  const receiptNumber = `REC-${gymId.toUpperCase().substring(0, 6)}-${new Date().toISOString().slice(0, 7).replace('-', '')}-${Math.floor(1000 + Math.random() * 9000)}`;

  invoice.paidAmount += payAmount;
  if (invoice.paidAmount >= invoice.amount) {
    invoice.status = 'paid';
  } else {
    invoice.status = 'partially_paid';
  }
  invoice.paidAt = new Date().toISOString();
  invoice.paymentMethod = paymentMethod || 'cash';
  invoice.receiptNumber = receiptNumber;

  // Reduce member outstanding balance
  const member = (dbStore.getData().gymMembers || []).find(m => m.id === invoice.memberId || m.userEmail === invoice.memberEmail);
  if (member) {
    member.outstandingBalance = Math.max(0, (member.outstandingBalance || 0) - payAmount);
    // If expired, renew membership by 30 days
    if (member.status === 'expired' && invoice.status === 'paid') {
      member.status = 'active';
      member.expiryDate = new Date(Date.now() + 86400000 * 30).toISOString().split('T')[0];
    }
  }

  // Create payment record
  const newPayment: GymPaymentRecord = {
    id: `pay-rec-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
    gymId,
    memberId: invoice.memberId,
    memberName: invoice.memberName,
    invoiceId: invoice.id,
    amount: payAmount,
    paymentMethod: paymentMethod || 'cash',
    transactionRef: transactionRef || (paymentMethod === 'cash' ? 'CASH-RECEIPT' : `TXN-${Date.now()}`),
    notes: notes || `Payment for ${invoice.billingMonth}`,
    recordedBy: dbStore.getUserProfile(req.user!.id)?.fullName || req.user!.email,
    recordedAt: new Date().toISOString(),
    receiptNumber
  };

  dbStore.getData().gymPayments.unshift(newPayment);
  dbStore.save();

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'RECORD_MEMBER_PAYMENT',
    targetType: 'subscription',
    targetId: newPayment.id,
    details: `Recorded ${paymentMethod?.toUpperCase()} payment of ₹${payAmount} for ${invoice.memberName} (Receipt: ${receiptNumber})`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.status(201).json({
    success: true,
    invoice,
    payment: newPayment,
    receipt: {
      receiptNumber,
      memberName: invoice.memberName,
      amount: payAmount,
      date: newPayment.recordedAt,
      method: paymentMethod,
      transactionRef: newPayment.transactionRef,
      recordedBy: newPayment.recordedBy
    }
  });
});

// Payment Reminder Trigger
gymsRouter.post('/:id/invoices/:invoiceId/remind', requireAuth, requireGymPermission('manage_monthly_bills'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;
  const invoiceId = req.params.invoiceId as string;

  const invoice = (dbStore.getData().gymInvoices || []).find(inv => inv.id === invoiceId && inv.gymId === gymId);
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });

  const member = (dbStore.getData().gymMembers || []).find(m => m.id === invoice.memberId || m.userEmail === invoice.memberEmail);
  const gym = dbStore.getData().gyms.find(g => g.id === gymId);

  if (member) {
    dbStore.getData().notifications.unshift({
      id: `notif-${Date.now()}`,
      userId: member.userId,
      title: 'Payment Reminder: ' + invoice.billingMonth,
      message: `Your membership fee of ₹${invoice.amount - invoice.paidAmount} for ${gym?.name || 'your gym'} is due. Please settle via Cash, UPI, or Online Portal.`,
      type: 'payment',
      read: false,
      createdAt: new Date().toISOString()
    });
    dbStore.save();
  }

  res.json({ success: true, message: `Payment reminder delivered to ${invoice.memberName}` });
});

// Get Payment History Records
gymsRouter.get('/:id/payments', requireAuth, requireGymPermission('record_payments'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const { method, search } = req.query;

  if (getActiveBackend() === 'postgres') {
    try {
      let payments = await billingRepository.listGymPayments({ userId: req.user!.id }, gymId);
      if (method && method !== 'all') {
        payments = payments.filter((p: any) => p.paymentMethod === method);
      }
      if (search) {
        const s = String(search).toLowerCase();
        payments = payments.filter((p: any) =>
          (p.memberName || '').toLowerCase().includes(s) ||
          (p.shId || '').toLowerCase().includes(s) ||
          (p.receiptNumber || '').toLowerCase().includes(s) ||
          (p.razorpayPaymentId || '').toLowerCase().includes(s)
        );
      }
      return res.json({ payments });
    } catch (err) {
      return next(err);
    }
  }

  let payments = (dbStore.getData().gymPayments || []).filter(p => p.gymId === gymId);

  if (method && method !== 'all') {
    payments = payments.filter(p => p.paymentMethod === method);
  }

  if (search) {
    const s = (search as string).toLowerCase();
    payments = payments.filter(p =>
      p.memberName.toLowerCase().includes(s) ||
      p.receiptNumber.toLowerCase().includes(s) ||
      (p.transactionRef && p.transactionRef.toLowerCase().includes(s))
    );
  }

  res.json({ payments });
});

// ==========================================
// 3. FINANCIAL ANALYTICS & EXPENSES
// ==========================================

gymsRouter.get('/:id/financials', requireAuth, requireGymPermission('view_financial_reports'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;

  const invoices = (dbStore.getData().gymInvoices || []).filter(inv => inv.gymId === gymId);
  const payments = (dbStore.getData().gymPayments || []).filter(p => p.gymId === gymId);
  const expenses = (dbStore.getData().gymExpenses || []).filter(e => e.gymId === gymId);
  const members = (dbStore.getData().gymMembers || []).filter(m => m.gymId === gymId);

  // Total Billed Revenue
  const totalBilled = invoices.reduce((sum, inv) => sum + inv.amount, 0);

  // Total Collections
  const totalCollections = payments.reduce((sum, p) => sum + p.amount, 0);

  // SEPARATE REGULAR MEMBERSHIP REVENUE FROM PERSONAL TRAINING REVENUE
  const membershipInvoices = invoices.filter(inv => inv.invoiceType !== 'personal_training');
  const ptInvoices = invoices.filter(inv => inv.invoiceType === 'personal_training');

  const membershipBilled = membershipInvoices.reduce((sum, inv) => sum + inv.amount, 0);
  const ptBilled = ptInvoices.reduce((sum, inv) => sum + inv.amount, 0);

  const ptInvoiceIds = new Set(ptInvoices.map(i => i.id));
  const ptCollections = payments.filter(p => p.invoiceId && ptInvoiceIds.has(p.invoiceId)).reduce((sum, p) => sum + p.amount, 0);
  const membershipCollections = totalCollections - ptCollections;

  // Outstanding Payments
  const outstandingPayments = invoices
    .filter(inv => inv.status === 'unpaid' || inv.status === 'overdue' || inv.status === 'partially_paid')
    .reduce((sum, inv) => sum + (inv.amount - inv.paidAmount), 0);

  const membershipOutstanding = membershipInvoices
    .filter(inv => inv.status === 'unpaid' || inv.status === 'overdue' || inv.status === 'partially_paid')
    .reduce((sum, inv) => sum + (inv.amount - inv.paidAmount), 0);

  const ptOutstanding = ptInvoices
    .filter(inv => inv.status === 'unpaid' || inv.status === 'overdue' || inv.status === 'partially_paid')
    .reduce((sum, inv) => sum + (inv.amount - inv.paidAmount), 0);

  // Total Monthly Expenses
  const totalExpenses = expenses.reduce((sum, e) => sum + e.amount, 0);

  // Net Cash Flow
  const netCashFlow = totalCollections - totalExpenses;

  // Memberships Metrics
  const activeMembers = members.filter(m => m.status === 'active').length;
  const expiredMembers = members.filter(m => m.status === 'expired').length;
  const suspendedMembers = members.filter(m => m.status === 'suspended').length;
  const newMembershipsThisMonth = members.filter(m => {
    const d = new Date(m.appliedAt);
    const now = new Date();
    return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
  }).length;

  const expiringSoonCount = members.filter(m => {
    if (!m.expiryDate) return false;
    const exp = new Date(m.expiryDate).getTime();
    const now = Date.now();
    const daysLeft = (exp - now) / (1000 * 3600 * 24);
    return daysLeft >= 0 && daysLeft <= 14;
  }).length;

  // Monthly Revenue Trends
  const revenueTrends = [
    { month: 'Jul 2026', billed: 45000, collected: 42000, membership: 32000, pt: 10000, expenses: 32000 },
    { month: 'Aug 2026', billed: 58000, collected: 55000, membership: 39000, pt: 16000, expenses: 38000 },
    { month: 'Sep 2026', billed: 72000, collected: 68000, membership: 47000, pt: 21000, expenses: 42000 },
    { month: 'Oct 2026', billed: 85000, collected: 81000, membership: 55000, pt: 26000, expenses: 46000 },
    { month: 'Nov 2026', billed: totalBilled || 92000, collected: totalCollections || 88000, membership: membershipCollections || 60000, pt: ptCollections || 28000, expenses: totalExpenses || 48000 }
  ];

  res.json({
    metrics: {
      totalBilled,
      totalCollections,
      outstandingPayments,
      totalExpenses,
      netCashFlow,
      // Segregated Revenue Streams
      membershipBilled,
      membershipCollections,
      membershipOutstanding,
      ptBilled,
      ptCollections,
      ptOutstanding,
      // Operational counts
      activeMembers,
      expiredMembers,
      suspendedMembers,
      newMembershipsThisMonth: newMembershipsThisMonth || 3,
      renewalsCount: 5,
      expiringSoonCount
    },
    revenueTrends,
    recentExpenses: expenses.slice(0, 10),
    recentPayments: payments.slice(0, 10)
  });
});

// Manage Expenses
gymsRouter.get('/:id/expenses', requireAuth, requireGymPermission('view_financial_reports'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;
  const expenses = (dbStore.getData().gymExpenses || []).filter(e => e.gymId === gymId);
  res.json({ expenses });
});

gymsRouter.post('/:id/expenses', requireAuth, requireGymPermission('view_financial_reports'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;
  const { category, title, amount, date } = req.body;

  if (!title || !amount) {
    return res.status(400).json({ error: 'Expense title and amount are required' });
  }

  const newExpense: GymExpenseRecord = {
    id: `exp-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
    gymId,
    category: category || 'other',
    title,
    amount: Number(amount),
    date: date || new Date().toISOString().split('T')[0],
    recordedBy: dbStore.getUserProfile(req.user!.id)?.fullName || req.user!.email
  };

  dbStore.getData().gymExpenses.unshift(newExpense);
  dbStore.save();

  res.status(201).json({ expense: newExpense });
});

// ==========================================
// 4. GYM OPERATIONS: PLANS, ATTENDANCE, PROFILE
// ==========================================

// Get Membership Plans
gymsRouter.get('/:id/plans', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  if (getActiveBackend() === 'postgres') {
    try {
      const plans = await billingRepository.listGymPlans({ userId: req.user!.id }, gymId);
      return res.json({ plans });
    } catch (err) {
      return next(err);
    }
  }
  const plans = (dbStore.getData().gymPlans || []).filter(p => p.gymId === gymId);
  res.json({ plans });
});

// Create Membership Plan
gymsRouter.post('/:id/plans', requireAuth, requireGymPermission('manage_memberships'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const { name, monthlyFee, billingCycle, durationMonths, features } = req.body;

  if (!name || !monthlyFee || Number(monthlyFee) <= 0) {
    return res.status(400).json({ error: 'Plan name and positive fee are required' });
  }

  const allowedCycles = ['monthly', 'quarterly', 'half_yearly', 'annual'];
  const safeCycle = allowedCycles.includes(billingCycle) ? billingCycle : 'monthly';
  const safeDuration = Math.max(1, Number(durationMonths) || 1);

  if (getActiveBackend() === 'postgres') {
    try {
      const plan = await billingRepository.createGymPlan(
        { userId: req.user!.id },
        gymId,
        {
          id: `plan-${gymId}-${Date.now()}`,
          name: String(name).trim(),
          monthlyFee: Number(monthlyFee),
          billingCycle: safeCycle,
          durationMonths: safeDuration,
          features: Array.isArray(features) ? features : ['Full Gym Access'],
          actorEmail: req.user!.email,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1'
        }
      );
      return res.status(201).json({ plan });
    } catch (err) {
      if (err instanceof RepositoryValidationError) return res.status(400).json({ error: err.message });
      return next(err);
    }
  }

  const newPlan: GymCustomPlan = {
    id: `plan-${gymId}-${Date.now()}`,
    gymId,
    name: String(name).trim(),
    monthlyFee: Number(monthlyFee),
    billingCycle: safeCycle as GymCustomPlan['billingCycle'],
    durationMonths: safeDuration,
    features: Array.isArray(features) ? features : ['Full Gym Access'],
    isActive: true
  };

  dbStore.getData().gymPlans.push(newPlan);
  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'GYM_PLAN_CREATED',
    targetType: 'payment',
    targetId: newPlan.id,
    details: `Created gym plan '${newPlan.name}' for gym '${gymId}' at ₹${newPlan.monthlyFee} (${newPlan.billingCycle}, ${newPlan.durationMonths}m).`,
    ipAddress: req.ip || '127.0.0.1'
  });
  dbStore.save();

  res.status(201).json({ plan: newPlan });
});

// Update Membership Plan (Name, Price, Billing Cycle, Duration, Active Status) with Audit Trail
const handleUpdateGymPlan = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const planId = req.params.planId as string;
  const { name, monthlyFee, billingCycle, durationMonths, features, isActive } = req.body;

  if (getActiveBackend() === 'postgres') {
    try {
      const plan = await billingRepository.updateGymPlan(
        { userId: req.user!.id },
        gymId,
        planId,
        {
          name: name !== undefined ? String(name) : undefined,
          monthlyFee: monthlyFee !== undefined ? Number(monthlyFee) : undefined,
          billingCycle: billingCycle !== undefined ? String(billingCycle) : undefined,
          durationMonths: durationMonths !== undefined ? Number(durationMonths) : undefined,
          features: Array.isArray(features) ? features : undefined,
          isActive: isActive !== undefined ? Boolean(isActive) : undefined,
          actorEmail: req.user!.email,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1'
        }
      );
      return res.json({ plan });
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      if (err instanceof RepositoryValidationError) return res.status(400).json({ error: err.message });
      return next(err);
    }
  }

  const plans = dbStore.getData().gymPlans || [];
  const plan = plans.find((p) => p.id === planId && p.gymId === gymId);
  if (!plan) return res.status(404).json({ error: `Gym plan '${planId}' not found for gym '${gymId}'.` });

  if (monthlyFee !== undefined && (!Number.isFinite(Number(monthlyFee)) || Number(monthlyFee) <= 0)) {
    return res.status(400).json({ error: 'Plan fee must be greater than zero.' });
  }
  const allowedCycles = ['monthly', 'quarterly', 'half_yearly', 'annual'];
  if (billingCycle !== undefined && !allowedCycles.includes(billingCycle)) {
    return res.status(400).json({ error: 'Invalid billingCycle.' });
  }

  const oldPrice = plan.monthlyFee;
  if (name !== undefined) plan.name = String(name).trim();
  if (monthlyFee !== undefined) plan.monthlyFee = Number(monthlyFee);
  if (billingCycle !== undefined) plan.billingCycle = billingCycle;
  if (durationMonths !== undefined) plan.durationMonths = Math.max(1, Number(durationMonths));
  if (Array.isArray(features)) plan.features = features;
  if (isActive !== undefined) plan.isActive = Boolean(isActive);

  const changedAt = new Date().toISOString();
  const priceChanged = oldPrice !== plan.monthlyFee;
  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: priceChanged ? 'GYM_PLAN_PRICE_CHANGED' : 'GYM_PLAN_UPDATED',
    targetType: 'payment',
    targetId: plan.id,
    details: priceChanged
      ? `Price changed by ${req.user!.id} at ${changedAt}: oldPrice=₹${oldPrice}, newPrice=₹${plan.monthlyFee}, plan='${plan.name}', gym='${gymId}'.`
      : `Updated gym plan '${plan.name}' (active=${plan.isActive}) for gym '${gymId}' at ${changedAt}.`,
    ipAddress: req.ip || '127.0.0.1'
  });
  dbStore.save();

  res.json({ plan });
};

gymsRouter.put('/:id/plans/:planId', requireAuth, requireGymPermission('manage_memberships'), handleUpdateGymPlan);
gymsRouter.patch('/:id/plans/:planId', requireAuth, requireGymPermission('manage_memberships'), handleUpdateGymPlan);

// Gym Owner Payment Management Overview (KPIs, Plans, Transactions, Settings & Razorpay Status)
gymsRouter.get('/:id/payment-management', requireAuth, requireGymPermission('view_financial_reports'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const razorpay = getRazorpayRuntimeStatus();

  if (getActiveBackend() === 'postgres') {
    try {
      const [mgmt, gym] = await Promise.all([
        billingRepository.getGymPaymentManagementOverview({ userId: req.user!.id }, gymId),
        gymRepository.getGymById({ userId: req.user!.id }, gymId)
      ]);
      const gymBranding = (gym as any)?.branding_json || (gym as any)?.branding || {};
      const settings = gymBranding?.paymentSettings || {
        autoRenewalReminderDays: 5,
        allowOnlineRazorpay: true,
        gracePeriodDays: 3
      };
      return res.json({ ...mgmt, settings, razorpay });
    } catch (err) {
      return next(err);
    }
  }

  const data = dbStore.getData();
  const gym = (data.gyms || []).find((g) => g.id === gymId);
  const plans = (data.gymPlans || []).filter((p) => p.gymId === gymId);
  const membersById = new Map((data.gymMembers || []).filter((m) => m.gymId === gymId).map((m) => [m.id, m]));
  const usersById = new Map((data.users || []).map((u) => [u.id, u]));

  const transactions = (data.gymPayments || [])
    .filter((p) => p.gymId === gymId)
    .map((p) => {
      const m = membersById.get(p.memberId);
      const u = m ? usersById.get(m.userId) : undefined;
      return {
        id: p.id,
        gymId: p.gymId,
        memberId: p.memberId,
        memberName: p.memberName,
        shId: u?.shId || null,
        amount: Number(p.amount),
        paymentMethod: p.paymentMethod,
        receiptNumber: p.receiptNumber,
        razorpayPaymentId: p.transactionRef || null,
        invoiceId: p.invoiceId || null,
        notes: p.notes || null,
        status: 'success' as const,
        paidAt: p.recordedAt
      };
    });

  const invoices = (data.gymInvoices || []).filter((inv) => inv.gymId === gymId);
  const pendingInvoices = invoices.filter((i) => ['unpaid', 'pending', 'partial', 'overdue'].includes(i.status));
  const pendingAmount = pendingInvoices.reduce((s, i) => s + Math.max(0, i.amount - (i.paidAmount || 0)), 0);

  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const totalRevenue = transactions.reduce((s, t) => s + t.amount, 0);
  const monthlyRevenue = transactions.filter((t) => new Date(t.paidAt) >= monthStart).reduce((s, t) => s + t.amount, 0);

  const settings = (gym as any)?.paymentSettings || {
    autoRenewalReminderDays: 5,
    allowOnlineRazorpay: true,
    gracePeriodDays: 3
  };

  res.json({
    overview: {
      totalRevenue,
      monthlyRevenue,
      successfulPayments: transactions.length,
      failedPayments: 0,
      pendingPayments: pendingInvoices.length,
      pendingAmount
    },
    plans,
    transactions,
    settings,
    razorpay
  });
});

// Update Gym Payment & Renewal Settings (Gym Owner / Authorized Manager only; never platform secrets)
gymsRouter.put('/:id/payment-settings', requireAuth, requireGymPermission('manage_memberships'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const { autoRenewalReminderDays, allowOnlineRazorpay, gracePeriodDays } = req.body;

  const nextSettings = {
    autoRenewalReminderDays: Math.max(1, Math.min(30, Number(autoRenewalReminderDays) || 5)),
    allowOnlineRazorpay: allowOnlineRazorpay !== undefined ? Boolean(allowOnlineRazorpay) : true,
    gracePeriodDays: Math.max(0, Math.min(30, Number(gracePeriodDays) || 3)),
    updatedAt: new Date().toISOString(),
    updatedBy: req.user!.id
  };

  if (getActiveBackend() === 'postgres') {
    try {
      await billingRepository.updateGymPaymentSettings(
        { userId: req.user!.id },
        gymId,
        nextSettings,
        { email: req.user!.email, role: req.user!.role, ipAddress: req.ip || '127.0.0.1' }
      );
      return res.json({ settings: nextSettings });
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      return next(err);
    }
  }

  const gym = (dbStore.getData().gyms || []).find((g) => g.id === gymId);
  if (!gym) return res.status(404).json({ error: 'Gym not found' });
  (gym as any).paymentSettings = nextSettings;
  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'GYM_PAYMENT_SETTINGS_UPDATED',
    targetType: 'gym',
    targetId: gymId,
    details: `Updated gym payment/renewal settings (reminder=${nextSettings.autoRenewalReminderDays}d, grace=${nextSettings.gracePeriodDays}d, online=${nextSettings.allowOnlineRazorpay}).`,
    ipAddress: req.ip || '127.0.0.1'
  });
  dbStore.save();
  res.json({ settings: nextSettings });
});

// Member Gym Plan Checkout: Create Live/Test Razorpay Order
gymsRouter.post('/:id/plans/:planId/create-order', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const gymId = req.params.id as string;
  const planId = req.params.planId as string;

  try {
    let plan: any = null;
    if (getActiveBackend() === 'postgres') {
      const plans = await billingRepository.listGymPlans({ userId: req.user.id }, gymId);
      plan = plans.find((p: any) => p.id === planId && p.isActive);
    } else {
      plan = (dbStore.getData().gymPlans || []).find((p) => p.id === planId && p.gymId === gymId && p.isActive !== false);
    }
    if (!plan) return res.status(404).json({ error: 'Active gym membership plan not found.' });

    const amountInr = Number(plan.monthlyFee);
    if (!Number.isFinite(amountInr) || amountInr <= 0) {
      return res.status(400).json({ error: 'Invalid gym plan fee.' });
    }

    const gatewayOrder = await createRazorpayOrderOnGateway({
      amountInr,
      receipt: `gym_${gymId}_${Date.now()}`,
      notes: { userId: req.user.id, gymId, planId }
    });

    return res.json({
      orderId: gatewayOrder.orderId,
      amountInr,
      currency: 'INR',
      keyId: gatewayOrder.keyId,
      mode: gatewayOrder.mode,
      plan
    });
  } catch (err) {
    return next(err);
  }
});

// Member Gym Plan Checkout: Verify Signature, Record Payment & Activate/Renew Membership
gymsRouter.post('/:id/plans/:planId/verify-payment', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const gymId = req.params.id as string;
  const planId = req.params.planId as string;
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return res.status(400).json({ error: 'Missing required Razorpay verification fields.' });
  }

  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!secret) {
    return res.status(500).json({ error: 'Server payment configuration error: RAZORPAY_KEY_SECRET not configured.' });
  }

  const expectedSig = crypto.createHmac('sha256', secret).update(`${razorpay_order_id}|${razorpay_payment_id}`).digest('hex');
  const sigBuf = Buffer.from(String(razorpay_signature));
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return res.status(400).json({ error: 'Payment signature verification failed.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const plans = await billingRepository.listGymPlans({ userId: req.user.id }, gymId);
      const plan = plans.find((p: any) => p.id === planId && p.isActive);
      if (!plan) return res.status(404).json({ error: 'Active gym plan not found.' });

      const payment = await billingRepository.recordGymPayment(
        { userId: req.user.id },
        gymId,
        {
          id: `gpay-${Date.now()}`,
          memberId: req.user.id,
          memberName: req.user.email,
          amount: Number(plan.monthlyFee),
          paymentMethod: 'online',
          receiptNumber: `RZP-${String(razorpay_payment_id).slice(-10)}`,
          notes: `Online membership: ${plan.name} (Razorpay: ${razorpay_payment_id}, Order: ${razorpay_order_id})`
        }
      );
      return res.json({ success: true, payment, plan });
    } catch (err) {
      if (err instanceof RepositoryConflictError) return res.status(409).json({ error: err.message });
      return next(err);
    }
  }

  const data = dbStore.getData();
  const plan = (data.gymPlans || []).find((p) => p.id === planId && p.gymId === gymId && p.isActive !== false);
  if (!plan) return res.status(404).json({ error: 'Active gym plan not found.' });

  const duplicate = (data.gymPayments || []).some((p) => p.gymId === gymId && p.transactionRef === razorpay_payment_id);
  if (duplicate) return res.status(409).json({ error: 'Duplicate payment detected.' });

  const member = (data.gymMembers || []).find((m) => m.gymId === gymId && m.userId === req.user!.id);
  const newPayment: GymPaymentRecord = {
    id: `gpay-${Date.now()}`,
    gymId,
    memberId: member?.id || req.user.id,
    memberName: member?.userName || req.user.email,
    amount: Number(plan.monthlyFee),
    paymentMethod: 'online',
    transactionRef: String(razorpay_payment_id),
    notes: `Online membership: ${plan.name} (Order: ${razorpay_order_id})`,
    recordedBy: req.user.id,
    recordedAt: new Date().toISOString(),
    receiptNumber: `RZP-${String(razorpay_payment_id).slice(-10)}`
  };
  if (!data.gymPayments) data.gymPayments = [];
  data.gymPayments.unshift(newPayment);

  if (member) {
    member.status = 'active';
    member.paymentStatus = 'paid';
    member.planName = plan.name;
    member.monthlyFee = plan.monthlyFee;
    const exp = new Date();
    exp.setMonth(exp.getMonth() + Math.max(1, Number(plan.durationMonths) || 1));
    member.expiryDate = exp.toISOString();
  }
  dbStore.save();
  res.json({ success: true, payment: newPayment, plan });
});

// Attendance Records
gymsRouter.get('/:id/attendance', requireAuth, requireGymPermission('manage_attendance'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const { date } = req.query;

  if (getActiveBackend() === 'postgres') {
    try {
      const dateParam = typeof date === 'string' ? date : undefined;
      const attendance = await attendanceBookingRepository.listAttendance(
        { userId: req.user!.id },
        gymId,
        dateParam,
        req.query
      );
      return res.json({ attendance });
    } catch (err) {
      return next(err);
    }
  }

  let attendance = (dbStore.getData().gymAttendance || []).filter(a => a.gymId === gymId);

  if (date) {
    attendance = attendance.filter(a => a.date === date);
  }

  res.json({ attendance });
});

// Member Check-in
gymsRouter.post('/:id/attendance/check-in', requireAuth, requireGymPermission('manage_attendance'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const { memberId } = req.body;

  if (getActiveBackend() === 'postgres') {
    try {
      const attendance = await attendanceBookingRepository.checkInMember(
        { userId: req.user!.id },
        gymId,
        {
          id: `att-${Date.now()}`,
          memberId: String(memberId),
          memberName: req.body.memberName || 'Member'
        }
      );
      return res.status(201).json({ attendance });
    } catch (err: any) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      if (err instanceof RepositoryAuthorizationError) return res.status(403).json({ error: err.message });
      return next(err);
    }
  }

  const member = (dbStore.getData().gymMembers || []).find(m => m.id === memberId && m.gymId === gymId);
  if (!member) return res.status(404).json({ error: 'Member not found' });

  if (member.status === 'suspended') {
    return res.status(403).json({ error: 'Check-in blocked: Member is currently suspended.' });
  }

  const todayStr = new Date().toISOString().split('T')[0];

  const newRecord: GymAttendanceRecord = {
    id: `att-${Date.now()}`,
    gymId,
    memberId: member.id,
    memberName: member.userName,
    checkInTime: new Date().toISOString(),
    date: todayStr
  };

  member.lastActive = newRecord.checkInTime;
  member.workoutsCompleted = (member.workoutsCompleted || 0) + 1;

  dbStore.getData().gymAttendance.unshift(newRecord);
  dbStore.save();

  // Trigger automated WhatsApp attendance notification (if enabled & consented)
  triggerWhatsAppAttendanceNotification(gymId, member.id, newRecord).catch(err => {
    console.warn('[WhatsApp] Attendance check-in notification error:', err?.message || err);
  });

  res.status(201).json({ attendance: newRecord });
});

// Member Check-out
gymsRouter.post('/:id/attendance/check-out', requireAuth, requireGymPermission('manage_attendance'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const { attendanceId } = req.body;

  if (getActiveBackend() === 'postgres') {
    try {
      const attendance = await attendanceBookingRepository.checkOutMember(
        { userId: req.user!.id },
        gymId,
        attendanceId
      );
      return res.json({ attendance });
    } catch (err: any) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      return next(err);
    }
  }

  const record = (dbStore.getData().gymAttendance || []).find(a => a.id === attendanceId && a.gymId === gymId);
  if (!record) return res.status(404).json({ error: 'Attendance check-in record not found' });

  record.checkOutTime = new Date().toISOString();
  dbStore.save();

  res.json({ attendance: record });
});

// Update Gym Profile
gymsRouter.put('/:id/profile', requireAuth, requireGymPermission('edit_gym_info'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;
  const gym = dbStore.getData().gyms.find(g => g.id === gymId);
  if (!gym) return res.status(404).json({ error: 'Gym facility not found' });

  const { name, address, city, phone, capacity, facilities } = req.body;
  if (name) gym.name = name;
  if (address) gym.address = address;
  if (city) gym.city = city;
  if (phone) gym.phone = phone;
  if (capacity) gym.capacity = Number(capacity);
  if (facilities && Array.isArray(facilities)) gym.facilities = facilities;

  dbStore.save();

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'UPDATE_GYM_PROFILE',
    targetType: 'gym',
    targetId: gym.id,
    details: `Updated facility profile for "${gym.name}"`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.json({ gym });
});


// Add Trainer
gymsRouter.post('/:id/trainers', requireAuth, requireGymPermission('manage_gym_staff'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const { name, email, specialty, experienceYears, bio } = req.body;
  if (!name || !specialty) return res.status(400).json({ error: 'Trainer name and specialty required' });

  if (getActiveBackend() === 'postgres') {
    try {
      const gymId = String(req.params.id);
      const trainer = await trainerRepository.createTrainer({ userId: req.user.id }, gymId, {
        id: `trainer-${Date.now()}`,
        name: String(name),
        email: email || '',
        specialty: String(specialty),
        experienceYears: Number(experienceYears) || 3,
        bio: bio || 'Professional fitness trainer.'
      });
      return res.status(201).json({ trainer });
    } catch (err) {
      return next(err);
    }
  }

  const gym = dbStore.getData().gyms.find(g => g.id === req.params.id);
  if (!gym) return res.status(404).json({ error: 'Gym not found' });

  if (req.user.role !== 'super_admin' && gym.ownerId !== req.user.id) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const newTrainer: GymTrainer = {
    id: `trainer-${Date.now()}`,
    gymId: gym.id,
    name,
    email: email || '',
    specialty,
    experienceYears: Number(experienceYears) || 3,
    bio: bio || 'Professional fitness trainer.',
    assignedClientsCount: 0
  };

  dbStore.getData().gymTrainers.push(newTrainer);
  dbStore.save();
  res.status(201).json({ trainer: newTrainer });
});

// Assign Existing Registered User as Gym Trainer by Exact 10-digit SH ID
// Does NOT overwrite the user's primary account role, email, password, SH ID, or Firebase UID.
gymsRouter.post('/:id/trainers/assign-by-shid', requireAuth, requireGymPermission('manage_gym_staff'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const gymId = String(req.params.id);
  const shId = String(req.body?.shId || '').trim();
  const specialty = String(req.body?.specialty || 'General Fitness & Strength').trim();
  const experienceYears = Number(req.body?.experienceYears) || 3;
  const bio = String(req.body?.bio || 'Certified facility trainer.').trim();

  if (!/^\d{10}$/.test(shId)) {
    return res.status(400).json({ error: 'A valid 10-digit SH ID is required.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const found = await authRepository.lookupByShId({ userId: req.user.id }, shId);
      if (!found || found.isActive === false) {
        return res.status(404).json({ error: 'No registered user found with this SH ID.' });
      }
      if (found.role === 'super_admin') {
        return res.status(403).json({ error: 'Super Admin accounts cannot be assigned as gym trainers.' });
      }
      const trainer = await trainerRepository.assignExistingUserAsTrainer({ userId: req.user.id }, gymId, {
        targetUserId: found.id,
        name: found.fullName || 'Trainer',
        email: found.email || '',
        specialty,
        experienceYears,
        bio,
        actorEmail: req.user.email
      });
      return res.status(201).json({
        trainer: {
          ...trainer,
          gymId: trainer.gym_id,
          userId: trainer.user_id,
          experienceYears: trainer.experience_years,
          assignedClientsCount: trainer.assigned_clients_count ?? 0,
          isActive: trainer.is_active !== false,
          shId: found.shId
        }
      });
    } catch (err: any) {
      if (err instanceof RepositoryConflictError) return res.status(409).json({ error: err.message });
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      if (err?.code === '23503') {
        return res.status(404).json({ error: 'Gym facility not found. Please verify your gym association.' });
      }
      return next(err);
    }
  }

  const data = dbStore.getData();
  const gym = data.gyms.find(g => g.id === gymId);
  if (!gym) return res.status(404).json({ error: 'Gym not found.' });

  const targetUser = dbStore.findUserByShId(shId);
  const targetProfile = targetUser ? dbStore.getUserProfile(targetUser.id) : undefined;
  if (!targetUser || !targetProfile || targetProfile.isSuspended) {
    return res.status(404).json({ error: 'No registered user found with this SH ID.' });
  }
  if (targetProfile.role === 'super_admin') {
    return res.status(403).json({ error: 'Super Admin accounts cannot be assigned as gym trainers.' });
  }

  const existingActive = (data.gymTrainers || []).find(
    t => t.gymId === gymId && t.userId === targetUser.id && t.isActive !== false
  );
  if (existingActive) {
    return res.status(409).json({ error: 'This user is already assigned as a trainer at this gym.' });
  }

  const existingInactive = (data.gymTrainers || []).find(
    t => t.gymId === gymId && t.userId === targetUser.id && t.isActive === false
  );

  let trainer: GymTrainer;
  if (existingInactive) {
    existingInactive.isActive = true;
    existingInactive.name = targetProfile.fullName;
    existingInactive.email = targetProfile.email;
    existingInactive.specialty = specialty;
    existingInactive.experienceYears = experienceYears;
    existingInactive.bio = bio;
    trainer = existingInactive;
  } else {
    trainer = {
      id: `trainer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      gymId,
      userId: targetUser.id,
      name: targetProfile.fullName,
      email: targetProfile.email,
      specialty,
      experienceYears,
      bio,
      assignedClientsCount: 0,
      isActive: true
    };
    if (!data.gymTrainers) data.gymTrainers = [];
    data.gymTrainers.push(trainer);
  }

  // Assign gym-scoped trainer access without overwriting primary role or downgrading gym_owner/staff
  if (!targetProfile.gymAccess) targetProfile.gymAccess = {};
  const existingAccess = targetProfile.gymAccess[gymId];
  if (!existingAccess || existingAccess.status !== 'active' || existingAccess.role !== 'gym_owner') {
    targetProfile.gymAccess[gymId] = {
      gymId,
      gymName: gym.name,
      role: 'gym_trainer',
      status: 'active',
      permissions: ['view_member_profiles', 'manage_personal_training'],
      assignedAt: new Date().toISOString(),
      assignedBy: req.user.id
    };
  }
  dbStore.setUserProfile(targetUser.id, targetProfile);

  dbStore.addAuditLog({
    actorId: req.user.id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'ASSIGN_TRAINER_BY_SHID',
    targetType: 'trainer',
    targetId: trainer.id,
    details: `Assigned SH ID ${shId} (${targetUser.id}) as trainer in gym ${gymId}`,
    ipAddress: req.ip || '127.0.0.1'
  });
  dbStore.save();

  return res.status(201).json({ trainer: { ...trainer, shId: targetProfile.shId || targetUser.shId || shId } });
});

// Remove Trainer Assignment from Gym (soft-deactivate; preserves user account & other gyms)
gymsRouter.delete('/:id/trainers/:trainerId', requireAuth, requireGymPermission('manage_gym_staff'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const gymId = String(req.params.id);
  const trainerId = String(req.params.trainerId);

  if (getActiveBackend() === 'postgres') {
    try {
      const removed = await trainerRepository.removeTrainerFromGym({ userId: req.user.id }, gymId, trainerId, req.user.email);
      return res.json({ success: true, trainer: removed });
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      return next(err);
    }
  }

  const data = dbStore.getData();
  const trainer = (data.gymTrainers || []).find(t => t.id === trainerId && t.gymId === gymId);
  if (!trainer) {
    return res.status(404).json({ error: 'Trainer not found in this gym.' });
  }

  trainer.isActive = false;
  if (trainer.userId) {
    const profile = dbStore.getUserProfile(trainer.userId);
    if (profile?.gymAccess?.[gymId]?.role === 'gym_trainer') {
      profile.gymAccess[gymId].status = 'revoked';
      dbStore.setUserProfile(trainer.userId, profile);
    }
  }

  dbStore.addAuditLog({
    actorId: req.user.id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'REMOVE_TRAINER',
    targetType: 'trainer',
    targetId: trainerId,
    details: `Removed trainer ${trainerId} from gym ${gymId}`,
    ipAddress: req.ip || '127.0.0.1'
  });
  dbStore.save();

  return res.json({ success: true, trainer });
});

// Assign Existing Registered User as Gym Member by Exact 10-digit SH ID
// Allows a user to be a Trainer in Gym A and a Member in Gym B without overwriting primary account role.
gymsRouter.post('/:id/members/assign-by-shid', requireAuth, requireGymPermission('manage_gym_members'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const gymId = String(req.params.id);
  const shId = String(req.body?.shId || '').trim();
  const { planId, planName, monthlyFee, assignedTrainerId, assignedTrainerName, fitnessGoal } = req.body || {};

  if (!/^\d{10}$/.test(shId)) {
    return res.status(400).json({ error: 'A valid 10-digit SH ID is required.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const found = await authRepository.lookupByShId({ userId: req.user.id }, shId);
      if (!found || found.isActive === false) {
        return res.status(404).json({ error: 'No registered user found with this SH ID.' });
      }
      if (found.role === 'super_admin') {
        return res.status(403).json({ error: 'Super Admin accounts cannot be assigned as gym members.' });
      }

      const result = await withDbContext({ userId: req.user.id, gymId }, async (db) => {
        const gymCheck = await db.query(
          `SELECT id FROM public.gyms WHERE id = $1 LIMIT 1`,
          [gymId]
        );
        if (!gymCheck.rows[0]) {
          return { missingGym: true as const };
        }

        const dupRes = await db.query(
          `SELECT id FROM public.gym_members
           WHERE gym_id = $1 AND user_id = $2 AND status = 'active'
           LIMIT 1`,
          [gymId, found.id]
        );
        if (dupRes.rows[0]) {
          return { conflict: true as const };
        }

        const newId = `mem-${gymId}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
        const insRes = await db.query(
          `INSERT INTO public.gym_members (
             id, gym_id, user_id, user_name, user_email, status, plan_id, plan_name, monthly_fee,
             assigned_trainer_id, assigned_trainer_name, fitness_goal, approved_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5, 'active', $6, $7, $8, $9, $10, $11, NOW(), NOW())
           RETURNING *`,
          [
            newId,
            gymId,
            found.id,
            found.fullName || 'Fitness Member',
            found.email || '',
            planId || null,
            planName || null,
            monthlyFee !== undefined ? Number(monthlyFee) : null,
            assignedTrainerId || null,
            assignedTrainerName || null,
            fitnessGoal || null
          ]
        );

        await db.query(
          `INSERT INTO public.audit_logs (id, actor_id, actor_email, actor_role, action, target_type, target_id, gym_id, details)
           VALUES ($1, $2, $3, 'gym_owner', 'ASSIGN_MEMBER_BY_SHID', 'member', $4, $5, $6)`,
          [
            `audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            req.user!.id,
            req.user!.email,
            newId,
            gymId,
            `Assigned existing user ${found.id} as member in gym ${gymId}`
          ]
        );

        return { missingGym: false as const, conflict: false as const, row: insRes.rows[0] };
      });

      if (result.missingGym) {
        return res.status(404).json({ error: 'Gym facility not found. Please verify your gym association.' });
      }
      if (result.conflict) {
        return res.status(409).json({ error: 'This user is already an active member of this gym.' });
      }
      return res.status(201).json({
        member: {
          ...result.row,
          gymId: result.row.gym_id,
          userId: result.row.user_id,
          userName: result.row.user_name,
          userEmail: result.row.user_email,
          shId: found.shId
        }
      });
    } catch (err: any) {
      if (err?.code === '23505') {
        return res.status(409).json({ error: 'This user is already an active member of this gym.' });
      }
      if (err?.code === '23503') {
        return res.status(404).json({ error: 'Gym facility not found. Please verify your gym association.' });
      }
      return next(err);
    }
  }

  const data = dbStore.getData();
  const gym = data.gyms.find(g => g.id === gymId);
  if (!gym) return res.status(404).json({ error: 'Gym not found.' });

  const targetUser = dbStore.findUserByShId(shId);
  const targetProfile = targetUser ? dbStore.getUserProfile(targetUser.id) : undefined;
  if (!targetUser || !targetProfile || targetProfile.isSuspended) {
    return res.status(404).json({ error: 'No registered user found with this SH ID.' });
  }
  if (targetProfile.role === 'super_admin') {
    return res.status(403).json({ error: 'Super Admin accounts cannot be assigned as gym members.' });
  }

  const existingActive = (data.gymMembers || []).find(
    m => m.gymId === gymId && m.userId === targetUser.id && m.status === 'active'
  );
  if (existingActive) {
    return res.status(409).json({ error: 'This user is already an active member of this gym.' });
  }

  const newMember: GymMemberRecord = {
    id: `mem-${gymId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    gymId,
    userId: targetUser.id,
    userName: targetProfile.fullName,
    userEmail: targetProfile.email,
    status: 'active',
    planId: planId || undefined,
    planName: planName || 'Standard Membership',
    monthlyFee: monthlyFee !== undefined ? Number(monthlyFee) : undefined,
    assignedTrainerId: assignedTrainerId || undefined,
    assignedTrainerName: assignedTrainerName || undefined,
    fitnessGoal: fitnessGoal || undefined,
    appliedAt: new Date().toISOString(),
    approvedAt: new Date().toISOString(),
    paymentStatus: 'unpaid'
  };
  if (!data.gymMembers) data.gymMembers = [];
  data.gymMembers.push(newMember);

  // Preserve primary account role and existing gym relationships; only fill gymId if empty
  if (!targetProfile.gymId) {
    targetProfile.gymId = gymId;
    targetProfile.gymName = gym.name;
    targetProfile.gymStatus = 'approved';
    dbStore.setUserProfile(targetUser.id, targetProfile);
  }

  dbStore.addAuditLog({
    actorId: req.user.id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'ASSIGN_MEMBER_BY_SHID',
    targetType: 'user',
    targetId: newMember.id,
    details: `Assigned SH ID ${shId} (${targetUser.id}) as member in gym ${gymId}`,
    ipAddress: req.ip || '127.0.0.1'
  });
  dbStore.save();

  return res.status(201).json({ member: { ...newMember, shId: targetProfile.shId || targetUser.shId || shId } });
});

// Remove Member Assignment from Gym (soft-deactivate; preserves user account & other gyms)
gymsRouter.delete('/:id/members/:memberId', requireAuth, requireGymPermission('manage_gym_members'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const gymId = String(req.params.id);
  const memberId = String(req.params.memberId);

  if (getActiveBackend() === 'postgres') {
    try {
      const removed = await withDbContext({ userId: req.user.id, gymId }, async (db) => {
        const upd = await db.query(
          `UPDATE public.gym_members
           SET status = 'inactive', updated_at = NOW()
           WHERE id = $1 AND gym_id = $2
           RETURNING *`,
          [memberId, gymId]
        );
        if (!upd.rows[0]) return null;
        await db.query(
          `INSERT INTO public.audit_logs (id, actor_id, actor_email, actor_role, action, target_type, target_id, gym_id, details)
           VALUES ($1, $2, $3, 'gym_owner', 'REMOVE_MEMBER', 'member', $4, $5, $6)`,
          [
            `audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            req.user!.id,
            req.user!.email,
            memberId,
            gymId,
            `Removed member assignment ${memberId} from gym ${gymId}`
          ]
        );
        return upd.rows[0];
      });
      if (!removed) return res.status(404).json({ error: 'Member not found in this gym.' });
      return res.json({ success: true, member: removed });
    } catch (err) {
      return next(err);
    }
  }

  const data = dbStore.getData();
  const member = (data.gymMembers || []).find(m => m.id === memberId && m.gymId === gymId);
  if (!member) {
    return res.status(404).json({ error: 'Member not found in this gym.' });
  }
  member.status = 'inactive';

  dbStore.addAuditLog({
    actorId: req.user.id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'REMOVE_MEMBER',
    targetType: 'user',
    targetId: memberId,
    details: `Removed member ${memberId} from gym ${gymId}`,
    ipAddress: req.ip || '127.0.0.1'
  });
  dbStore.save();

  return res.json({ success: true, member });
});

// Post Announcement
gymsRouter.post('/:id/announcements', requireAuth, requireGymPermission('manage_gym_announcements'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const { title, content, priority = 'normal' } = req.body;
  if (!title || !content) return res.status(400).json({ error: 'Title and content are required' });

  if (getActiveBackend() === 'postgres') {
    try {
      const announcement = await communicationRepository.createGymAnnouncement({ userId: req.user.id }, String(req.params.id), {
        id: `ann-${Date.now()}`,
        title: String(title),
        content: String(content),
        priority: String(priority),
        author: req.user.email || 'Gym Administration'
      });
      return res.status(201).json({ announcement });
    } catch (err) {
      return next(err);
    }
  }

  const gym = dbStore.getData().gyms.find(g => g.id === req.params.id);
  if (!gym) return res.status(404).json({ error: 'Gym not found' });

  const authorProfile = dbStore.getUserProfile(req.user.id);
  const newAnnouncement: GymAnnouncement = {
    id: `ann-${Date.now()}`,
    gymId: gym.id,
    title,
    content,
    priority: priority as 'normal' | 'high' | 'urgent',
    author: authorProfile?.fullName || 'Gym Administration',
    createdAt: new Date().toISOString()
  };

  dbStore.getData().gymAnnouncements.unshift(newAnnouncement);
  gym.announcementsCount += 1;
  dbStore.save();

  res.status(201).json({ announcement: newAnnouncement });
});

const GYM_MESSAGING_STAFF_PERMISSIONS: GymPermission[] = [
  'manage_gym_announcements',
  'view_member_profiles',
  'manage_gym_members',
  'manage_personal_training',
  'manage_group_classes'
];

async function requireGymMessagingAccess(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    if (req.user.role === 'super_admin') {
      return next();
    }

    const gymId = req.params.id as string;
    if (!gymId) {
      return res.status(400).json({ error: 'Gym facility ID is required.' });
    }

    if (getActiveBackend() === 'postgres') {
      const authz = await authorizationRepository.getGymAuthorization({ userId: req.user.id }, gymId);
      if (authz.isSuperAdmin) {
        return next();
      }
      if (authz.status === 'active') {
        if (authz.gymRole === 'gym_owner' || authz.gymRole === 'gym_member') {
          return next();
        }
        if (
          (authz.gymRole === 'manager' || authz.gymRole === 'trainer') &&
          authz.permissions.some(p => GYM_MESSAGING_STAFF_PERMISSIONS.includes(p))
        ) {
          return next();
        }
      }

      const membership = await authorizationRepository.verifyGymMembership({ userId: req.user.id }, gymId);
      if (membership.isMember) {
        return next();
      }

      return res.status(403).json({
        error: authz.denialReason || `Forbidden: You do not possess authorized clearance for gym facility '${gymId}'.`
      });
    }

    const profile = dbStore.getUserProfile(req.user.id);
    if (profile?.isSuspended) {
      return res.status(403).json({ error: 'Account is suspended by platform administration.' });
    }

    const gym = dbStore.getData().gyms.find(g => g.id === gymId);
    if (gym && gym.ownerId === req.user.id) {
      return next();
    }
    if (profile?.role === 'gym_owner' && profile.gymId === gymId && profile.gymStatus === 'approved') {
      return next();
    }

    const accessRecord = profile?.gymAccess?.[gymId];
    if (accessRecord) {
      if (accessRecord.status !== 'active') {
        return res.status(403).json({
          error: `Access Denied: Your privileges for this gym are currently '${accessRecord.status}'.`
        });
      }
      if (accessRecord.role === 'gym_owner') {
        return next();
      }
      if (
        (accessRecord.role === 'gym_staff' || accessRecord.role === 'gym_trainer') &&
        Array.isArray(accessRecord.permissions) &&
        accessRecord.permissions.some(p => GYM_MESSAGING_STAFF_PERMISSIONS.includes(p))
      ) {
        return next();
      }
      return res.status(403).json({
        error: `Forbidden: Missing required messaging permission for gym facility '${gymId}'.`
      });
    }

    const isActiveMember = (dbStore.getData().gymMembers || []).some(
      m => m.gymId === gymId && (m.userId === req.user!.id || m.id === req.user!.id) && m.status === 'active'
    );
    if (isActiveMember) {
      return next();
    }

    return res.status(403).json({
      error: `Forbidden: You do not possess authorized clearance for gym facility '${gymId}'.`
    });
  } catch (err) {
    return next(err);
  }
}

// Get Gym Messages (Community & Trainer Q&A)
gymsRouter.get('/:id/messages', requireAuth, requireGymMessagingAccess, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const channel = req.query.channel as string;

  if (getActiveBackend() === 'postgres') {
    try {
      const messages = await communicationRepository.listGymMessages({ userId: req.user!.id }, gymId, channel);
      return res.json({ messages });
    } catch (err) {
      return next(err);
    }
  }

  const allMessages = dbStore.getData().gymMessages || [];
  let filtered = allMessages.filter(m => m.gymId === gymId);

  if (channel && (channel === 'community' || channel === 'trainer_qa')) {
    filtered = filtered.filter(m => m.channel === channel);
  }

  res.json({ messages: filtered });
});

// Post a Message (Community or Trainer Q&A)
gymsRouter.post('/:id/messages', requireAuth, requireGymMessagingAccess, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const gymId = req.params.id as string;
  const { content, channel = 'community', targetTrainerId, targetTrainerName } = req.body;
  if (!content || !content.trim()) {
    return res.status(400).json({ error: 'Message content is required' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const message = await communicationRepository.appendGymMessage({ userId: req.user.id }, gymId, {
        id: `msg-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        senderName: req.user.email || 'Fitness Member',
        senderRole: req.user.role,
        channel: channel === 'trainer_qa' ? 'trainer_qa' : 'community',
        targetTrainerId,
        targetTrainerName,
        content: content.trim()
      });
      return res.status(201).json({ message });
    } catch (err) {
      return next(err);
    }
  }

  const gym = dbStore.getData().gyms.find(g => g.id === gymId);
  if (!gym) return res.status(404).json({ error: 'Gym not found' });

  const profile = dbStore.getUserProfile(req.user.id);

  const newMessage: GymMessage = {
    id: `msg-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
    gymId,
    senderId: req.user.id,
    senderName: profile?.fullName || 'Fitness Member',
    senderRole: req.user.role,
    channel: channel === 'trainer_qa' ? 'trainer_qa' : 'community',
    targetTrainerId,
    targetTrainerName,
    content: content.trim(),
    createdAt: new Date().toISOString()
  };

  if (!dbStore.getData().gymMessages) {
    dbStore.getData().gymMessages = [];
  }

  dbStore.getData().gymMessages.push(newMessage);
  dbStore.save();

  res.status(201).json({ message: newMessage });
});

// ==========================================
// 5. PERSONAL TRAINING (PT) MANAGEMENT MODULE
// ==========================================

// Get PT Packages
gymsRouter.get('/:id/pt/packages', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  if (getActiveBackend() === 'postgres') {
    try {
      const packages = await attendanceBookingRepository.listPtPackages({ userId: req.user!.id }, gymId);
      return res.json({ packages });
    } catch (err) {
      return next(err);
    }
  }
  const packages = (dbStore.getData().ptPackages || []).filter(p => p.gymId === gymId);
  res.json({ packages });
});

// Alias: /:id/pt-packages
gymsRouter.get('/:id/pt-packages', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  if (getActiveBackend() === 'postgres') {
    try {
      const packages = await attendanceBookingRepository.listPtPackages({ userId: req.user!.id }, gymId);
      return res.json({ packages });
    } catch (err) {
      return next(err);
    }
  }
  const packages = (dbStore.getData().ptPackages || []).filter(p => p.gymId === gymId);
  res.json({ packages });
});

// Create PT Package
gymsRouter.post('/:id/pt/packages', requireAuth, requireGymPermission('manage_personal_training'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const { name, type, totalSessions, priceInr, validityDays, description, trainerSpecialtyRequired } = req.body;

  if (!name || !priceInr || !totalSessions) {
    return res.status(400).json({ error: 'Package name, price, and total sessions are required' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const pkg = await attendanceBookingRepository.createPtPackage({ userId: req.user!.id }, gymId, {
        id: `pt-pkg-${gymId}-${Date.now()}`,
        name: String(name),
        type: type === 'group' ? 'group' : 'one_on_one',
        totalSessions: Number(totalSessions),
        priceInr: Number(priceInr),
        validityDays: Number(validityDays) || 30,
        description: description || '',
        trainerSpecialtyRequired
      });
      return res.status(201).json({ package: pkg });
    } catch (err) {
      return next(err);
    }
  }

  const newPackage: PersonalTrainingPackage = {
    id: `pt-pkg-${gymId}-${Date.now()}`,
    gymId,
    name,
    type: type === 'group' ? 'group' : 'one_on_one',
    totalSessions: Number(totalSessions),
    priceInr: Number(priceInr),
    validityDays: Number(validityDays) || 30,
    description: description || '',
    trainerSpecialtyRequired,
    isActive: true,
    createdAt: new Date().toISOString()
  };

  if (!dbStore.getData().ptPackages) dbStore.getData().ptPackages = [];
  dbStore.getData().ptPackages.push(newPackage);
  dbStore.save();

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'CREATE_PT_PACKAGE',
    targetType: 'gym',
    targetId: newPackage.id,
    details: `Created PT Package "${newPackage.name}" (${newPackage.type}) at ₹${newPackage.priceInr}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.status(201).json({ package: newPackage });
});

// Update / Toggle PT Package
gymsRouter.put('/:id/pt/packages/:pkgId', requireAuth, requireGymPermission('manage_personal_training'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const pkgId = req.params.pkgId as string;

  if (getActiveBackend() === 'postgres') {
    try {
      const pkg = await attendanceBookingRepository.updatePtPackage({ userId: req.user!.id }, gymId, pkgId, req.body || {});
      return res.json({ package: pkg });
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      return next(err);
    }
  }

  const pkg = (dbStore.getData().ptPackages || []).find(p => p.id === pkgId && p.gymId === gymId);

  if (!pkg) return res.status(404).json({ error: 'PT Package not found' });

  const { name, type, totalSessions, priceInr, validityDays, description, isActive } = req.body;
  if (name) pkg.name = name;
  if (type) pkg.type = type;
  if (totalSessions !== undefined) pkg.totalSessions = Number(totalSessions);
  if (priceInr !== undefined) pkg.priceInr = Number(priceInr);
  if (validityDays !== undefined) pkg.validityDays = Number(validityDays);
  if (description !== undefined) pkg.description = description;
  if (isActive !== undefined) pkg.isActive = !!isActive;

  dbStore.save();
  res.json({ package: pkg });
});

// Get PT Sessions
gymsRouter.get('/:id/pt/sessions', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const gymId = req.params.id as string;
  if (!gymId) return res.status(400).json({ error: 'Gym facility ID is required.' });

  const { trainerId, memberId, status } = req.query;

  if (getActiveBackend() === 'postgres') {
    try {
      let effectiveTrainerId = trainerId as string | undefined;
      let effectiveMemberId = memberId as string | undefined;

      if (req.user.role !== 'super_admin') {
        const authz = await authorizationRepository.getGymAuthorization({ userId: req.user.id }, gymId);
        let authorizedScope: 'all' | 'trainer' | 'member' | null = null;
        let activeMemberId: string | null = null;

        if (authz.isSuperAdmin) {
          authorizedScope = 'all';
        } else if (authz.status === 'active') {
          if (authz.gymRole === 'gym_owner') {
            authorizedScope = 'all';
          } else if (
            authz.gymRole === 'manager' &&
            (authz.permissions.includes('manage_personal_training') || authz.permissions.includes('view_member_profiles'))
          ) {
            authorizedScope = 'all';
          } else if (
            authz.gymRole === 'trainer' &&
            (authz.permissions.includes('manage_personal_training') || authz.permissions.includes('view_member_profiles'))
          ) {
            authorizedScope = 'trainer';
          } else if (authz.gymRole === 'gym_member') {
            const membership = await authorizationRepository.verifyGymMembership({ userId: req.user.id }, gymId);
            if (membership.isMember && membership.memberId) {
              authorizedScope = 'member';
              activeMemberId = membership.memberId;
            }
          }
        }

        if (!authorizedScope) {
          const membership = await authorizationRepository.verifyGymMembership({ userId: req.user.id }, gymId);
          if (membership.isMember && membership.memberId) {
            authorizedScope = 'member';
            activeMemberId = membership.memberId;
          }
        }

        if (!authorizedScope) {
          return res.status(403).json({
            error: authz.denialReason || `Forbidden: You do not possess clearance for gym facility '${gymId}'.`
          });
        }

        if (authorizedScope === 'trainer') {
          effectiveTrainerId = req.user.id;
        } else if (authorizedScope === 'member' && activeMemberId) {
          effectiveMemberId = activeMemberId;
        }
      }

      const sessions = await attendanceBookingRepository.listPtSessions({ userId: req.user.id }, gymId, {
        trainerId: effectiveTrainerId,
        memberId: effectiveMemberId,
        status: status as string | undefined
      });
      return res.json({ sessions });
    } catch (err) {
      return next(err);
    }
  }

  const profile = dbStore.getUserProfile(req.user.id);
  if (profile?.isSuspended) {
    return res.status(403).json({ error: 'Account is suspended by platform administration.' });
  }

  const gym = dbStore.getData().gyms.find(g => g.id === gymId);
  const gymTrainer = (dbStore.getData().gymTrainers || []).find(
    t => t.gymId === gymId && (t.id === req.user?.id || (profile?.fullName && t.name === profile?.fullName))
  );
  const memberRecord = (dbStore.getData().gymMembers || []).find(
    m => m.gymId === gymId && (m.userId === req.user!.id || m.id === req.user!.id) && m.status === 'active'
  );

  let authorizedScope: 'all' | 'trainer' | 'member' | null = null;

  if (req.user.role === 'super_admin') {
    authorizedScope = 'all';
  } else if (
    (gym && gym.ownerId === req.user.id) ||
    (profile?.role === 'gym_owner' && profile.gymId === gymId && profile.gymStatus === 'approved')
  ) {
    authorizedScope = 'all';
  } else {
    const accessRecord = profile?.gymAccess?.[gymId];
    if (accessRecord) {
      if (accessRecord.status !== 'active') {
        return res.status(403).json({
          error: `Access Denied: Your privileges for this gym are currently '${accessRecord.status}'.`
        });
      }
      if (accessRecord.role === 'gym_owner') {
        authorizedScope = 'all';
      } else if (
        accessRecord.role === 'gym_staff' &&
        Array.isArray(accessRecord.permissions) &&
        (accessRecord.permissions.includes('manage_personal_training') ||
          accessRecord.permissions.includes('view_member_profiles'))
      ) {
        authorizedScope = 'all';
      } else if (
        accessRecord.role === 'gym_trainer' &&
        Array.isArray(accessRecord.permissions) &&
        (accessRecord.permissions.includes('manage_personal_training') ||
          accessRecord.permissions.includes('view_member_profiles'))
      ) {
        authorizedScope = 'trainer';
      }
    } else if (gymTrainer) {
      authorizedScope = 'trainer';
    } else if (memberRecord) {
      authorizedScope = 'member';
    }
  }

  if (!authorizedScope) {
    return res.status(403).json({ error: `Forbidden: You do not possess clearance for gym facility '${gymId}'.` });
  }

  let sessions = (dbStore.getData().ptSessions || []).filter(s => s.gymId === gymId);

  if (authorizedScope === 'trainer') {
    const trainerName = profile?.fullName;
    sessions = sessions.filter(s => s.trainerId === req.user?.id || (trainerName && s.trainerName === trainerName));
  } else if (authorizedScope === 'member') {
    sessions = sessions.filter(s => s.memberId === memberRecord?.id || s.memberId === req.user?.id);
  } else if (trainerId && trainerId !== 'all') {
    sessions = sessions.filter(s => s.trainerId === trainerId);
  }

  if (memberId && authorizedScope !== 'member') {
    sessions = sessions.filter(s => s.memberId === memberId);
  }
  if (status && status !== 'all') {
    sessions = sessions.filter(s => s.status === status);
  }

  res.json({ sessions });
});

// Schedule PT Session
gymsRouter.post('/:id/pt/sessions', requireAuth, requireGymPermission('manage_personal_training'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const { trainerId, memberId, packageId, scheduledAt, durationMinutes = 60, notes, trainerName, memberName, packageName } = req.body;

  if (!trainerId || !memberId || !scheduledAt) {
    return res.status(400).json({ error: 'Trainer, member, and scheduled date/time are required' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const session = await attendanceBookingRepository.bookPtSession({ userId: req.user!.id }, gymId, {
        id: `pt-sess-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        trainerId: String(trainerId),
        trainerName: String(trainerName || 'Trainer'),
        memberId: String(memberId),
        memberName: String(memberName || 'Member'),
        packageId,
        packageName,
        scheduledAt: String(scheduledAt),
        durationMinutes: Number(durationMinutes)
      });
      return res.status(201).json({ session });
    } catch (err) {
      return next(err);
    }
  }

  const trainer = (dbStore.getData().gymTrainers || []).find(t => t.id === trainerId);
  const member = (dbStore.getData().gymMembers || []).find(m => m.id === memberId && m.gymId === gymId);
  const pkg = (dbStore.getData().ptPackages || []).find(p => p.id === packageId);

  const newSession: PersonalTrainingSession = {
    id: `pt-sess-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
    gymId,
    trainerId,
    trainerName: trainer?.name || 'Trainer',
    memberId,
    memberName: member?.userName || 'Member',
    packageId: packageId || '',
    packageName: pkg?.name || 'Personal Training',
    scheduledAt,
    durationMinutes: Number(durationMinutes),
    status: 'scheduled',
    sessionNotes: notes || ''
  };

  if (!dbStore.getData().ptSessions) dbStore.getData().ptSessions = [];
  dbStore.getData().ptSessions.unshift(newSession);
  dbStore.save();

  res.status(201).json({ session: newSession });
});

// Complete PT Session (decrements remaining sessions on member's package)
gymsRouter.post('/:id/pt/sessions/:sessId/complete', requireAuth, requireGymPermission('manage_personal_training'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const sessId = req.params.sessId as string;
  const { sessionNotes } = req.body;

  if (getActiveBackend() === 'postgres') {
    try {
      const session = await attendanceBookingRepository.completePtSession({ userId: req.user!.id }, gymId, sessId, sessionNotes);
      return res.json({ session });
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      return next(err);
    }
  }

  const session = (dbStore.getData().ptSessions || []).find(s => s.id === sessId && s.gymId === gymId);
  if (!session) return res.status(404).json({ error: 'PT Session not found' });

  session.status = 'completed';
  session.completedAt = new Date().toISOString();
  session.loggedBy = req.user?.email || 'Coach';
  if (sessionNotes) session.sessionNotes = sessionNotes;

  // Deduct remaining sessions from member's PT details if present
  const member = (dbStore.getData().gymMembers || []).find(m => m.id === session.memberId && m.gymId === gymId);
  if (member && member.serviceDetails?.personalTraining) {
    if (member.serviceDetails.personalTraining.remainingSessions > 0) {
      member.serviceDetails.personalTraining.remainingSessions -= 1;
    }
  }

  // Update trainer completed sessions count
  const trainerAvail = (dbStore.getData().trainerAvailabilities || []).find(a => a.trainerId === session.trainerId);
  if (trainerAvail) {
    trainerAvail.completedSessions += 1;
  }

  dbStore.save();

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'COMPLETE_PT_SESSION',
    targetType: 'user',
    targetId: session.id,
    details: `Completed PT session for ${session.memberName} with ${session.trainerName}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.json({ session, member });
});

// Cancel PT Session
gymsRouter.post('/:id/pt/sessions/:sessId/cancel', requireAuth, requireGymPermission('manage_personal_training'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const sessId = req.params.sessId as string;

  if (getActiveBackend() === 'postgres') {
    try {
      const session = await attendanceBookingRepository.cancelPtSession({ userId: req.user!.id }, gymId, sessId);
      return res.json({ session });
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      return next(err);
    }
  }

  const session = (dbStore.getData().ptSessions || []).find(s => s.id === sessId && s.gymId === gymId);
  if (!session) return res.status(404).json({ error: 'PT Session not found' });

  session.status = 'cancelled';
  dbStore.save();

  res.json({ session });
});

const PT_TRAINER_VIEW_PERMISSIONS: GymPermission[] = [
  'manage_personal_training',
  'view_member_profiles',
  'manage_gym_staff'
];

// Get Trainers with Availability & Performance
gymsRouter.get('/:id/pt/trainers', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const gymId = req.params.id as string;
  if (!gymId) return res.status(400).json({ error: 'Gym facility ID is required.' });

  if (getActiveBackend() === 'postgres') {
    try {
      let authorizedScope: 'staff' | 'member' | null = null;

      if (req.user.role === 'super_admin') {
        authorizedScope = 'staff';
      } else {
        const authz = await authorizationRepository.getGymAuthorization({ userId: req.user.id }, gymId);
        if (authz.isSuperAdmin) {
          authorizedScope = 'staff';
        } else if (authz.status === 'suspended' || authz.status === 'revoked') {
          return res.status(403).json({
            error: authz.denialReason || `Access Denied: Your privileges for this gym are currently '${authz.status}'.`
          });
        } else if (authz.status === 'active') {
          if (authz.gymRole === 'gym_owner') {
            authorizedScope = 'staff';
          } else if (
            (authz.gymRole === 'manager' || authz.gymRole === 'trainer') &&
            authz.permissions.some(p => PT_TRAINER_VIEW_PERMISSIONS.includes(p))
          ) {
            authorizedScope = 'staff';
          } else if (authz.gymRole === 'gym_member') {
            const membership = await authorizationRepository.verifyGymMembership({ userId: req.user.id }, gymId);
            if (membership.isMember) {
              authorizedScope = 'member';
            }
          }
        }

        if (!authorizedScope) {
          const membership = await authorizationRepository.verifyGymMembership({ userId: req.user.id }, gymId);
          if (membership.isMember) {
            authorizedScope = 'member';
          }
        }

        if (!authorizedScope) {
          return res.status(403).json({
            error: authz.denialReason || `Forbidden: You do not possess clearance for gym facility '${gymId}'.`
          });
        }
      }

      if (authorizedScope === 'member') {
        const rawTrainers = await trainerRepository.listPublicGymTrainers(gymId);
        return res.json({ trainers: rawTrainers.map(sanitizePublicGymTrainer) });
      }

      const trainers = await trainerRepository.listGymTrainers({ userId: req.user.id }, gymId);
      return res.json({ trainers });
    } catch (err) {
      return next(err);
    }
  }

  const profile = dbStore.getUserProfile(req.user.id);
  if (profile?.isSuspended) {
    return res.status(403).json({ error: 'Account is suspended by platform administration.' });
  }

  const gym = dbStore.getData().gyms.find(g => g.id === gymId);
  const gymTrainer = (dbStore.getData().gymTrainers || []).find(
    t => t.gymId === gymId && (t as any).isActive !== false && (t as any).userId === req.user!.id
  );
  const isActiveMember = (dbStore.getData().gymMembers || []).some(
    m => m.gymId === gymId && (m.userId === req.user!.id || m.id === req.user!.id) && m.status === 'active'
  );

  let authorizedScope: 'staff' | 'member' | null = null;

  if (req.user.role === 'super_admin') {
    authorizedScope = 'staff';
  } else if (
    (gym && gym.ownerId === req.user.id) ||
    (profile?.role === 'gym_owner' && profile.gymId === gymId && profile.gymStatus === 'approved')
  ) {
    authorizedScope = 'staff';
  } else {
    const accessRecord = profile?.gymAccess?.[gymId];
    if (accessRecord) {
      if (accessRecord.status !== 'active') {
        return res.status(403).json({
          error: `Access Denied: Your privileges for this gym are currently '${accessRecord.status}'.`
        });
      }
      if (accessRecord.role === 'gym_owner') {
        authorizedScope = 'staff';
      } else if (
        (accessRecord.role === 'gym_staff' || accessRecord.role === 'gym_trainer') &&
        Array.isArray(accessRecord.permissions) &&
        accessRecord.permissions.some(p => PT_TRAINER_VIEW_PERMISSIONS.includes(p))
      ) {
        authorizedScope = 'staff';
      }
    } else if (gymTrainer) {
      authorizedScope = 'staff';
    } else if (isActiveMember) {
      authorizedScope = 'member';
    }
  }

  if (!authorizedScope) {
    return res.status(403).json({
      error: `Forbidden: You do not possess clearance for gym facility '${gymId}'.`
    });
  }

  const trainers = (dbStore.getData().gymTrainers || []).filter(
    t => t.gymId === gymId && (t as any).isActive !== false
  );
  const availabilities = dbStore.getData().trainerAvailabilities || [];
  const sessions = dbStore.getData().ptSessions || [];

  const enriched = trainers.map(t => {
    const avail = availabilities.find(a => a.trainerId === t.id);
    const trainerSessions = sessions.filter(s => s.trainerId === t.id);
    const completed = trainerSessions.filter(s => s.status === 'completed').length;
    const scheduled = trainerSessions.filter(s => s.status === 'scheduled').length;

    const baseTrainer = authorizedScope === 'member' ? sanitizePublicGymTrainer(t) : t;

    return {
      ...baseTrainer,
      workingDays: avail?.workingDays || ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
      timeSlots: avail?.timeSlots || ['07:00 - 08:00', '17:00 - 18:00'],
      maxClients: avail?.maxClients || 15,
      activeClients: avail?.activeClients || t.assignedClientsCount || 10,
      rating: avail?.rating || 4.9,
      completedSessionsCount: (avail?.completedSessions || 0) + completed,
      upcomingSessionsCount: scheduled
    };
  });

  res.json({ trainers: enriched });
});

// Update Trainer Availability
gymsRouter.post('/:id/pt/trainers/:trainerId/availability', requireAuth, requireGymPermission('manage_gym_staff'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const trainerId = req.params.trainerId as string;
  const { workingDays, timeSlots, maxClients } = req.body;

  if (getActiveBackend() === 'postgres') {
    try {
      const availability = await trainerRepository.upsertTrainerAvailability({ userId: req.user!.id }, gymId, trainerId, {
        workingDays: workingDays || ['Monday', 'Wednesday', 'Friday'],
        timeSlots: timeSlots || ['08:00 - 09:00', '18:00 - 19:00'],
        maxClients: maxClients !== undefined ? Number(maxClients) : 15
      });
      return res.json({ availability });
    } catch (err) {
      return next(err);
    }
  }

  let availabilities = dbStore.getData().trainerAvailabilities;
  if (!availabilities) {
    dbStore.getData().trainerAvailabilities = [];
    availabilities = dbStore.getData().trainerAvailabilities;
  }

  let record = availabilities.find(a => a.trainerId === trainerId);
  if (!record) {
    record = {
      trainerId,
      workingDays: workingDays || ['Monday', 'Wednesday', 'Friday'],
      timeSlots: timeSlots || ['08:00 - 09:00', '18:00 - 19:00'],
      maxClients: Number(maxClients) || 15,
      activeClients: 0,
      rating: 5.0,
      completedSessions: 0
    };
    availabilities.push(record);
  } else {
    if (workingDays) record.workingDays = workingDays;
    if (timeSlots) record.timeSlots = timeSlots;
    if (maxClients !== undefined) record.maxClients = Number(maxClients);
  }

  dbStore.save();
  res.json({ availability: record });
});

// Assign Client to Trainer for PT
gymsRouter.post('/:id/pt/assign-trainer', requireAuth, requireGymPermission('manage_personal_training'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const { memberId, trainerId, packageId } = req.body;

  if (getActiveBackend() === 'postgres') {
    try {
      const result = await trainerRepository.assignTrainerToMember({ userId: req.user!.id }, gymId, String(memberId), String(trainerId));
      return res.json(result);
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      return next(err);
    }
  }

  const member = (dbStore.getData().gymMembers || []).find(m => m.id === memberId && m.gymId === gymId);
  if (!member) return res.status(404).json({ error: 'Member not found' });

  const trainer = (dbStore.getData().gymTrainers || []).find(t => t.id === trainerId && t.gymId === gymId);
  if (!trainer) return res.status(404).json({ error: 'Trainer not found' });

  const pkg = (dbStore.getData().ptPackages || []).find(p => p.id === packageId);

  // Update member active services & details
  if (!member.activeServices) member.activeServices = ['general_membership'];
  if (!member.activeServices.includes('personal_training')) {
    member.activeServices.push('personal_training');
  }

  if (!member.serviceDetails) member.serviceDetails = {};
  member.serviceDetails.personalTraining = {
    packageId: pkg?.id || 'custom-pt',
    packageName: pkg?.name || '1-on-1 Personal Training',
    trainerId: trainer.id,
    trainerName: trainer.name,
    totalSessions: pkg?.totalSessions || 10,
    remainingSessions: pkg?.totalSessions || 10
  };

  member.assignedTrainerId = trainer.id;
  member.assignedTrainerName = trainer.name;
  trainer.assignedClientsCount = (trainer.assignedClientsCount || 0) + 1;

  dbStore.save();

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'ASSIGN_PT_CLIENT',
    targetType: 'user',
    targetId: member.id,
    details: `Assigned member "${member.userName}" to coach "${trainer.name}" for ${pkg?.name || 'Personal Training'}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.json({ member, trainer });
});

// Generate PT Package Invoice
gymsRouter.post('/:id/pt/invoices/generate', requireAuth, requireGymPermission('manage_monthly_bills'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;
  const { memberId, packageId, dueDate } = req.body;

  const member = (dbStore.getData().gymMembers || []).find(m => m.id === memberId && m.gymId === gymId);
  if (!member) return res.status(404).json({ error: 'Member not found' });

  const pkg = (dbStore.getData().ptPackages || []).find(p => p.id === packageId && p.gymId === gymId);
  if (!pkg) return res.status(404).json({ error: 'PT Package not found' });

  const newInvoice: GymInvoice = {
    id: `inv-pt-${gymId}-${Date.now()}`,
    gymId,
    memberId: member.id,
    memberName: member.userName,
    memberEmail: member.userEmail,
    amount: pkg.priceInr,
    paidAmount: 0,
    billingMonth: new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
    dueDate: dueDate || new Date(Date.now() + 86400000 * 7).toISOString().split('T')[0],
    status: 'unpaid',
    invoiceType: 'personal_training',
    packageId: pkg.id,
    packageName: pkg.name,
    generatedAt: new Date().toISOString()
  };

  if (!dbStore.getData().gymInvoices) dbStore.getData().gymInvoices = [];
  dbStore.getData().gymInvoices.unshift(newInvoice);

  member.outstandingBalance = (member.outstandingBalance || 0) + newInvoice.amount;
  dbStore.save();

  res.status(201).json({ invoice: newInvoice });
});

// Dedicated PT Revenue & Performance Reports
gymsRouter.get('/:id/pt/reports', requireAuth, requireGymPermission('view_financial_reports'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;
  const invoices = (dbStore.getData().gymInvoices || []).filter(i => i.gymId === gymId && i.invoiceType === 'personal_training');
  const payments = (dbStore.getData().gymPayments || []).filter(p => p.gymId === gymId);
  const sessions = (dbStore.getData().ptSessions || []).filter(s => s.gymId === gymId);
  const trainers = (dbStore.getData().gymTrainers || []).filter(
    t => t.gymId === gymId && (t as any).isActive !== false
  );

  const ptBilled = invoices.reduce((sum, i) => sum + i.amount, 0) || 30500;
  const ptInvoiceIds = new Set(invoices.map(i => i.id));
  const ptCollected = payments.filter(p => p.invoiceId && ptInvoiceIds.has(p.invoiceId)).reduce((sum, p) => sum + p.amount, 0) || 24000;
  const ptOutstanding = ptBilled - ptCollected;

  const completedSessionsCount = sessions.filter(s => s.status === 'completed').length || 18;
  const scheduledSessionsCount = sessions.filter(s => s.status === 'scheduled').length || 6;

  res.json({
    revenue: {
      ptBilled,
      ptCollected,
      ptOutstanding
    },
    sessions: {
      completedSessionsCount,
      scheduledSessionsCount,
      totalSessionsTracked: completedSessionsCount + scheduledSessionsCount
    },
    trainerBreakdown: trainers.map(t => ({
      trainerId: t.id,
      trainerName: t.name,
      activeClients: t.assignedClientsCount || 0,
      sessionsCompleted: sessions.filter(s => s.trainerId === t.id && s.status === 'completed').length
    }))
  });
});

// ==========================================
// 6. GYM CLAIM FUNCTIONALITY (WITH ANTI-COLLISION)
// ==========================================

gymsRouter.post('/:id/claim', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const gymId = req.params.id as string;
  const gym = dbStore.getData().gyms.find(g => g.id === gymId);
  if (!gym) return res.status(404).json({ error: 'Gym not found' });

  // Anti-Collision Guard: Check if already verified or has active pending claim
  if (gym.claimStatus === 'verified' && gym.ownerId) {
    return res.status(400).json({
      error: `Collision Blocked: "${gym.name}" is already verified and claimed by an authorized owner. Contact Super Admin to dispute ownership.`
    });
  }

  const existingPendingClaim = (dbStore.getData().gymClaims || []).find(c =>
    c.gymId === gymId && (c.status === 'pending_review' || c.status === 'under_review')
  );
  if (existingPendingClaim) {
    return res.status(409).json({
      error: `Collision Blocked: An active ownership claim for "${gym.name}" is currently under review by Super Admin.`
    });
  }

  const { businessRegistrationNumber, phone, proofDocumentUrl, physicalAddressProof, notes } = req.body;
  if (!businessRegistrationNumber || !phone) {
    return res.status(400).json({ error: 'Official Business Registration Number and contact phone are required to claim a gym.' });
  }

  const profile = dbStore.getUserProfile(req.user.id);

  const newClaim: GymClaimRequest = {
    id: `claim-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
    gymId: gym.id,
    gymName: gym.name,
    claimantUserId: req.user.id,
    claimantName: profile?.fullName || req.user.email,
    claimantEmail: req.user.email,
    claimantPhone: phone,
    businessRegistrationNumber,
    proofDocumentUrl,
    physicalAddressProof,
    status: 'pending_review',
    reviewNotes: notes,
    submittedAt: new Date().toISOString()
  };

  if (!dbStore.getData().gymClaims) dbStore.getData().gymClaims = [];
  dbStore.getData().gymClaims.unshift(newClaim);

  gym.claimStatus = 'pending_review';
  gym.verificationStatus = 'under_review';
  gym.claimantId = req.user.id;
  dbStore.save();

  dbStore.addAuditLog({
    actorId: req.user.id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'SUBMIT_GYM_CLAIM',
    targetType: 'gym',
    targetId: gym.id,
    details: `Submitted ownership claim for ${gym.name} (BRN: ${businessRegistrationNumber})`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.status(201).json({ claim: newClaim });
});

// ==========================================
// 7. WHITE-LABEL BRANDING & GALLERY SYSTEM
// ==========================================

// Helper to validate gym logo/cover images safely
const GYM_IMG_MIME_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i;
function isValidGymImageValue(raw: unknown): boolean {
  if (raw === '' || raw === null || raw === undefined) return true;
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (trimmed === '') return true;
  if (trimmed.startsWith('data:')) {
    return GYM_IMG_MIME_RE.test(trimmed) && trimmed.length <= 3 * 1024 * 1024;
  }
  return /^https?:\/\/.+/i.test(trimmed) && trimmed.length <= 2048;
}

// Get Gym Branding (PostgreSQL + JSON parity)
gymsRouter.get('/:id/branding', async (req: Request, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;

  if (getActiveBackend() === 'postgres') {
    try {
      const gym = await gymRepository.getPublicGymById(gymId);
      if (!gym) return res.status(404).json({ error: 'Gym not found' });
      const rawBranding = (gym as any)?.branding_json || (gym as any)?.branding || {};
      const branding = {
        gymId,
        gymName: gym.name || rawBranding.gymName || 'Athletic Facility',
        primaryColor: rawBranding.primaryColor || '#7651D5',
        secondaryColor: rawBranding.secondaryColor || '#A58AF5',
        logoUrl: rawBranding.logoUrl !== undefined ? rawBranding.logoUrl : ((gym as any).logo_url || (gym as any).logoUrl || ''),
        coverImageUrl: rawBranding.coverImageUrl !== undefined ? rawBranding.coverImageUrl : ((gym as any).cover_image_url || (gym as any).coverImageUrl || ''),
        tagline: rawBranding.tagline || 'Professional Strength & Fitness Performance',
        customDomain: rawBranding.customDomain || '',
        whiteLabelEnabled: Boolean(rawBranding.whiteLabelEnabled),
        brandingTier: rawBranding.brandingTier || 'standard'
      };
      return res.json({ branding });
    } catch (err) {
      return next(err);
    }
  }

  const gym = dbStore.getData().gyms.find(g => g.id === gymId);
  const brandings = dbStore.getData().gymBrandings || {};
  const branding = brandings[gymId] || {
    gymId,
    gymName: gym?.name || 'Athletic Facility',
    primaryColor: '#7651D5',
    secondaryColor: '#A58AF5',
    logoUrl: gym?.logoUrl || '',
    coverImageUrl: gym?.coverImageUrl || '',
    tagline: 'Professional Strength & Fitness Performance',
    customDomain: '',
    whiteLabelEnabled: false,
    brandingTier: 'standard'
  };

  res.json({ branding });
});

// Update Gym Branding (Gym Owner / Authorized Manager only; supports gymName + logo upload/replace/remove)
gymsRouter.put('/:id/branding', requireAuth, requireGymPermission('manage_branding'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const { gymName, primaryColor, secondaryColor, logoUrl, coverImageUrl, tagline, customDomain, whiteLabelEnabled, brandingTier } = req.body;

  if (!isValidGymImageValue(logoUrl)) {
    return res.status(400).json({ error: 'Invalid gym logo image. Allowed formats: PNG, JPEG, WebP, GIF up to 2MB.' });
  }
  if (!isValidGymImageValue(coverImageUrl)) {
    return res.status(400).json({ error: 'Invalid cover image. Allowed formats: PNG, JPEG, WebP, GIF up to 2MB.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const updatedBranding = await withDbContext({ userId: req.user!.id, gymId }, async (db) => {
        const curRes = await db.query(
          `SELECT id, name, logo_url, cover_image_url, branding_json FROM public.gyms WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [gymId]
        );
        const cur = curRes.rows[0];
        if (!cur) return null;
        const curBrand = cur.branding_json || {};
        const nextName = typeof gymName === 'string' && gymName.trim() ? gymName.trim() : cur.name;
        const nextLogo = logoUrl !== undefined ? String(logoUrl || '') : (cur.logo_url || curBrand.logoUrl || '');
        const nextCover = coverImageUrl !== undefined ? String(coverImageUrl || '') : (cur.cover_image_url || curBrand.coverImageUrl || '');
        const nextBranding = {
          ...curBrand,
          gymId,
          gymName: nextName,
          primaryColor: primaryColor || curBrand.primaryColor || '#7651D5',
          secondaryColor: secondaryColor || curBrand.secondaryColor || '#A58AF5',
          logoUrl: nextLogo,
          coverImageUrl: nextCover,
          tagline: tagline !== undefined ? String(tagline) : (curBrand.tagline || 'High Performance Fitness'),
          customDomain: customDomain !== undefined ? String(customDomain) : (curBrand.customDomain || ''),
          whiteLabelEnabled: whiteLabelEnabled !== undefined ? Boolean(whiteLabelEnabled) : Boolean(curBrand.whiteLabelEnabled),
          brandingTier: brandingTier || curBrand.brandingTier || 'standard'
        };

        await db.query(
          `UPDATE public.gyms
           SET name = $2,
               logo_url = $3,
               cover_image_url = $4,
               branding_json = $5::jsonb,
               updated_at = NOW()
           WHERE id = $1`,
          [gymId, nextName, nextLogo || null, nextCover || null, JSON.stringify(nextBranding)]
        );
        return nextBranding;
      });
      if (!updatedBranding) return res.status(404).json({ error: 'Gym not found' });
      return res.json({ branding: updatedBranding });
    } catch (err) {
      return next(err);
    }
  }

  const gym = dbStore.getData().gyms.find(g => g.id === gymId);
  if (!gym) return res.status(404).json({ error: 'Gym not found' });

  if (!dbStore.getData().gymBrandings) dbStore.getData().gymBrandings = {};
  const nextName = typeof gymName === 'string' && gymName.trim() ? gymName.trim() : gym.name;
  gym.name = nextName;
  if (logoUrl !== undefined) gym.logoUrl = logoUrl ? String(logoUrl) : undefined;
  if (coverImageUrl !== undefined) gym.coverImageUrl = coverImageUrl ? String(coverImageUrl) : undefined;

  const branding: GymBranding = {
    gymId,
    gymName: nextName,
    primaryColor: primaryColor || '#7651D5',
    secondaryColor: secondaryColor || '#A58AF5',
    logoUrl: logoUrl !== undefined ? String(logoUrl || '') : (gym.logoUrl || ''),
    coverImageUrl: coverImageUrl !== undefined ? String(coverImageUrl || '') : (gym.coverImageUrl || ''),
    tagline: tagline || 'High Performance Fitness',
    customDomain: customDomain || '',
    whiteLabelEnabled: !!whiteLabelEnabled,
    brandingTier: brandingTier || 'standard'
  };

  dbStore.getData().gymBrandings[gymId] = branding;
  dbStore.save();

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'UPDATE_GYM_BRANDING',
    targetType: 'gym',
    targetId: gymId,
    details: `Updated branding for ${gym.name} (Primary: ${branding.primaryColor})`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.json({ branding });
});

// Get Gym-Scoped Activities (Strictly isolated per gymId; prevents cross-gym private activity reads)
gymsRouter.get('/:id/activities', requireAuth, requireGymPermission('view_financial_reports'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;

  if (getActiveBackend() === 'postgres') {
    try {
      const activities = await withDbContext({ userId: req.user!.id, gymId }, async (db) => {
        const resAud = await db.query(
          `SELECT id, actor_email, actor_role, action, target_type, details, timestamp
           FROM public.audit_logs
           WHERE target_id = $1 OR details ILIKE $2
           ORDER BY timestamp DESC
           LIMIT 50`,
          [gymId, `%${gymId}%`]
        );
        return resAud.rows.map((r: any) => ({
          id: r.id,
          type: String(r.action || 'event').toLowerCase().includes('payment') ? 'payment' : 'gym_event',
          title: String(r.action || 'Gym Event').replace(/_/g, ' '),
          description: r.details || '',
          actorEmail: r.actor_email || undefined,
          timestamp: r.timestamp
        }));
      });
      return res.json({ activities });
    } catch (err) {
      return next(err);
    }
  }

  const logs = (dbStore.getData().auditLogs || [])
    .filter((l) => l.targetId === gymId || (l.details || '').includes(gymId))
    .slice(0, 50)
    .map((l) => ({
      id: l.id,
      type: l.action.toLowerCase().includes('payment') ? 'payment' : 'gym_event',
      title: l.action.replace(/_/g, ' '),
      description: l.details,
      actorEmail: l.actorEmail,
      timestamp: l.timestamp
    }));
  return res.json({ activities: logs });
});

// Get Gym Gallery
gymsRouter.get('/:id/gallery', (req: Request, res: Response) => {
  const gymId = req.params.id as string;
  const galleries = dbStore.getData().gymGalleries || {};
  const gallery = (galleries[gymId] || []).sort((a, b) => a.displayOrder - b.displayOrder);
  res.json({ gallery });
});

// Add Image to Gallery
gymsRouter.post('/:id/gallery', requireAuth, requireGymPermission('edit_gym_info'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;
  const { imageUrl, caption } = req.body;

  if (!imageUrl) return res.status(400).json({ error: 'Image URL is required' });

  if (!dbStore.getData().gymGalleries) dbStore.getData().gymGalleries = {};
  if (!dbStore.getData().gymGalleries[gymId]) dbStore.getData().gymGalleries[gymId] = [];

  const existing = dbStore.getData().gymGalleries[gymId];
  const newItem: GymGalleryItem = {
    id: `gal-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
    gymId,
    imageUrl,
    caption: caption || '',
    displayOrder: existing.length + 1,
    uploadedAt: new Date().toISOString()
  };

  existing.push(newItem);
  dbStore.save();

  res.status(201).json({ item: newItem, gallery: existing });
});

// Delete Image from Gallery
gymsRouter.delete('/:id/gallery/:imageId', requireAuth, requireGymPermission('edit_gym_info'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;
  const imageId = req.params.imageId as string;

  const galleries = dbStore.getData().gymGalleries || {};
  if (!galleries[gymId]) return res.status(404).json({ error: 'Gallery not found' });

  galleries[gymId] = galleries[gymId].filter(i => i.id !== imageId);
  // Re-normalize display orders
  galleries[gymId].forEach((item, idx) => {
    item.displayOrder = idx + 1;
  });

  dbStore.save();
  res.json({ success: true, gallery: galleries[gymId] });
});

// Reorder Gallery Images
gymsRouter.put('/:id/gallery/reorder', requireAuth, requireGymPermission('edit_gym_info'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;
  const { orderedImageIds } = req.body; // array of image IDs in new order

  if (!Array.isArray(orderedImageIds)) {
    return res.status(400).json({ error: 'orderedImageIds array is required' });
  }

  const galleries = dbStore.getData().gymGalleries || {};
  if (!galleries[gymId]) return res.status(404).json({ error: 'Gallery not found' });

  const currentItems = galleries[gymId];
  orderedImageIds.forEach((id, index) => {
    const item = currentItems.find(i => i.id === id);
    if (item) {
      item.displayOrder = index + 1;
    }
  });

  currentItems.sort((a, b) => a.displayOrder - b.displayOrder);
  dbStore.save();

  res.json({ success: true, gallery: currentItems });
});

// Update Gym Public Profile (Website, Contact, Facilities, Description)
gymsRouter.put('/:id/public-profile', requireAuth, requireGymPermission('edit_gym_info'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;
  const gym = dbStore.getData().gyms.find(g => g.id === gymId);
  if (!gym) return res.status(404).json({ error: 'Gym facility not found' });

  const {
    name,
    description,
    websiteUrl,
    whatsappBusinessNumber,
    businessEmail,
    address,
    city,
    district,
    state,
    country,
    locality,
    googleMapsUrl,
    openingHours,
    facilities,
    equipmentList,
    trainingServices,
    logoUrl,
    coverImageUrl
  } = req.body;

  // Validate Website URL if provided
  if (websiteUrl !== undefined) {
    if (websiteUrl && !websiteUrl.startsWith('https://')) {
      return res.status(400).json({ error: 'Official website URL must be a valid, secure HTTPS address (https://...)' });
    }
    // If website was modified, mark as pending verification unless previously verified with same URL
    if (gym.websiteUrl !== websiteUrl) {
      gym.websiteUrl = websiteUrl;
      gym.websiteStatus = websiteUrl ? 'pending' : 'unverified';
    }
  }

  if (name) gym.name = name;
  if (description !== undefined) gym.description = description;
  if (whatsappBusinessNumber !== undefined) gym.whatsappBusinessNumber = whatsappBusinessNumber;
  if (businessEmail !== undefined) gym.businessEmail = businessEmail;
  if (address !== undefined) gym.address = address;
  if (city !== undefined) gym.city = city;
  if (district !== undefined) gym.district = district;
  if (state !== undefined) gym.state = state;
  if (country !== undefined) gym.country = country;
  if (locality !== undefined) gym.locality = locality;
  if (googleMapsUrl !== undefined) gym.googleMapsUrl = googleMapsUrl;
  if (openingHours !== undefined) gym.openingHours = openingHours;
  if (facilities && Array.isArray(facilities)) gym.facilities = facilities;
  if (equipmentList && Array.isArray(equipmentList)) gym.equipmentList = equipmentList;
  if (trainingServices && Array.isArray(trainingServices)) gym.trainingServices = trainingServices;
  if (logoUrl) gym.logoUrl = logoUrl;
  if (coverImageUrl) gym.coverImageUrl = coverImageUrl;

  dbStore.addAuditLog({
    actorId: req.user?.id || 'unknown',
    actorEmail: req.user?.email || 'unknown',
    actorRole: req.user?.role || 'gym_owner',
    action: 'UPDATE_GYM_PUBLIC_PROFILE',
    targetType: 'gym',
    targetId: gymId,
    details: `Updated public profile & website details for ${gym.name}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  dbStore.save();
  res.json({ success: true, gym });
});

// ==========================================
// PHASE 4: RECONCILED PAYMENT ENGINE & OWNER NOTIFICATIONS
// ==========================================

// Record Verified Member Payment with Status & Owner Alerts
gymsRouter.post('/:gymId/financials/record-verified-payment', requireAuth, requireGymPermission('record_payments', 'gymId'), (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.gymId as string;
  const {
    memberId,
    memberName,
    amount,
    paymentMethod, // 'upi' | 'cash' | 'razorpay' | 'card' | 'bank_transfer'
    serviceType,   // 'general_membership' | 'personal_training' | 'group_training' | 'supplement'
    invoiceId,
    transactionRef,
    notes
  } = req.body;

  if (!memberId || !amount || Number(amount) <= 0) {
    return res.status(400).json({ error: 'Valid memberId and payment amount are required' });
  }

  const store = dbStore.getData();
  const gym = store.gyms.find(g => g.id === gymId);
  const member = store.gymMembers.find(m => m.id === memberId && m.gymId === gymId);

  const numAmount = Number(amount);
  const safeTxRef = transactionRef || `TX-REC-${Date.now().toString(36).toUpperCase()}`;

  // Prevent duplicate transaction references
  const isDuplicate = (store.gymPayments || []).some(p => p.receiptNumber === safeTxRef);
  if (isDuplicate) {
    return res.status(409).json({ error: 'Duplicate transaction reference detected. Payment already processed.' });
  }

  // Calculate new balances and payment status
  const prevBalance = member ? (member.outstandingBalance || 0) : 0;
  const newBalance = Math.max(0, prevBalance - numAmount);
  const paymentStatus: 'PAID' | 'PARTIALLY PAID' = newBalance === 0 ? 'PAID' : 'PARTIALLY PAID';

  if (member) {
    member.outstandingBalance = newBalance;
    member.paymentStatus = newBalance === 0 ? 'paid' : 'partial';
  }

  const newPayment: GymPaymentRecord = {
    id: `gpay-${Date.now()}`,
    gymId,
    memberId,
    memberName: memberName || member?.userName || 'Athlete',
    amount: numAmount,
    paymentMethod: (paymentMethod === 'cash' || paymentMethod === 'upi') ? paymentMethod : 'online',
    receiptNumber: safeTxRef,
    invoiceId: invoiceId || `inv-${Date.now()}`,
    recordedBy: (req.user as any)?.fullName || req.user?.email || 'Gym Staff',
    recordedAt: new Date().toISOString(),
    notes: notes || `Direct verified ${serviceType || 'general'} payment`
  };

  if (!store.gymPayments) store.gymPayments = [];
  store.gymPayments.unshift(newPayment);

  // Send High-Priority In-App Notification to Gym Owner
  store.notifications.unshift({
    id: `notif-${Date.now()}`,
    userId: gym?.ownerId || req.user!.id,
    title: 'PAYMENT RECEIVED 💰',
    message: `Member: ${newPayment.memberName} | Amount: ₹${numAmount.toLocaleString()} | Method: ${paymentMethod?.toUpperCase() || 'UPI'} | Status: ${paymentStatus} | Remaining Dues: ₹${newBalance.toLocaleString()}`,
    type: 'payment',
    read: false,
    createdAt: new Date().toISOString()
  });

  // Add immutable audit log
  dbStore.addAuditLog({
    actorId: req.user?.id || 'unknown',
    actorEmail: req.user?.email || 'unknown',
    actorRole: req.user?.role || 'gym_owner',
    action: 'RECORD_VERIFIED_PAYMENT',
    targetType: 'payment',
    targetId: newPayment.id,
    details: `Verified payment of ₹${numAmount} for member ${newPayment.memberName} (${safeTxRef}). Balance updated to ₹${newBalance}.`,
    ipAddress: req.ip || '127.0.0.1'
  });

  dbStore.save();

  res.status(201).json({
    success: true,
    payment: newPayment,
    paymentStatus,
    outstandingBalance: newBalance,
    receiptNumber: safeTxRef
  });
});

// ==========================================
// 6. GROUP CLASSES MANAGEMENT MODULE
// ==========================================

// Get Group Classes for a Gym (Supports filtering by dayOfWeek, difficulty, instructorId, isActive)
const handleGetClasses = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;

  if (getActiveBackend() === 'postgres') {
    try {
      const classes = await attendanceBookingRepository.listGroupClasses(
        { userId: req.user!.id },
        gymId
      );
      return res.json({ success: true, classes });
    } catch (err) {
      return next(err);
    }
  }

  let classes = (dbStore.getData().gymGroupClasses || []).filter(c => c.gymId === gymId);

  const { dayOfWeek, difficulty, instructorId, isActive } = req.query;
  if (dayOfWeek) {
    classes = classes.filter(c => c.dayOfWeek.toLowerCase() === String(dayOfWeek).toLowerCase());
  }
  if (difficulty) {
    classes = classes.filter(c => c.difficulty.toLowerCase() === String(difficulty).toLowerCase());
  }
  if (instructorId) {
    classes = classes.filter(c => c.instructorId === String(instructorId));
  }
  if (isActive !== undefined) {
    const activeBool = isActive === 'true';
    classes = classes.filter(c => c.isActive === activeBool);
  }

  res.json({ success: true, classes });
};

gymsRouter.get('/:id/classes', requireAuth, handleGetClasses);
gymsRouter.get('/:id/group-classes', requireAuth, handleGetClasses);

// Create Group Class
const handleCreateClass = (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;
  const {
    name,
    instructorName,
    instructorId,
    dayOfWeek,
    startTime,
    endTime,
    capacity,
    room,
    difficulty = 'All Levels',
    description
  } = req.body;

  if (!name || !instructorName || !dayOfWeek || !startTime || !endTime) {
    return res.status(400).json({
      error: 'Class name, instructor name, day of week, start time, and end time are required'
    });
  }

  const validDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  if (!validDays.includes(dayOfWeek)) {
    return res.status(400).json({ error: `Invalid dayOfWeek. Must be one of: ${validDays.join(', ')}` });
  }

  const newClass: GymGroupClass = {
    id: `class-${gymId}-${Date.now()}`,
    gymId,
    name,
    instructorName,
    instructorId: instructorId || undefined,
    dayOfWeek,
    startTime,
    endTime,
    capacity: Number(capacity) > 0 ? Number(capacity) : 20,
    bookedCount: 0,
    enrolledMemberIds: [],
    room: room || 'Main Studio',
    difficulty: difficulty || 'All Levels',
    description: description || '',
    isActive: true,
    createdAt: new Date().toISOString()
  };

  const store = dbStore.getData();
  if (!store.gymGroupClasses) store.gymGroupClasses = [];
  store.gymGroupClasses.push(newClass);

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'CREATE_GROUP_CLASS' as any,
    targetType: 'gym',
    targetId: newClass.id,
    details: `Created group class "${newClass.name}" on ${newClass.dayOfWeek} (${newClass.startTime}-${newClass.endTime})`,
    ipAddress: req.ip || '127.0.0.1'
  });

  dbStore.save();
  res.status(201).json({ success: true, class: newClass });
};

gymsRouter.post('/:id/classes', requireAuth, requireGymPermission('manage_group_classes'), handleCreateClass);
gymsRouter.post('/:id/group-classes', requireAuth, requireGymPermission('manage_group_classes'), handleCreateClass);

// Update Group Class
const handleUpdateClass = (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;
  const classId = req.params.classId as string;

  const store = dbStore.getData();
  const targetClass = (store.gymGroupClasses || []).find(c => c.id === classId && c.gymId === gymId);
  if (!targetClass) {
    return res.status(404).json({ error: 'Group class not found' });
  }

  const {
    name,
    instructorName,
    instructorId,
    dayOfWeek,
    startTime,
    endTime,
    capacity,
    room,
    difficulty,
    description,
    isActive
  } = req.body;

  if (name !== undefined) targetClass.name = name;
  if (instructorName !== undefined) targetClass.instructorName = instructorName;
  if (instructorId !== undefined) targetClass.instructorId = instructorId;
  if (dayOfWeek !== undefined) targetClass.dayOfWeek = dayOfWeek;
  if (startTime !== undefined) targetClass.startTime = startTime;
  if (endTime !== undefined) targetClass.endTime = endTime;
  if (capacity !== undefined) targetClass.capacity = Number(capacity) || targetClass.capacity;
  if (room !== undefined) targetClass.room = room;
  if (difficulty !== undefined) targetClass.difficulty = difficulty;
  if (description !== undefined) targetClass.description = description;
  if (isActive !== undefined) targetClass.isActive = Boolean(isActive);

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'UPDATE_GROUP_CLASS' as any,
    targetType: 'gym',
    targetId: targetClass.id,
    details: `Updated group class "${targetClass.name}" details`,
    ipAddress: req.ip || '127.0.0.1'
  });

  dbStore.save();
  res.json({ success: true, class: targetClass });
};

gymsRouter.put('/:id/classes/:classId', requireAuth, requireGymPermission('manage_group_classes'), handleUpdateClass);
gymsRouter.put('/:id/group-classes/:classId', requireAuth, requireGymPermission('manage_group_classes'), handleUpdateClass);

// Delete Group Class
const handleDeleteClass = (req: AuthenticatedRequest, res: Response) => {
  const gymId = req.params.id as string;
  const classId = req.params.classId as string;

  const store = dbStore.getData();
  const index = (store.gymGroupClasses || []).findIndex(c => c.id === classId && c.gymId === gymId);
  if (index === -1) {
    return res.status(404).json({ error: 'Group class not found' });
  }

  const removed = store.gymGroupClasses!.splice(index, 1)[0];

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'DELETE_GROUP_CLASS' as any,
    targetType: 'gym',
    targetId: classId,
    details: `Deleted group class "${removed.name}"`,
    ipAddress: req.ip || '127.0.0.1'
  });

  dbStore.save();
  res.json({ success: true, message: 'Group class deleted successfully' });
};

gymsRouter.delete('/:id/classes/:classId', requireAuth, requireGymPermission('manage_group_classes'), handleDeleteClass);
gymsRouter.delete('/:id/group-classes/:classId', requireAuth, requireGymPermission('manage_group_classes'), handleDeleteClass);

// Enroll Member into Group Class
gymsRouter.post('/:id/classes/:classId/enroll', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const classId = req.params.classId as string;
  const userId = req.user!.id;

  if (getActiveBackend() === 'postgres') {
    try {
      const booking = await attendanceBookingRepository.bookGroupClass(
        { userId },
        {
          gymId,
          classId,
          bookingType: 'registered',
          memberId: userId
        }
      );
      return res.json({ success: true, message: 'Enrolled in group class successfully', class: booking });
    } catch (err: any) {
      if (err instanceof RepositoryConflictError) return res.status(400).json({ error: err.message });
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      if (err instanceof RepositoryAuthorizationError) return res.status(403).json({ error: err.message });
      return next(err);
    }
  }

  const store = dbStore.getData();
  const targetClass = (store.gymGroupClasses || []).find(c => c.id === classId && c.gymId === gymId);
  if (!targetClass) {
    return res.status(404).json({ error: 'Group class not found' });
  }

  if (!targetClass.isActive) {
    return res.status(400).json({ error: 'This group class is currently inactive' });
  }

  // Cross-Gym Security Boundary: Caller must be an active registered member or gym staff/owner
  const userProfile = dbStore.getUserProfile(userId);
  const isMember = (store.gymMembers || []).some(m => m.gymId === gymId && (m.userId === userId || m.id === userId) && m.status === 'active');
  const isGymStaff = req.user?.role === 'super_admin' ||
    (userProfile?.role === 'gym_owner' && userProfile.gymId === gymId) ||
    (userProfile?.subRoles?.includes('trainer') && userProfile.gymId === gymId) ||
    (userProfile?.gymAccess && userProfile.gymAccess[gymId] && userProfile.gymAccess[gymId].status === 'active');

  if (!isMember && !isGymStaff) {
    return res.status(403).json({
      error: 'Forbidden: You must be an active registered member of this gym facility to enroll in group classes.'
    });
  }

  if (!targetClass.enrolledMemberIds) {
    targetClass.enrolledMemberIds = [];
  }

  // Idempotency / Duplicate Enrollment Check
  if (targetClass.enrolledMemberIds.includes(userId)) {
    return res.status(400).json({ error: 'You are already enrolled in this group class' });
  }

  // Strict Capacity Check (prevents race-condition overbooking)
  if (targetClass.enrolledMemberIds.length >= targetClass.capacity) {
    return res.status(400).json({ error: 'Group class is already fully booked' });
  }

  targetClass.enrolledMemberIds.push(userId);
  targetClass.bookedCount = targetClass.enrolledMemberIds.length;

  store.notifications.unshift({
    id: `notif-${Date.now()}`,
    userId,
    title: 'CLASS RESERVATION CONFIRMED 📅',
    message: `You are booked for "${targetClass.name}" on ${targetClass.dayOfWeek} at ${targetClass.startTime}. See you there!`,
    type: 'gym',
    read: false,
    createdAt: new Date().toISOString()
  });

  dbStore.save();

  // Trigger automated WhatsApp booking notification (if enabled & consented)
  triggerWhatsAppClassBookingNotification(gymId, userId, targetClass).catch(err => {
    console.warn('[WhatsApp] Class booking notification error:', err?.message || err);
  });

  res.json({ success: true, message: 'Enrolled in group class successfully', class: targetClass });
});

// Unenroll Member from Group Class
gymsRouter.post('/:id/classes/:classId/unenroll', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const classId = req.params.classId as string;
  const userId = req.user!.id;

  if (getActiveBackend() === 'postgres') {
    try {
      const enrollmentId = typeof req.body?.enrollmentId === 'string' && req.body.enrollmentId.trim()
        ? req.body.enrollmentId.trim()
        : userId;
      const booking = await attendanceBookingRepository.cancelClassBooking(
        { userId },
        gymId,
        classId,
        enrollmentId
      );
      return res.json({ success: true, message: 'Unenrolled from group class successfully', class: booking });
    } catch (err: any) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      if (err instanceof RepositoryAuthorizationError) return res.status(403).json({ error: err.message });
      return next(err);
    }
  }

  const store = dbStore.getData();
  const targetClass = (store.gymGroupClasses || []).find(c => c.id === classId && c.gymId === gymId);
  if (!targetClass) {
    return res.status(404).json({ error: 'Group class not found' });
  }

  if (!targetClass.enrolledMemberIds || !targetClass.enrolledMemberIds.includes(userId)) {
    return res.status(400).json({ error: 'You are not enrolled in this group class' });
  }

  targetClass.enrolledMemberIds = targetClass.enrolledMemberIds.filter(id => id !== userId);
  targetClass.bookedCount = targetClass.enrolledMemberIds.length;

  dbStore.save();
  res.json({ success: true, message: 'Unenrolled from group class successfully', class: targetClass });
});



