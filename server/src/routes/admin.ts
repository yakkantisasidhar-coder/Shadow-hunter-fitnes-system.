import { Router, Response, NextFunction } from 'express';
import { dbStore } from '../db/store.js';
import { getActiveBackend } from '../db/pg.js';
import { adminRepository, RepositoryNotFoundError, RepositoryAuthorizationError } from '../db/repositories/index.js';
import { requireAuth, requireSuperAdmin, AuthenticatedRequest } from '../middleware/auth.js';
import {
  UserRole,
  SubRole,
  GymPermission,
  GymAccessRecord,
  TeamRole,
  TeamMember,
  TeamInvite,
  GymClaimRequest
} from '../types.js';

export const adminRouter = Router();

// Require Super Admin on all admin subroutes
adminRouter.use(requireAuth, requireSuperAdmin);

// Platform Metrics
adminRouter.get('/metrics', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const metrics = await adminRepository.getPlatformMetrics({ userId: req.user!.id });
      return res.json(metrics);
    } catch (err) {
      return next(err);
    }
  }

  const users = Object.values(dbStore.getData().userProfiles);
  const gyms = dbStore.getData().gyms;
  const payments = dbStore.getData().payments;
  const workouts = dbStore.getData().workoutHistory;

  const totalRevenueInr = payments.reduce((sum, p) => sum + p.amountInr, 0);
  const activeGyms = gyms.filter(g => g.status === 'approved').length;
  const totalWorkoutsLogged = workouts.length;

  res.json({
    totalUsers: users.length,
    activeGyms,
    totalGyms: gyms.length,
    totalRevenueInr,
    totalWorkoutsLogged,
    subscriptionsCount: payments.length,
    pendingGyms: gyms.filter(g => g.status === 'pending').length
  });
});

// User Administration
adminRouter.get('/users', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const { search, role } = req.query;

  if (getActiveBackend() === 'postgres') {
    try {
      const users = await adminRepository.listUsers(
        { userId: req.user!.id },
        { search: search as string | undefined, role: role as string | undefined }
      );
      return res.json({ users });
    } catch (err) {
      return next(err);
    }
  }

  let users = Object.values(dbStore.getData().userProfiles);

  if (search) {
    const s = (search as string).toLowerCase();
    users = users.filter(u => u.fullName.toLowerCase().includes(s) || u.email.toLowerCase().includes(s));
  }

  if (role && role !== 'All') {
    users = users.filter(u => u.role === role);
  }

  res.json({ users });
});

// Suspend / Restore User
adminRouter.post('/users/:id/suspend', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const { suspend } = req.body; // boolean
  const targetUserId = req.params.id as string;

  if (getActiveBackend() === 'postgres') {
    try {
      const user = await adminRepository.setUserSuspension({ userId: req.user!.id }, targetUserId, Boolean(suspend), req.user!.email);
      return res.json({ profile: user });
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      if (err instanceof RepositoryAuthorizationError) return res.status(403).json({ error: err.message });
      return next(err);
    }
  }

  const profile = dbStore.getUserProfile(targetUserId);

  if (!profile) return res.status(404).json({ error: 'User profile not found' });
  if (profile.role === 'super_admin') {
    return res.status(403).json({ error: 'Cannot suspend a Super Admin account.' });
  }

  profile.isSuspended = !!suspend;
  if (suspend) {
    profile.sessionsRevokedAt = new Date().toISOString();
    profile.tokenVersion = (profile.tokenVersion || 1) + 1;
  }
  dbStore.setUserProfile(targetUserId, profile);

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: suspend ? 'SUSPEND_USER' : 'RESTORE_USER',
    targetType: 'user',
    targetId: targetUserId,
    details: `${suspend ? 'Suspended' : 'Restored'} user account ${profile.email}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  // Persist notification for Super Admin
  dbStore.getData().notifications.unshift({
    id: `notif-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    userId: req.user!.id,
    title: suspend ? 'Account Suspended' : 'Account Restored',
    message: `${suspend ? 'Suspended' : 'Restored'} account ${profile.email}.`,
    type: 'system' as any,
    read: false,
    createdAt: new Date().toISOString()
  });
  dbStore.save();

  res.json({ profile });
});

// Role & Permission Management
adminRouter.post('/users/:id/role', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const targetUserId = req.params.id as string;
  const { role, subRoles, gymId } = req.body;

  if (getActiveBackend() === 'postgres') {
    try {
      const user = await adminRepository.updateUserRole({ userId: req.user!.id }, targetUserId, String(role || 'individual'), subRoles, req.user!.email);
      return res.json({ user });
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      return next(err);
    }
  }

  const profile = dbStore.getUserProfile(targetUserId);
  const userRecord = dbStore.findUserById(targetUserId);

  if (!profile || !userRecord) return res.status(404).json({ error: 'User not found' });

  const oldRole = profile.role;
  if (role) {
    profile.role = role as UserRole;
    userRecord.role = role as UserRole;
  }

  if (subRoles) {
    profile.subRoles = subRoles as SubRole[];
  }

  if (gymId !== undefined) {
    profile.gymId = gymId;
    const targetGym = dbStore.getData().gyms.find(g => g.id === gymId);
    if (targetGym) {
      profile.gymName = targetGym.name;
    }
  }

  dbStore.setUserProfile(targetUserId, profile);

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'ASSIGN_ROLE',
    targetType: 'permission',
    targetId: targetUserId,
    details: `Updated role for ${profile.email} from ${oldRole} to ${profile.role}. Subroles: ${profile.subRoles?.join(', ') || 'None'}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.json({ profile });
});

// ==========================================
// SUPER HOST: GYM OWNER ACCESS CONTROL
// ==========================================

// 1. View all registered application users with search and gymAccess details
adminRouter.get('/gym-access/users', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const { search } = req.query;

  if (getActiveBackend() === 'postgres') {
    try {
      const [users, gyms] = await Promise.all([
        adminRepository.listGymAccessUsers({ userId: req.user!.id }, search as string | undefined),
        adminRepository.listGyms({ userId: req.user!.id })
      ]);
      return res.json({ users, gyms });
    } catch (err) {
      return next(err);
    }
  }

  let profiles = Object.values(dbStore.getData().userProfiles);

  if (search) {
    const s = (search as string).toLowerCase().trim();
    profiles = profiles.filter(p =>
      p.fullName.toLowerCase().includes(s) ||
      p.email.toLowerCase().includes(s) ||
      p.id.toLowerCase().includes(s) ||
      (p.shId || '').includes(s)
    );
  }

  const gyms = dbStore.getData().gyms;

  res.json({
    users: profiles.map(p => ({
      id: p.id,
      shId: p.shId,
      email: p.email,
      fullName: p.fullName,
      role: p.role,
      isSuspended: p.isSuspended || false,
      gymAccess: p.gymAccess || {},
      avatarUrl: p.avatarUrl
    })),
    gyms
  });
});

// 2. Grant Gym Owner privileges & assign one or multiple gyms with granular permissions
adminRouter.post('/gym-access/grant', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const { userId, gymIds, permissions, role = 'gym_owner' } = req.body;

  if (!userId || !gymIds || !Array.isArray(gymIds) || gymIds.length === 0) {
    return res.status(400).json({ error: 'Target userId and at least one gymId are required.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const granted = [];
      for (const gId of gymIds) {
        const rec = await adminRepository.grantGymAccess({ userId: req.user!.id }, {
          targetUserId: String(userId),
          gymId: String(gId),
          role: String(role),
          permissions: Array.isArray(permissions) ? permissions : [],
          actorEmail: req.user!.email
        });
        granted.push(rec);
      }
      return res.json({ success: true, granted });
    } catch (err) {
      return next(err);
    }
  }

  const profile = dbStore.getUserProfile(userId);
  const userRecord = dbStore.findUserById(userId);

  if (!profile || !userRecord) {
    return res.status(404).json({ error: 'Target user account not found.' });
  }

  const allGyms = dbStore.getData().gyms;
  if (!profile.gymAccess) profile.gymAccess = {};

  const assignedGymNames: string[] = [];

  const validPermissions: GymPermission[] = permissions && Array.isArray(permissions) ? permissions : [
    'manage_gym_members',
    'view_member_profiles',
    'manage_memberships',
    'manage_monthly_bills',
    'record_payments',
    'view_financial_reports',
    'manage_gym_staff',
    'manage_attendance',
    'manage_gym_announcements',
    'edit_gym_info'
  ];

  for (const gid of gymIds) {
    const gymObj = allGyms.find(g => g.id === gid);
    const gymName = gymObj?.name || gid;
    assignedGymNames.push(gymName);

    profile.gymAccess[gid] = {
      gymId: gid,
      gymName,
      role: role as 'gym_owner',
      status: 'active',
      permissions: validPermissions,
      assignedAt: new Date().toISOString(),
      assignedBy: req.user!.id
    };
  }

  // Update primary role to gym_owner
  profile.role = 'gym_owner';
  userRecord.role = 'gym_owner';
  profile.gymStatus = 'approved';
  if (!profile.gymId) profile.gymId = gymIds[0];
  if (!profile.gymName) profile.gymName = assignedGymNames[0];

  dbStore.setUserProfile(userId, profile);

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'GYM_ACCESS_GRANT',
    targetType: 'permission',
    targetId: userId,
    details: `Super Host granted Gym Owner access for ${profile.email} to: ${assignedGymNames.join(', ')} with ${validPermissions.length} permissions.`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.status(200).json({
    success: true,
    message: `Gym Owner privileges assigned for ${profile.fullName}`,
    profile
  });
});

// 3. Revoke Gym Owner privileges for a gym
adminRouter.post('/gym-access/revoke', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const { userId, gymId } = req.body;

  if (!userId || !gymId) {
    return res.status(400).json({ error: 'Target userId and gymId are required.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      await adminRepository.revokeGymAccess({ userId: req.user!.id }, String(userId), String(gymId), req.user!.email);
      return res.json({ success: true, message: `Privileges revoked for gym '${gymId}'.` });
    } catch (err) {
      return next(err);
    }
  }

  const profile = dbStore.getUserProfile(userId);
  const userRecord = dbStore.findUserById(userId);

  if (!profile || !userRecord) {
    return res.status(404).json({ error: 'User not found.' });
  }

  if (profile.gymAccess && profile.gymAccess[gymId]) {
    profile.gymAccess[gymId].status = 'revoked';
  }

  // Check if any other active gym access remains
  const remainingActive = Object.values(profile.gymAccess || {}).some(ga => ga.status === 'active');
  if (!remainingActive) {
    profile.role = 'individual';
    userRecord.role = 'individual';
  }

  dbStore.setUserProfile(userId, profile);

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'GYM_ACCESS_REVOKE',
    targetType: 'permission',
    targetId: userId,
    details: `Super Host revoked Gym Owner privileges for ${profile.email} on gym '${gymId}'.`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.json({
    success: true,
    message: `Privileges revoked for gym '${gymId}'.`,
    profile
  });
});

// 4. Temporarily suspend / restore gym access
adminRouter.post('/gym-access/status', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const { userId, gymId, status } = req.body; // 'active' | 'suspended'

  if (!userId || !gymId || !status) {
    return res.status(400).json({ error: 'Target userId, gymId, and status are required.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const rec = await adminRepository.updateGymAccessStatus({ userId: req.user!.id }, String(userId), String(gymId), String(status), req.user!.email);
      return res.json({ success: true, message: `Access status updated to '${status}'.`, access: rec });
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      return next(err);
    }
  }

  const profile = dbStore.getUserProfile(userId);
  if (!profile) return res.status(404).json({ error: 'User not found.' });

  if (!profile.gymAccess || !profile.gymAccess[gymId]) {
    return res.status(404).json({ error: 'No gym access record exists for this user and facility.' });
  }

  profile.gymAccess[gymId].status = status as 'active' | 'suspended';
  dbStore.setUserProfile(userId, profile);

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: status === 'suspended' ? 'GYM_ACCESS_SUSPEND' : 'GYM_ACCESS_RESTORE',
    targetType: 'permission',
    targetId: userId,
    details: `Super Host set gym access status to '${status}' for ${profile.email} on gym '${gymId}'.`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.json({
    success: true,
    message: `Access status updated to '${status}'.`,
    profile
  });
});

// 5. Modify individual permissions for a user's gym grant
adminRouter.post('/gym-access/permissions', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const { userId, gymId, permissions } = req.body;

  if (!userId || !gymId || !Array.isArray(permissions)) {
    return res.status(400).json({ error: 'Target userId, gymId, and permissions array are required.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const rec = await adminRepository.updateGymAccessPermissions({ userId: req.user!.id }, String(userId), String(gymId), permissions, req.user!.email);
      return res.json({ success: true, access: rec });
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      return next(err);
    }
  }

  const profile = dbStore.getUserProfile(userId);
  if (!profile) return res.status(404).json({ error: 'User not found.' });

  if (!profile.gymAccess || !profile.gymAccess[gymId]) {
    return res.status(404).json({ error: 'No gym access record exists for this facility.' });
  }

  profile.gymAccess[gymId].permissions = permissions as GymPermission[];
  dbStore.setUserProfile(userId, profile);

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'GYM_ACCESS_PERMISSIONS_UPDATE',
    targetType: 'permission',
    targetId: userId,
    details: `Super Host modified permissions for ${profile.email} on gym '${gymId}'. Active: ${permissions.join(', ')}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.json({
    success: true,
    message: 'Permissions updated successfully.',
    gymAccess: profile.gymAccess[gymId]
  });
});

// 6. View complete authorization history
adminRouter.get('/gym-access/history', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const logs = await adminRepository.listAuditLogs({ userId: req.user!.id });
      const history = logs.filter((l: any) =>
        String(l.action || '').startsWith('GYM_ACCESS_') ||
        ['ASSIGN_ROLE', 'APPROVE_GYM', 'UPDATE_GYM_STATUS', 'CHANGE_GYM_STATUS'].includes(l.action)
      );
      return res.json({ history });
    } catch (err) {
      return next(err);
    }
  }

  const logs = dbStore.getData().auditLogs.filter(l =>
    l.action.startsWith('GYM_ACCESS_') ||
    l.action === 'ASSIGN_ROLE' ||
    l.action === 'APPROVE_GYM' ||
    l.action === 'UPDATE_GYM_STATUS'
  );
  res.json({ history: logs });
});

// Gym Administration
adminRouter.get('/gyms', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const gyms = await adminRepository.listGyms({ userId: req.user!.id });
      return res.json({ gyms });
    } catch (err) {
      return next(err);
    }
  }

  const gyms = dbStore.getData().gyms;
  res.json({ gyms });
});

// Approve or Suspend Gym
adminRouter.post('/gyms/:id/status', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const { status } = req.body; // 'approved' | 'suspended' | 'pending'
  const gymId = req.params.id as string;
  if (
    typeof status !== 'string' ||
    !['pending', 'approved', 'suspended'].includes(status)
  ) {
    return res.status(400).json({
      error: 'Invalid gym status. Allowed values: pending, approved, suspended.'
    });
  }


  if (getActiveBackend() === 'postgres') {
    try {
      const gym = await adminRepository.updateGymStatus({ userId: req.user!.id }, gymId, String(status), req.user!.email);
      return res.json({ gym });
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      return next(err);
    }
  }

  const gym = dbStore.getData().gyms.find(g => g.id === gymId);

  if (!gym) return res.status(404).json({ error: 'Gym not found' });

  gym.status = status as 'pending' | 'approved' | 'suspended';
  dbStore.save();

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'UPDATE_GYM_STATUS',
    targetType: 'gym',
    targetId: gym.id,
    details: `Updated gym "${gym.name}" status to ${status}.`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.json({ gym });
});

// Audit Logs
adminRouter.get('/audit-logs', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const logs = await adminRepository.listAuditLogs({ userId: req.user!.id }, req.query as any);
      return res.json({ logs, auditLogs: logs });
    } catch (err) {
      return next(err);
    }
  }

  const logs = dbStore.getData().auditLogs || [];
  res.json({ logs, auditLogs: logs });
});

// Platform Analytics
adminRouter.get('/analytics', (_req, res) => {
  res.json({
    revenueTrend: [
      { month: 'Jul', revenue: 14500 },
      { month: 'Aug', revenue: 23800 },
      { month: 'Sep', revenue: 31200 },
      { month: 'Oct', revenue: 44900 },
      { month: 'Nov', revenue: 58400 }
    ],
    userGrowth: [
      { month: 'Jul', users: 80 },
      { month: 'Aug', users: 140 },
      { month: 'Sep', users: 210 },
      { month: 'Oct', users: 320 },
      { month: 'Nov', users: 450 }
    ],
    activityByDay: [
      { day: 'Mon', sessions: 94 },
      { day: 'Tue', sessions: 112 },
      { day: 'Wed', sessions: 85 },
      { day: 'Thu', sessions: 104 },
      { day: 'Fri', sessions: 128 },
      { day: 'Sat', sessions: 142 },
      { day: 'Sun', sessions: 76 }
    ]
  });
});

// ==========================================
// 8. SUPER ADMIN – GYM NETWORK & CLAIMS
// ==========================================

// Get All Platform Gyms with Claim & Verification Status
adminRouter.get('/gym-network', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const gyms = await adminRepository.listGyms({ userId: req.user!.id });
      return res.json({ gyms });
    } catch (err) {
      return next(err);
    }
  }

  const gyms = dbStore.getData().gyms;
  const members = dbStore.getData().gymMembers || [];
  const brandings = dbStore.getData().gymBrandings || {};

  const enriched = gyms.map(gym => {
    const gymMemberList = members.filter(m => m.gymId === gym.id);
    const activeCount = gymMemberList.filter(m => m.status === 'active').length || gym.memberCount || 0;
    const branding = brandings[gym.id];

    return {
      id: gym.id,
      name: gym.name,
      logoUrl: branding?.logoUrl || gym.logoUrl || 'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?auto=format&fit=crop&w=150&q=80',
      coverImageUrl: branding?.coverImageUrl || gym.coverImageUrl,
      ownerId: gym.ownerId,
      ownerName: gym.ownerName,
      ownerEmail: gym.ownerEmail,
      location: `${gym.address}, ${gym.city}`,
      address: gym.address,
      city: gym.city,
      phone: gym.phone,
      joinCode: gym.joinCode,
      totalMembers: gym.memberCount || gymMemberList.length,
      activeMembers: activeCount,
      status: gym.status, // 'approved' | 'suspended' | 'pending'
      subscriptionStatus: gym.partnershipTier === 'premium_collaboration' ? 'Premium Active' : 'Standard Active',
      partnershipTier: gym.partnershipTier,
      claimStatus: gym.claimStatus || 'verified', // 'unclaimed' | 'pending_review' | 'verified' | 'rejected'
      verificationStatus: gym.verificationStatus || 'verified', // 'unverified' | 'under_review' | 'verified'
      claimantId: gym.claimantId,
      ownershipHistory: gym.ownershipHistory || [
        {
          date: gym.createdAt || new Date().toISOString(),
          action: 'FACILITY_FOUNDED',
          ownerId: gym.ownerId,
          ownerName: gym.ownerName,
          actor: 'System Admin',
          notes: 'Initial verified facility enrollment.'
        }
      ]
    };
  });

  res.json({ gyms: enriched });
});

// Get All Gym Claim Requests
adminRouter.get('/claims', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const claims = await adminRepository.listGymClaims({ userId: req.user!.id });
      return res.json({ claims });
    } catch (err) {
      return next(err);
    }
  }

  const claims = dbStore.getData().gymClaims || [];
  res.json({ claims });
});

// Review Gym Claim (Approve / Reject / Under Review)
adminRouter.post('/claims/:claimId/review', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const claimId = req.params.claimId as string;
  const { status, reviewNotes } = req.body; // 'approved' | 'rejected' | 'under_review'

  if (getActiveBackend() === 'postgres') {
    try {
      const claim = await adminRepository.reviewGymClaim(
        { userId: req.user!.id },
        claimId,
        status === 'approved' ? 'approve' : 'reject',
        req.user!.email,
        reviewNotes
      );
      return res.json({ claim });
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      return next(err);
    }
  }

  const claims = dbStore.getData().gymClaims || [];
  const claim = claims.find(c => c.id === claimId);
  if (!claim) return res.status(404).json({ error: 'Claim request not found' });

  const gym = dbStore.getData().gyms.find(g => g.id === claim.gymId);
  if (!gym) return res.status(404).json({ error: 'Associated gym facility not found' });

  claim.status = status;
  claim.reviewNotes = reviewNotes || claim.reviewNotes;
  claim.reviewedAt = new Date().toISOString();
  claim.reviewedBy = req.user?.email || 'Super Admin';

  if (!gym.ownershipHistory) gym.ownershipHistory = [];

  if (status === 'approved') {
    // Transfer ownership to claimant
    gym.ownerId = claim.claimantUserId;
    gym.ownerName = claim.claimantName;
    gym.ownerEmail = claim.claimantEmail;
    gym.claimStatus = 'verified';
    gym.verificationStatus = 'verified';

    gym.ownershipHistory.unshift({
      date: new Date().toISOString(),
      action: 'CLAIM_APPROVED',
      ownerId: claim.claimantUserId,
      ownerName: claim.claimantName,
      actor: req.user!.email,
      notes: reviewNotes || `Approved claim with BRN: ${claim.businessRegistrationNumber}`
    });

    // Grant user gym_owner role & gymAccess
    const profile = dbStore.getUserProfile(claim.claimantUserId);
    if (profile) {
      profile.role = 'gym_owner';
      profile.gymId = gym.id;
      profile.gymName = gym.name;
      profile.gymStatus = 'approved';

      if (!profile.gymAccess) profile.gymAccess = {};
      profile.gymAccess[gym.id] = {
        gymId: gym.id,
        gymName: gym.name,
        role: 'gym_owner',
        status: 'active',
        permissions: [
          'manage_gym_members',
          'view_member_profiles',
          'manage_memberships',
          'manage_monthly_bills',
          'record_payments',
          'view_financial_reports',
          'manage_gym_staff',
          'manage_attendance',
          'manage_gym_announcements',
          'edit_gym_info',
          'manage_personal_training',
          'manage_branding'
        ],
        assignedAt: new Date().toISOString(),
        assignedBy: req.user!.id
      };
      dbStore.setUserProfile(claim.claimantUserId, profile);
    }
  } else if (status === 'rejected') {
    gym.claimStatus = 'rejected';
    gym.verificationStatus = 'unverified';
    gym.ownershipHistory.unshift({
      date: new Date().toISOString(),
      action: 'CLAIM_REJECTED',
      ownerId: claim.claimantUserId,
      ownerName: claim.claimantName,
      actor: req.user!.email,
      notes: reviewNotes || 'Claim was rejected following document review.'
    });
  } else if (status === 'under_review') {
    gym.claimStatus = 'pending_review';
    gym.verificationStatus = 'under_review';
  }

  dbStore.save();

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: `CLAIM_${status.toUpperCase()}`,
    targetType: 'gym',
    targetId: gym.id,
    details: `Processed claim for "${gym.name}" by ${claim.claimantName} -> ${status}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.json({ claim, gym });
});

// Directly Assign or Revoke Gym Ownership
adminRouter.post('/gym-network/:id/ownership', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;
  const { newOwnerUserId, revokeOnly = false, notes } = req.body;

  if (getActiveBackend() === 'postgres') {
    try {
      const gym = await adminRepository.transferGymOwnership(
        { userId: req.user!.id },
        gymId,
        revokeOnly ? '' : String(newOwnerUserId || ''),
        req.user!.email
      );
      return res.json({ gym });
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      return next(err);
    }
  }

  const gym = dbStore.getData().gyms.find(g => g.id === gymId);
  if (!gym) return res.status(404).json({ error: 'Gym not found' });

  if (!gym.ownershipHistory) gym.ownershipHistory = [];

  if (revokeOnly) {
    const oldOwnerName = gym.ownerName;
    const oldOwnerId = gym.ownerId;
    gym.ownerId = '';
    gym.ownerName = 'Unassigned';
    gym.ownerEmail = '';
    gym.claimStatus = 'unclaimed';
    gym.verificationStatus = 'unverified';

    gym.ownershipHistory.unshift({
      date: new Date().toISOString(),
      action: 'OWNERSHIP_REVOKED',
      ownerId: oldOwnerId,
      ownerName: oldOwnerName,
      actor: req.user!.email,
      notes: notes || 'Super Admin revoked gym ownership.'
    });

    dbStore.save();
    return res.json({ success: true, gym });
  }

  if (!newOwnerUserId) {
    return res.status(400).json({ error: 'newOwnerUserId is required to transfer ownership' });
  }

  const newOwnerProfile = dbStore.getUserProfile(newOwnerUserId);
  if (!newOwnerProfile) return res.status(404).json({ error: 'New owner user account not found' });

  gym.ownerId = newOwnerProfile.id;
  gym.ownerName = newOwnerProfile.fullName;
  gym.ownerEmail = newOwnerProfile.email;
  gym.claimStatus = 'verified';
  gym.verificationStatus = 'verified';

  gym.ownershipHistory.unshift({
    date: new Date().toISOString(),
    action: 'OWNERSHIP_TRANSFERRED',
    ownerId: newOwnerProfile.id,
    ownerName: newOwnerProfile.fullName,
    actor: req.user!.email,
    notes: notes || 'Direct ownership assignment by Super Admin.'
  });

  // Update profile
  newOwnerProfile.role = 'gym_owner';
  newOwnerProfile.gymId = gym.id;
  newOwnerProfile.gymName = gym.name;
  if (!newOwnerProfile.gymAccess) newOwnerProfile.gymAccess = {};
  newOwnerProfile.gymAccess[gym.id] = {
    gymId: gym.id,
    gymName: gym.name,
    role: 'gym_owner',
    status: 'active',
    permissions: [
      'manage_gym_members',
      'view_member_profiles',
      'manage_memberships',
      'manage_monthly_bills',
      'record_payments',
      'view_financial_reports',
      'manage_gym_staff',
      'manage_attendance',
      'manage_gym_announcements',
      'edit_gym_info',
      'manage_personal_training',
      'manage_branding'
    ],
    assignedAt: new Date().toISOString(),
    assignedBy: req.user!.id
  };
  dbStore.setUserProfile(newOwnerUserId, newOwnerProfile);

  dbStore.save();
  res.json({ success: true, gym });
});

// View Complete Gym History (Ownership + Audits)
adminRouter.get('/gym-network/:id/history', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const gymId = req.params.id as string;

  if (getActiveBackend() === 'postgres') {
    try {
      const [gyms, logs] = await Promise.all([
        adminRepository.listGyms({ userId: req.user!.id }),
        adminRepository.listAuditLogs({ userId: req.user!.id })
      ]);
      const gym = gyms.find((g: any) => g.id === gymId);
      if (!gym) return res.status(404).json({ error: 'Gym not found' });
      const auditLogs = logs.filter((l: any) => l.gym_id === gymId || l.target_id === gymId);
      return res.json({ gym, ownershipHistory: gym.ownership_history || [], auditLogs });
    } catch (err) {
      return next(err);
    }
  }

  const gym = dbStore.getData().gyms.find(g => g.id === gymId);
  if (!gym) return res.status(404).json({ error: 'Gym not found' });

  const auditLogs = dbStore.getData().auditLogs.filter(l =>
    l.targetId === gymId || (l.details && l.details.includes(gym.name))
  );

  res.json({
    gym,
    ownershipHistory: gym.ownershipHistory || [],
    auditLogs
  });
});

// ==========================================
// 9. SUPER ADMIN – MY TEAM MANAGEMENT
// ==========================================

// Get Team Members & Pending Invites
adminRouter.get('/team', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const teamMembers = await adminRepository.listPlatformTeam({ userId: req.user!.id });
      return res.json({ teamMembers, teamInvites: [] });
    } catch (err) {
      return next(err);
    }
  }

  const teamMembers = dbStore.getData().teamMembers || [];
  const teamInvites = dbStore.getData().teamInvites || [];
  res.json({ teamMembers, teamInvites });
});

// Invite Team Member
adminRouter.post('/team/invite', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const { email, fullName, role, customRoleName, allowedGyms = 'all', permissions = [] } = req.body;

  if (!email || !role) {
    return res.status(400).json({ error: 'Email and team role are required' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const isPlatformOwner = req.user?.email === 'admin@shadowhunter.com' || req.user?.id === 'user-admin-1';
      if (role === 'super_admin' && !isPlatformOwner) {
        return res.status(403).json({ error: 'Hierarchy Restriction: Only the Platform Owner can grant or invite Super Admin accounts.' });
      }
      const member = await adminRepository.invitePlatformTeamMember({ userId: req.user!.id }, {
        id: `team-${Date.now()}`,
        email: String(email),
        fullName: String(fullName || email.split('@')[0]),
        role: String(role),
        permissions: Array.isArray(permissions) ? permissions : []
      });
      return res.status(201).json({ member });
    } catch (err) {
      return next(err);
    }
  }

  // PLATFORM OWNER HIERARCHY LOCK:
  // Only platform owner (admin@shadowhunter.com or user-admin-1) can invite Super Admin
  const isPlatformOwner = req.user?.email === 'admin@shadowhunter.com' || req.user?.id === 'user-admin-1';
  if (role === 'super_admin' && !isPlatformOwner) {
    return res.status(403).json({ error: 'Hierarchy Restriction: Only the Platform Owner can grant or invite Super Admin accounts.' });
  }

  const inviteToken = `INV-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

  const newInvite: TeamInvite = {
    id: `inv-${Date.now()}`,
    email,
    role: role as TeamRole,
    customRoleName,
    allowedGyms: allowedGyms === 'all' ? 'all' : (Array.isArray(allowedGyms) ? allowedGyms : [allowedGyms]),
    permissions: Array.isArray(permissions) ? permissions : [],
    inviteToken,
    status: 'pending',
    expiresAt: new Date(Date.now() + 86400000 * 14).toISOString(),
    createdAt: new Date().toISOString(),
    createdBy: req.user!.email
  };

  if (!dbStore.getData().teamInvites) dbStore.getData().teamInvites = [];
  dbStore.getData().teamInvites.unshift(newInvite);

  // Also create a teamMember record with status 'invited'
  const newMember: TeamMember = {
    id: `team-${Date.now()}`,
    email,
    fullName: fullName || email.split('@')[0],
    role: role as TeamRole,
    customRoleName,
    status: 'invited',
    allowedGyms: newInvite.allowedGyms,
    permissions: newInvite.permissions,
    invitedAt: new Date().toISOString(),
    invitedBy: req.user!.email
  };

  if (!dbStore.getData().teamMembers) dbStore.getData().teamMembers = [];
  dbStore.getData().teamMembers.push(newMember);

  dbStore.save();

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'TEAM_INVITE_SENT',
    targetType: 'user',
    targetId: newMember.id,
    details: `Invited "${newMember.fullName}" (${newMember.email}) as ${role} (Token: ${inviteToken})`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.status(201).json({ invite: newInvite, member: newMember });
});

// Edit Team Member Permissions & Scopes
adminRouter.post('/team/:memberId/permissions', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const member = await adminRepository.updatePlatformTeamPermissions(
        { userId: req.user!.id },
        String(req.params.memberId),
        Array.isArray(req.body.permissions) ? req.body.permissions : []
      );
      return res.json({ member });
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      return next(err);
    }
  }
  const memberId = req.params.memberId as string;
  const { role, customRoleName, allowedGyms, permissions } = req.body;

  const members = dbStore.getData().teamMembers || [];
  const member = members.find(m => m.id === memberId);
  if (!member) return res.status(404).json({ error: 'Team member not found' });

  // Hierarchy Protection
  const isPlatformOwner = req.user?.email === 'admin@shadowhunter.com' || req.user?.id === 'user-admin-1';
  if (role === 'super_admin' && member.role !== 'super_admin' && !isPlatformOwner) {
    return res.status(403).json({ error: 'Hierarchy Restriction: Only the Platform Owner can grant Super Admin clearance.' });
  }

  // Prevent team members from escalating their own permissions
  if (member.userId === req.user?.id && !isPlatformOwner) {
    return res.status(403).json({ error: 'Self-Escalation Prohibited: You cannot alter your own team clearance or privileges.' });
  }

  if (role) member.role = role;
  if (customRoleName !== undefined) member.customRoleName = customRoleName;
  if (allowedGyms) member.allowedGyms = allowedGyms;
  if (permissions) member.permissions = permissions;

  dbStore.save();

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'TEAM_PERMISSIONS_UPDATED',
    targetType: 'permission',
    targetId: member.id,
    details: `Updated permissions for team member "${member.fullName}" (${member.email})`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.json({ member });
});

// Suspend / Restore Team Member
adminRouter.post('/team/:memberId/status', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const member = await adminRepository.updatePlatformTeamStatus(
        { userId: req.user!.id },
        String(req.params.memberId),
        String(req.body.status || 'active')
      );
      return res.json({ member });
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      return next(err);
    }
  }
  const memberId = req.params.memberId as string;
  const { status } = req.body; // 'active' | 'suspended' | 'revoked'

  const members = dbStore.getData().teamMembers || [];
  const member = members.find(m => m.id === memberId);
  if (!member) return res.status(404).json({ error: 'Team member not found' });

  // Cannot suspend or revoke the platform creator
  if (member.email === 'admin@shadowhunter.com' || member.userId === 'user-admin-1') {
    return res.status(403).json({ error: 'Platform Master Protection: The root Platform Owner account cannot be suspended or revoked.' });
  }

  member.status = status;
  dbStore.save();

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: `TEAM_MEMBER_${status.toUpperCase()}`,
    targetType: 'user',
    targetId: member.id,
    details: `Changed team member "${member.fullName}" status to ${status}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.json({ member });
});

// Revoke and Remove Team Member
adminRouter.delete('/team/:memberId', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (getActiveBackend() === 'postgres') {
    try {
      await adminRepository.deletePlatformTeamMember({ userId: req.user!.id }, String(req.params.memberId));
      return res.json({ success: true });
    } catch (err) {
      return next(err);
    }
  }
  const memberId = req.params.memberId as string;
  const members = dbStore.getData().teamMembers || [];
  const member = members.find(m => m.id === memberId);

  if (!member) return res.status(404).json({ error: 'Team member not found' });

  if (member.email === 'admin@shadowhunter.com' || member.userId === 'user-admin-1') {
    return res.status(403).json({ error: 'Cannot revoke the platform owner account.' });
  }

  dbStore.getData().teamMembers = members.filter(m => m.id !== memberId);
  dbStore.save();

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    action: 'TEAM_MEMBER_REMOVED',
    targetType: 'user',
    targetId: member.id,
    details: `Revoked and removed team member "${member.fullName}" (${member.email})`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.json({ success: true, message: `Team access revoked for ${member.fullName}` });
});

// Team Audit Logs
adminRouter.get('/team/audit', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const allLogs = await adminRepository.listAuditLogs({ userId: req.user!.id });
      const logs = allLogs.filter((l: any) =>
        String(l.action || '').startsWith('TEAM_') || String(l.action || '').startsWith('CLAIM_')
      );
      return res.json({ logs });
    } catch (err) {
      return next(err);
    }
  }

  const logs = dbStore.getData().auditLogs.filter(l =>
    l.action.startsWith('TEAM_') || l.action.startsWith('CLAIM_')
  );
  res.json({ logs });
});

// ==========================================
// SUPER ADMIN – WHATSAPP INTEGRATION HEALTH
// ==========================================

adminRouter.get('/whatsapp-health', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const health = await adminRepository.getWhatsAppHealth({ userId: req.user!.id });
      return res.json(health);
    } catch (err) {
      return next(err);
    }
  }

  const store = dbStore.getData();
  const integrations = Object.values(store.whatsappIntegrations || {});
  const gyms = store.gyms || [];

  const overview = integrations.map(item => {
    const gym = gyms.find(g => g.id === item.gymId);
    return {
      gymId: item.gymId,
      gymName: gym?.name || item.verifiedName || 'Gym Partner',
      displayPhoneNumber: item.displayPhoneNumber || 'Not Connected',
      status: item.status,
      qualityRating: item.qualityRating || 'UNKNOWN',
      messagingLimitTier: item.messagingLimitTier || 'TIER_50',
      webhookVerified: item.webhookVerified,
      monthlyMessageAllowance: item.monthlyMessageAllowance,
      monthlyMessagesSent: item.monthlyMessagesSent,
      providerChargesInr: item.providerChargesInr,
      lastHealthCheck: item.lastHealthCheck,
      connectedAt: item.connectedAt
    };
  });

  const totals = {
    totalConnected: integrations.filter(i => i.status === 'connected').length,
    totalPending: integrations.filter(i => i.status === 'pending_verification').length,
    totalDisconnected: integrations.filter(i => i.status === 'disconnected').length,
    totalMessagesSent: integrations.reduce((acc, i) => acc + (i.monthlyMessagesSent || 0), 0),
    totalProviderChargesInr: integrations.reduce((acc, i) => acc + (i.providerChargesInr || 0), 0)
  };

  res.json({ integrations: overview, totals });
});

// ==========================================
// SUPER ADMIN – PUBLIC PROFILE & WEBSITE VERIFICATION
// ==========================================

// Verify or Flag Gym Official Website
adminRouter.post('/verify-gym-website', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const { gymId, action, reviewNotes, websiteUrl } = req.body; // action: 'verify' | 'flag' | 'unverify'
  if (!gymId || !action) {
    return res.status(400).json({ error: 'gymId and action are required.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const gym = await adminRepository.verifyGymWebsite({ userId: req.user!.id }, String(gymId), websiteUrl, action === 'verify');
      return res.json({ success: true, gymId, websiteStatus: gym.website_status, websiteUrl: gym.website_url });
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) return res.status(404).json({ error: err.message });
      return next(err);
    }
  }

  const gym = dbStore.getData().gyms.find(g => g.id === gymId);
  if (!gym) return res.status(404).json({ error: 'Gym not found.' });

  const prevStatus = gym.websiteStatus;
  if (action === 'verify') {
    gym.websiteStatus = 'verified';
    gym.websiteVerifiedAt = new Date().toISOString();
    gym.websiteVerifiedBy = req.user?.id || 'admin';
  } else if (action === 'flag') {
    gym.websiteStatus = 'flagged';
  } else {
    gym.websiteStatus = 'unverified';
  }

  dbStore.addAuditLog({
    actorId: req.user?.id || 'admin',
    actorEmail: req.user?.email || 'admin@shadowhunter.com',
    actorRole: 'super_admin',
    action: `WEBSITE_${action.toUpperCase()}`,
    targetType: 'gym',
    targetId: gymId,
    details: `Official website ${gym.websiteUrl} status updated from '${prevStatus}' to '${gym.websiteStatus}'. Notes: ${reviewNotes || 'Verified by compliance'}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  dbStore.save();
  res.json({ success: true, gymId, websiteStatus: gym.websiteStatus, websiteUrl: gym.websiteUrl });
});

// Verify Trainer Certifications
// Verify Trainer Certifications
adminRouter.post('/verify-trainer-certification', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const { trainerId, certName, verified, reviewNote } = req.body;

  if (
    typeof trainerId !== 'string' || !trainerId.trim() ||
    typeof certName !== 'string' || !certName.trim() ||
    typeof verified !== 'boolean'
  ) {
    return res.status(400).json({
      error: 'trainerId, certName and boolean verified are required.'
    });
  }

  if (reviewNote !== undefined && typeof reviewNote !== 'string') {
    return res.status(400).json({ error: 'reviewNote must be a string.' });
  }

  if (!req.user?.id || !req.user.email) {
    return res.status(401).json({ error: 'Authenticated administrator identity is required.' });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const trainer = await adminRepository.verifyTrainerCertification(
        { userId: req.user.id },
        trainerId.trim(),
        certName.trim(),
        verified,
        req.user.email,
        reviewNote?.trim()
      );

      return res.json({ success: true, trainerId, trainer });
    } catch (err) {
      if (err instanceof RepositoryNotFoundError) {
        return res.status(404).json({ error: err.message });
      }

      if (
        err instanceof Error &&
        err.message.includes('Supporting certificate evidence is required')
      ) {
        return res.status(400).json({ error: err.message });
      }

      return next(err);
    }
  }

  const trainer = dbStore.getData().gymTrainers.find(
    t => t.id === trainerId.trim()
  );

  if (!trainer) {
    return res.status(404).json({ error: 'Trainer not found.' });
  }

  const cert = trainer.certifications?.find(
    c => c.name.toLowerCase() === certName.trim().toLowerCase()
  );

  if (!cert) {
    return res.status(404).json({
      error: `Certificate '${certName}' not found for this trainer.`
    });
  }

  if (verified && !cert.evidenceUrl && !cert.evidenceReference) {
    return res.status(400).json({
      error: 'Supporting certificate evidence is required before verification.'
    });
  }

  cert.verified = verified;
  cert.reviewedAt = new Date().toISOString();
  cert.reviewedBy = req.user.id;

  if (reviewNote !== undefined) {
    cert.reviewNote = reviewNote.trim();
  }

  dbStore.addAuditLog({
    actorId: req.user.id,
    actorEmail: req.user.email,
    actorRole: 'super_admin',
    action: 'TRAINER_CERT_VERIFICATION',
    targetType: 'trainer',
    targetId: trainer.id,
    details: `Certificate '${cert.name}' set to verified=${verified}. Note: ${reviewNote?.trim() || 'None'}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  dbStore.save();

  return res.json({
    success: true,
    trainerId,
    certifications: trainer.certifications
  });
});

// ==========================================
// PHASE 2: SUPER HOST SUBSCRIPTION MANAGEMENT CENTRE
// & PERMANENT UNIQUE ID SYSTEM
// ==========================================

// Helper: Ensure entity has permanent ID
function getOrGeneratePermanentId(entityType: 'super_host' | 'gym_owner' | 'trainer' | 'member' | 'staff', targetUserId: string, targetGymId?: string): string {
  const store = dbStore.getData();
  if (!store.permanentIds) store.permanentIds = [];

  const existing = store.permanentIds.find(p => p.targetUserId === targetUserId && (!targetGymId || p.targetGymId === targetGymId));
  if (existing) return existing.id;

  const prefixMap = {
    super_host: 'SH',
    gym_owner: 'GYM',
    trainer: 'TR',
    member: 'MEM',
    staff: 'STF'
  };

  const count = store.permanentIds.filter(p => p.entityType === entityType).length + 1;
  const newId = `${prefixMap[entityType]}-${String(count).padStart(6, '0')}`;

  store.permanentIds.push({
    id: newId,
    entityType,
    targetUserId,
    targetGymId,
    allocatedAt: new Date().toISOString()
  });

  return newId;
}

// Search Permanent IDs
adminRouter.get('/permanent-ids/search', (req: AuthenticatedRequest, res: Response) => {
  const query = (req.query.q as string || '').toUpperCase().trim();
  const store = dbStore.getData();
  if (!store.permanentIds) store.permanentIds = [];

  let matches = store.permanentIds;
  if (query) {
    matches = matches.filter(p => p.id.includes(query) || p.targetUserId.toUpperCase().includes(query));
  }

  res.json({ permanentIds: matches });
});

// Get Gym Subscription Entitlements & Search
adminRouter.get('/subscription-centre/gyms', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const query = (req.query.q as string || '').toLowerCase().trim();

  if (getActiveBackend() === 'postgres') {
    try {
      let gyms = await adminRepository.listSubscriptionCentreGyms({ userId: req.user!.id });
      if (query) {
        gyms = gyms.filter((g: any) =>
          String(g.name || '').toLowerCase().includes(query) ||
          String(g.id || '').toLowerCase().includes(query)
        );
      }
      return res.json({ gyms });
    } catch (err) {
      return next(err);
    }
  }

  const store = dbStore.getData();
  if (!store.gymEntitlements) store.gymEntitlements = {};

  const gyms = store.gyms.map(gym => {
    let entitlement = store.gymEntitlements[gym.id];
    if (!entitlement) {
      entitlement = {
        gymId: gym.id,
        planId: 'plan-pro',
        planName: 'Shadow Hunter Pro Partner',
        status: 'active',
        startDate: new Date().toISOString(),
        expiryDate: new Date(Date.now() + 86400000 * 180).toISOString(),
        maxMembers: gym.capacity || 500,
        maxStaff: 20,
        currentMembers: gym.memberCount || 120,
        currentStaff: 5,
        enabledFeatures: [
          'ai_whatsapp_suite',
          'dynamic_missions_engine',
          'automated_financials',
          'verified_public_profile'
        ],
        updatedAt: new Date().toISOString(),
        updatedBy: req.user?.id || 'SH-000001'
      };
      store.gymEntitlements[gym.id] = entitlement;
    }

    const ownerPermanentId = getOrGeneratePermanentId('gym_owner', gym.ownerId, gym.id);
    const gymPermanentId = getOrGeneratePermanentId('gym_owner', gym.id, gym.id);

    return {
      gym,
      gymPermanentId,
      ownerPermanentId,
      entitlement
    };
  });

  let filtered = gyms;
  if (query) {
    filtered = gyms.filter(
      item =>
        item.gym.name.toLowerCase().includes(query) ||
        item.gym.id.toLowerCase().includes(query) ||
        item.gymPermanentId.toLowerCase().includes(query) ||
        item.ownerPermanentId.toLowerCase().includes(query) ||
        item.gym.ownerEmail.toLowerCase().includes(query)
    );
  }

  res.json({ gyms: filtered });
});

// Update Subscription Entitlement (Upgrade, Downgrade, Extend, Suspend)
adminRouter.post('/subscription-centre/update-entitlement', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const {
    gymId,
    planId,
    planName,
    status,
    expiryDate,
    maxMembers,
    maxStaff,
    enabledFeatures,
    notes,
    discountPercent
  } = req.body;

  if (!gymId) return res.status(400).json({ error: 'gymId is required' });

  if (getActiveBackend() === 'postgres') {
    try {
      const entitlement = await adminRepository.updateGymEntitlement({ userId: req.user!.id }, String(gymId), {
        planId,
        planName,
        status,
        expiryDate,
        enabledFeatures
      });
      return res.json({ success: true, entitlement });
    } catch (err) {
      return next(err);
    }
  }

  const store = dbStore.getData();
  if (!store.gymEntitlements) store.gymEntitlements = {};

  const current = store.gymEntitlements[gymId] || {
    gymId,
    planId: 'plan-pro',
    planName: 'Pro Tier',
    status: 'active',
    startDate: new Date().toISOString(),
    expiryDate: new Date(Date.now() + 86400000 * 30).toISOString(),
    maxMembers: 500,
    maxStaff: 20,
    currentMembers: 50,
    currentStaff: 5,
    enabledFeatures: ['ai_whatsapp_suite'],
    updatedAt: new Date().toISOString(),
    updatedBy: req.user?.id || 'SH-000001'
  };

  const updated: any = {
    ...current,
    planId: planId || current.planId,
    planName: planName || current.planName,
    status: status || current.status,
    expiryDate: expiryDate || current.expiryDate,
    maxMembers: maxMembers !== undefined ? Number(maxMembers) : current.maxMembers,
    maxStaff: maxStaff !== undefined ? Number(maxStaff) : current.maxStaff,
    enabledFeatures: enabledFeatures || current.enabledFeatures,
    discountPercent: discountPercent !== undefined ? Number(discountPercent) : current.discountPercent,
    notes: notes || current.notes,
    updatedAt: new Date().toISOString(),
    updatedBy: req.user?.id || 'SH-000001'
  };

  store.gymEntitlements[gymId] = updated;

  // Add immutable audit log
  dbStore.addAuditLog({
    actorId: req.user?.id || 'admin',
    actorEmail: req.user?.email || 'admin@shadowhunter.com',
    actorRole: 'super_admin',
    action: 'SUBSCRIPTION_ENTITLEMENT_UPDATE',
    targetType: 'gym',
    targetId: gymId,
    details: `Updated subscription entitlement for gym ${gymId} to plan: ${updated.planName}, status: ${updated.status}, maxMembers: ${updated.maxMembers}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  dbStore.save();
  res.json({ success: true, entitlement: updated });
});

// Platform Staff & Granular Permission Management
adminRouter.get('/platform-staff/groups', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (getActiveBackend() === 'postgres') {
    try {
      const permissionGroups = await adminRepository.listStaffGroups({ userId: req.user!.id });
      return res.json({ permissionGroups });
    } catch (err) {
      return next(err);
    }
  }

  const store = dbStore.getData();
  if (!store.platformStaffRoles) store.platformStaffRoles = [];
  res.json({ permissionGroups: store.platformStaffRoles });
});

adminRouter.post('/platform-staff/groups', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const { name, description, permissions, assignedGymIds } = req.body;
  if (!name || !permissions) return res.status(400).json({ error: 'Name and permissions are required' });

  if (getActiveBackend() === 'postgres') {
    try {
      const group = await adminRepository.createStaffGroup({ userId: req.user!.id }, {
        id: `group-${Date.now()}`,
        name: String(name),
        permissions: Array.isArray(permissions) ? permissions : []
      });
      return res.status(201).json({ group });
    } catch (err) {
      return next(err);
    }
  }

  const store = dbStore.getData();
  if (!store.platformStaffRoles) store.platformStaffRoles = [];

  const newGroup = {
    id: `group-${Date.now()}`,
    name,
    description: description || '',
    permissions,
    assignedGymIds: assignedGymIds || [],
    createdAt: new Date().toISOString()
  };

  store.platformStaffRoles.push(newGroup);

  dbStore.addAuditLog({
    actorId: req.user?.id || 'admin',
    actorEmail: req.user?.email || 'admin@shadowhunter.com',
    actorRole: 'super_admin',
    action: 'CREATE_STAFF_PERMISSION_GROUP',
    targetType: 'system',
    targetId: newGroup.id,
    details: `Created custom platform staff group: ${name}`,
    ipAddress: req.ip || '127.0.0.1'
  });

  dbStore.save();
  res.status(201).json({ group: newGroup });
});

// ==========================================
// DISASTER RECOVERY & ATOMIC BACKUP MANAGEMENT
// ==========================================

// List Available Database Backups (JSON backend only)
adminRouter.get('/backups', requireSuperAdmin, (_req: AuthenticatedRequest, res: Response) => {
  if (getActiveBackend() === 'postgres') {
    return res.status(400).json({ error: 'JSON snapshot backups are only supported when DB_BACKEND=json.' });
  }
  const backups = dbStore.listBackups();
  res.json({ backups, total: backups.length });
});

// Trigger Snapshot Backup (JSON backend only)
adminRouter.post('/backups/create', requireSuperAdmin, (req: AuthenticatedRequest, res: Response) => {
  if (getActiveBackend() === 'postgres') {
    return res.status(400).json({ error: 'JSON snapshot backups are only supported when DB_BACKEND=json.' });
  }
  const { label } = req.body;
  const backup = dbStore.createBackup(label || 'admin_snapshot');

  dbStore.addAuditLog({
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: 'super_admin',
    action: 'CREATE_DATABASE_BACKUP',
    targetType: 'system',
    targetId: backup.filename,
    details: `Created atomic database backup snapshot: ${backup.filename} (${Math.round(backup.sizeBytes / 1024)} KB)`,
    ipAddress: req.ip || '127.0.0.1'
  });

  res.status(201).json({
    success: true,
    message: 'Atomic database snapshot created successfully.',
    backup
  });
});

// Restore Snapshot Backup (JSON backend only)
adminRouter.post('/backups/restore', requireSuperAdmin, (req: AuthenticatedRequest, res: Response) => {
  if (getActiveBackend() === 'postgres') {
    return res.status(400).json({ error: 'JSON snapshot restore is only supported when DB_BACKEND=json.' });
  }
  const { filename } = req.body;
  if (!filename) {
    return res.status(400).json({ error: 'Snapshot filename is required for restoration.' });
  }

  try {
    dbStore.restoreBackup(filename);

    dbStore.addAuditLog({
      actorId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: 'super_admin',
      action: 'RESTORE_DATABASE_BACKUP',
      targetType: 'system',
      targetId: filename,
      details: `Restored database state from backup snapshot: ${filename}`,
      ipAddress: req.ip || '127.0.0.1'
    });

    res.json({
      success: true,
      message: `Database successfully restored from snapshot '${filename}'.`
    });
  } catch (err: any) {
    res.status(400).json({ error: err.message || 'Restoration failed' });
  }
});




