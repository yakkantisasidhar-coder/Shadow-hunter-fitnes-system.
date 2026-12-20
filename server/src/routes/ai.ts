import { Router, Response, NextFunction } from 'express';
import { dbStore } from '../db/store.js';
import { getActiveBackend } from '../db/pg.js';
import { communicationRepository, userProfileRepository } from '../db/repositories/index.js';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import { ChatMessage, UserRole } from '../types.js';

export const aiRouter = Router();

const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-flash-lite-latest';

// Per-user in-memory sliding rate limiter (20 requests per minute)
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 25;

function checkRateLimit(userId: string): boolean {
  const now = Date.now();
  const record = rateLimitMap.get(userId);

  if (!record || now > record.resetAt) {
    rateLimitMap.set(userId, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }

  if (record.count >= MAX_REQUESTS_PER_WINDOW) {
    return false;
  }

  record.count += 1;
  return true;
}

// Role resolution helper
function resolveUserRoleContext(userId: string): {
  role: UserRole;
  isTrainer: boolean;
  isGymOwner: boolean;
  isSuperAdmin: boolean;
  isGymMember: boolean;
  contextType: 'super_admin' | 'gym_owner' | 'trainer' | 'gym_member' | 'athlete';
} {
  const user = dbStore.getData().users.find(u => u.id === userId);
  const profile = dbStore.getUserProfile(userId);
  const role = user?.role || profile?.role || 'individual';

  const isTrainer = (
    profile?.subRoles?.includes('trainer') ||
    (dbStore.getData().gymTrainers || []).some(t => t.id === userId || (profile?.fullName && t.name === profile.fullName))
  ) ?? false;

  const isGymOwner = role === 'gym_owner';
  const isSuperAdmin = role === 'super_admin';
  const isGymMember = role === 'gym_member';

  let contextType: 'super_admin' | 'gym_owner' | 'trainer' | 'gym_member' | 'athlete' = 'athlete';
  if (isSuperAdmin) contextType = 'super_admin';
  else if (isGymOwner) contextType = 'gym_owner';
  else if (isTrainer) contextType = 'trainer';
  else if (isGymMember) contextType = 'gym_member';

  return { role, isTrainer, isGymOwner, isSuperAdmin, isGymMember, contextType };
}

// AI Engine Status Endpoint
aiRouter.get('/status', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const hasApiKey = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0);
  const roleContext = resolveUserRoleContext(req.user.id);

  res.json({
    configured: hasApiKey,
    model: GEMINI_MODEL,
    engine: hasApiKey ? GEMINI_MODEL : 'deterministic_engine',
    liveGeminiBlocked: !hasApiKey,
    status: hasApiKey ? 'OPERATIONAL' : 'BLOCKED (LIVE GEMINI KEY PENDING)',
    userRole: roleContext.role,
    contextType: roleContext.contextType,
    rateLimitRemaining: MAX_REQUESTS_PER_WINDOW
  });
});

// Role-tailored initial greeting
function getInitialGreeting(contextType: string, fullName: string): string {
  switch (contextType) {
    case 'super_admin':
      return `Welcome, System Administrator ${fullName}. I am your SHADOW HUNTER Platform Analytics & Multi-Facility Intelligence Assistant. Ask for cross-gym compliance audits, platform capacity, churn metrics, or regional performance overviews.`;
    case 'gym_owner':
      return `Welcome, Facility Owner ${fullName}. I am your Gym Operations & Performance Copilot. Ask for member retention strategies, equipment cycle analytics, peak load distribution, or facility growth modeling for your gym.`;
    case 'trainer':
      return `Welcome, Coach ${fullName}. I am your Athletic Performance & Client Programming Assistant. I can assist with progressive periodization, volume loading, or recovery telemetry for your strictly assigned students.`;
    case 'gym_member':
      return `Welcome, ${fullName}! I am your Gym Performance Coach. How can I optimize your facility workout split, barbell compounds, gym nutrition, or recovery today?`;
    default:
      return `Welcome, ${fullName}! I am your SHADOW HUNTER AI Performance Coach. How can I optimize your workout routine, macro nutrition, or body recomposition targets today?`;
  }
}

// Get Conversation History
aiRouter.get('/history', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const userId = req.user.id;

  if (getActiveBackend() === 'postgres') {
    try {
      const rows = await communicationRepository.listOwnChatMessages({ userId });
      const profile = await userProfileRepository.getOwnProfile({ userId });
      const fullName = profile?.fullName || 'Athlete';
      const contextType = req.user.role === 'super_admin'
        ? 'super_admin'
        : req.user.role === 'gym_owner'
          ? 'gym_owner'
          : 'individual_athlete';
      const history = rows.length > 0
        ? rows
        : [
            {
              id: 'chat-init',
              role: 'assistant',
              content: getInitialGreeting(contextType, fullName),
              timestamp: new Date().toISOString()
            }
          ];
      return res.json({ history, contextType });
    } catch (err) {
      return next(err);
    }
  }

  const profile = dbStore.getUserProfile(userId);
  const fullName = profile?.fullName || 'Athlete';
  const roleContext = resolveUserRoleContext(userId);

  if (!dbStore.getData().chatMessages) {
    dbStore.getData().chatMessages = {};
  }

  const history = dbStore.getData().chatMessages[userId] || [
    {
      id: 'chat-init',
      role: 'assistant',
      content: getInitialGreeting(roleContext.contextType, fullName),
      timestamp: new Date().toISOString()
    }
  ];

  res.json({ history, contextType: roleContext.contextType });
});

// Clear Conversation History
aiRouter.delete('/history', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const userId = req.user.id;

  if (getActiveBackend() === 'postgres') {
    try {
      await communicationRepository.clearOwnChatHistory({ userId });
      const profile = await userProfileRepository.getOwnProfile({ userId });
      const fullName = profile?.fullName || 'Athlete';
      const contextType = req.user.role === 'super_admin'
        ? 'super_admin'
        : req.user.role === 'gym_owner'
          ? 'gym_owner'
          : 'individual_athlete';
      const initialMsg = {
        id: `chat-init-${Date.now()}`,
        role: 'assistant',
        content: getInitialGreeting(contextType, fullName),
        timestamp: new Date().toISOString()
      };
      return res.json({ message: 'Conversation history reset', history: [initialMsg] });
    } catch (err) {
      return next(err);
    }
  }

  const profile = dbStore.getUserProfile(userId);
  const fullName = profile?.fullName || 'Athlete';
  const roleContext = resolveUserRoleContext(userId);

  if (!dbStore.getData().chatMessages) {
    dbStore.getData().chatMessages = {};
  }

  const initialMsg: ChatMessage = {
    id: `chat-init-${Date.now()}`,
    role: 'assistant',
    content: getInitialGreeting(roleContext.contextType, fullName),
    timestamp: new Date().toISOString()
  };

  dbStore.getData().chatMessages[userId] = [initialMsg];
  dbStore.save();

  res.json({ message: 'Conversation history reset', history: [initialMsg] });
});

// Chat with Assistant (Role-Aware Context + Live Gemini / Fallback Engine)
aiRouter.post('/chat', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const userId = req.user.id;

  // Rate Limiting Guard
  if (!checkRateLimit(userId)) {
    return res.status(429).json({
      error: 'Too Many Requests: Rate limit exceeded (25 requests per minute). Please slow down.'
    });
  }

  if (getActiveBackend() === 'postgres') {
    try {
      const { message } = req.body;
      if (!message || typeof message !== 'string' || !message.trim()) {
        return res.status(400).json({ error: 'Message text is required.' });
      }
      const cleanMessage = message.trim();
      const contextType = req.user.role === 'super_admin'
        ? 'super_admin'
        : req.user.role === 'gym_owner'
          ? 'gym_owner'
          : 'individual_athlete';

      await communicationRepository.appendChatMessage(
        { userId },
        { id: `msg-${Date.now()}-u`, role: 'user', content: cleanMessage }
      );

      const assistantReply = generateDeterministicRoleAdvice(cleanMessage, contextType, {
        promptContext: '',
        roleType: contextType,
        scopedData: {}
      });
      const assistantMsg = await communicationRepository.appendChatMessage(
        { userId },
        { id: `msg-${Date.now()}-a`, role: 'assistant', content: assistantReply }
      );

      return res.json({
        reply: assistantMsg,
        engine: 'deterministic_engine',
        isLiveGemini: false,
        liveGeminiBlocked: true,
        contextType
      });
    } catch (err) {
      return next(err);
    }
  }

  const { message } = req.body;
  if (!message || typeof message !== 'string' || message.trim().length === 0) {
    return res.status(400).json({ error: 'A valid text prompt is required.' });
  }

  const cleanMessage = message.trim();
  if (cleanMessage.length < 2) {
    return res.status(400).json({ error: 'Message is too short. Please provide a clear question.' });
  }
  if (cleanMessage.length > 2000) {
    return res.status(400).json({ error: 'Message exceeds 2,000 character maximum limit.' });
  }

  const profile = dbStore.getUserProfile(userId);
  const roleContext = resolveUserRoleContext(userId);

  if (!dbStore.getData().chatMessages) {
    dbStore.getData().chatMessages = {};
  }
  if (!dbStore.getData().chatMessages[userId]) {
    dbStore.getData().chatMessages[userId] = [];
  }

  // Record user message
  const userMsg: ChatMessage = {
    id: `msg-${Date.now()}-u`,
    role: 'user',
    content: cleanMessage,
    timestamp: new Date().toISOString()
  };
  dbStore.getData().chatMessages[userId].push(userMsg);

  // Construct Role-Specific Isolated Context
  const contextData = buildRoleSpecificContext(userId, profile, roleContext);

  let assistantReply = '';
  let engineUsed: string = 'deterministic_engine';
  let isLiveGemini = false;
  let liveGeminiBlocked = false;

  const apiKey = process.env.GEMINI_API_KEY;

  if (apiKey && apiKey.trim().length > 0) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);

      const geminiPrompt = `System: You are SHADOW HUNTER AI, a certified elite performance coach, sports nutritionist, and fitness enterprise analytics system.
Maintain a high-performance, scientific, encouraging, and professional tone.
CRITICAL MANDATES:
1. Never use RPG, gaming, fantasy, anime, or "Solo Leveling" themes.
2. Provide exercise, athletic, or operational guidance—never clinical medical diagnoses.
3. Keep answers concise with actionable bullet points, clear sets/reps, or structured tables.
4. Strictly respect the security boundary of the caller's role context:
${contextData.promptContext}

User Prompt: ${cleanMessage}`;

      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [{ text: geminiPrompt }]
              }
            ]
          }),
          signal: controller.signal
        }
      );

      clearTimeout(timeoutId);

      if (response.ok) {
        const data: any = await response.json();
        const candidate = data.candidates?.[0]?.content?.parts?.[0]?.text;
        if (candidate && candidate.trim().length > 0) {
          assistantReply = candidate.trim();
          engineUsed = GEMINI_MODEL;
          isLiveGemini = true;
        }
      } else {
        console.warn(`Gemini API returned status ${response.status}, failing over to deterministic engine`);
      }
    } catch (err: any) {
      console.warn('Gemini API call timed out or failed; falling over to deterministic engine:', err?.message);
    }
  }

  // Fallback / Deterministic Engine
  if (!assistantReply) {
    liveGeminiBlocked = !apiKey || apiKey.trim().length === 0;
    assistantReply = generateDeterministicRoleAdvice(cleanMessage, roleContext.contextType, contextData);
    engineUsed = 'deterministic_engine';
  }

  const assistantMsg: ChatMessage = {
    id: `msg-${Date.now()}-a`,
    role: 'assistant',
    content: assistantReply,
    timestamp: new Date().toISOString()
  };

  dbStore.getData().chatMessages[userId].push(assistantMsg);
  dbStore.save();

  res.json({
    reply: assistantMsg,
    engine: engineUsed,
    isLiveGemini,
    liveGeminiBlocked,
    contextType: roleContext.contextType
  });
});

// Build strict multi-tenant & role-scoped context
function buildRoleSpecificContext(
  userId: string,
  profile: any,
  roleContext: ReturnType<typeof resolveUserRoleContext>
): { promptContext: string; roleType: string; scopedData: any } {
  const { contextType } = roleContext;

  if (contextType === 'super_admin') {
    const gyms = dbStore.getData().gyms || [];
    const totalUsers = dbStore.getData().users?.length || 0;
    const totalMembers = dbStore.getData().gymMembers?.length || 0;
    const totalPayments = dbStore.getData().payments?.length || 0;

    const scopedData = {
      totalGyms: gyms.length,
      totalUsers,
      totalMembers,
      totalPayments,
      platformTier: 'Enterprise Multi-Tenant Super Host'
    };

    const promptContext = `
Role: Super Host / Platform Super Administrator
Platform Overview:
- Registered Gym Facilities: ${gyms.length} (${gyms.map(g => g.name).join(', ')})
- Total Platform User Accounts: ${totalUsers}
- Active Managed Gym Members: ${totalMembers}
- Total Transactions Recorded: ${totalPayments}
Instruction: Provide high-level platform oversight, compliance metrics, facility benchmarking, and enterprise SaaS operational advice.`;

    return { promptContext, roleType: 'super_admin', scopedData };
  }

  if (contextType === 'gym_owner') {
    // Strictly isolate to Owner's gym
    const gyms = dbStore.getData().gyms || [];
    const ownerGym = gyms.find(g => g.ownerId === userId || g.id === profile?.gymId) || gyms[0];
    const gymId = ownerGym?.id || 'unassigned';

    const members = (dbStore.getData().gymMembers || []).filter(m => m.gymId === gymId);
    const trainers = (dbStore.getData().gymTrainers || []).filter(t => t.gymId === gymId);
    const invoices = (dbStore.getData().gymInvoices || []).filter(i => i.gymId === gymId);
    const monthlyRevenue = invoices.filter(i => i.status === 'paid').reduce((acc, i) => acc + (Number(i.amount) || 0), 0);

    const scopedData = {
      gymId,
      gymName: ownerGym?.name || 'Authorized Fitness Center',
      memberCount: members.length,
      trainerCount: trainers.length,
      monthlyRevenue
    };

    const promptContext = `
Role: Gym Facility Owner
Gym Scope (STRICTLY ISOLATED TO THIS FACILITY ONLY):
- Facility Name: ${ownerGym?.name || 'Fitness Facility'}
- Facility City: ${ownerGym?.city || 'India'}
- Enrolled Members: ${members.length}
- Certified Staff Trainers: ${trainers.length} (${trainers.map(t => t.name).join(', ') || 'Staff'})
- Paid Gross Invoices: ₹${monthlyRevenue.toLocaleString('en-IN')}
Instruction: Provide facility operational insights, member retention strategies, equipment allocation, and revenue optimization strictly for this facility. NEVER reference or expose other gyms.`;

    return { promptContext, roleType: 'gym_owner', scopedData };
  }

  if (contextType === 'trainer') {
    // Strictly isolate to assigned clients/students only
    const ptSessions = dbStore.getData().ptSessions || [];
    const assignedSessions = ptSessions.filter(s =>
      s.trainerId === userId || (profile?.fullName && s.trainerName === profile.fullName)
    );

    const gymMembers = dbStore.getData().gymMembers || [];
    const assignedMembers = gymMembers.filter(m =>
      m.assignedTrainerId === userId || (profile?.fullName && m.assignedTrainerName === profile.fullName)
    );

    const uniqueClientNames = Array.from(new Set([
      ...assignedSessions.map(s => s.memberName).filter(Boolean),
      ...assignedMembers.map(m => m.userName).filter(Boolean)
    ]));

    const scopedData = {
      trainerName: profile?.fullName || 'Coach',
      assignedClientCount: uniqueClientNames.length,
      assignedClients: uniqueClientNames,
      totalSessionsConducted: assignedSessions.length
    };

    const promptContext = `
Role: Certified Athletic Personal Trainer
Trainer Scope (STRICTLY RESTRICTED TO ASSIGNED CLIENTS):
- Trainer Name: ${profile?.fullName || 'Coach'}
- Total Assigned Students: ${uniqueClientNames.length}
- Assigned Students List: ${uniqueClientNames.join(', ') || 'No active 1-on-1 assignments'}
- Logged Training Sessions: ${assignedSessions.length}
Instruction: Assist with program design, progressive overload, biomechanics, recovery, and hypertrophy strategies strictly for assigned students. NEVER reference or disclose clients of other trainers.`;

    return { promptContext, roleType: 'trainer', scopedData };
  }

  // Individual Athlete / Gym Member Scope
  const measurements = (dbStore.getData().bodyMeasurements || []).filter(m => m.userId === userId);
  const latestMeasurement = measurements[0];
  const workouts = (dbStore.getData().workoutHistory || []).filter(w => w.userId === userId);

  const scopedData = {
    fullName: profile?.fullName || 'Athlete',
    currentWeight: profile?.currentWeight || 80,
    targetWeight: profile?.targetWeight || 75,
    fitnessGoal: profile?.fitnessGoal || 'general_fitness',
    experience: profile?.fitnessExperience || 'intermediate',
    location: profile?.workoutLocation || 'gym',
    availableTime: profile?.availableWorkoutTime || 45,
    dietaryPrefs: profile?.dietaryPreferences || ['Standard balanced'],
    totalWorkoutsLogged: workouts.length,
    latestWaist: latestMeasurement?.waistCm,
    latestChest: latestMeasurement?.chestCm
  };

  const gymAffiliationStr = contextType === 'gym_member' && profile?.gymName
    ? `\n- Gym Facility Membership: ${profile.gymName}`
    : '';

  const promptContext = `
Role: ${contextType === 'gym_member' ? 'Gym Member Athlete' : 'Individual Athlete'}
Personal Biometric Profile:
- Full Name: ${scopedData.fullName}
- Current Weight: ${scopedData.currentWeight} kg
- Target Weight: ${scopedData.targetWeight} kg
- Primary Fitness Goal: ${scopedData.fitnessGoal.replace('_', ' ')}
- Experience Level: ${scopedData.experience}
- Primary Workout Environment: ${scopedData.location}
- Time Budget: ${scopedData.availableTime} minutes / session
- Dietary Strategy: ${scopedData.dietaryPrefs.join(', ')}
- Historical Sessions Logged: ${scopedData.totalWorkoutsLogged}${gymAffiliationStr}
Instruction: Provide scientific, structured workout protocols, macronutrient recommendations, and movement cues tailored strictly to this athlete's goal.`;

  return { promptContext, roleType: contextType, scopedData };
}

// Deterministic Intelligent Fitness & Operational Advice Engine
function generateDeterministicRoleAdvice(
  query: string,
  contextType: string,
  contextData: ReturnType<typeof buildRoleSpecificContext>
): string {
  const q = query.toLowerCase();
  const { scopedData } = contextData;

  // Disclaimer appended when running on deterministic engine
  const disclaimerNote = '\n\n*(Note: Generated via SHADOW HUNTER Deterministic Performance Engine. Live Gemini API key is pending configuration.)*';

  // SUPER ADMIN INQUIRIES
  if (contextType === 'super_admin') {
    if (q.includes('gym') || q.includes('facility') || q.includes('platform') || q.includes('summary')) {
      return `### Platform Super Administrator Summary
**System Telemetry Overview:**
- **Active Gym Facilities**: ${scopedData.totalGyms} facilities registered on the platform.
- **Total User Accounts**: ${scopedData.totalUsers} registered athletes and personnel.
- **Managed Gym Members**: ${scopedData.totalMembers} active gym memberships.
- **Financial Records**: ${scopedData.totalPayments} total transactions logged.

**Operational Recommendations:**
1. **Multi-Tenant Compliance**: Ensure gym isolation rules remain active—no gym owner should access competing facility revenue or rosters.
2. **Platform Entitlements**: Review subscription tier usage; verify gym collab 50% discount codes are validated server-side.
3. **Performance Monitoring**: Verify background task queues and database atomicity are operational before scaling.${disclaimerNote}`;
    }

    return `### Enterprise Administrator Intelligence
**Platform Health & Administrative Context:**
- Currently monitoring **${scopedData.totalGyms} facilities** across the multi-tenant architecture.
- For platform-wide compliance audits, use the administrative audit log inspector to verify zero unauthorized permission escalations.
- Ensure all webhook signatures (WhatsApp HMAC SHA256 and Razorpay signatures) are strictly validated server-side.${disclaimerNote}`;
  }

  // GYM OWNER INQUIRIES
  if (contextType === 'gym_owner') {
    if (q.includes('retention') || q.includes('member') || q.includes('churn')) {
      return `### Facility Member Retention & Engagement Blueprint
**Facility Context for ${scopedData.gymName} (${scopedData.memberCount} Enrolled Members):**

1. **First 30-Day Onboarding**: Implement structured biometrics check-ins (Day 1, Day 14, Day 30) using the built-in Body Circumference Tracking tool to demonstrate tangible progress.
2. **Attendance Drop-off Automation**: Set automated notifications for members who have zero check-ins over a 7-day period to re-engage them before membership lapses.
3. **Trainer Accountability**: Leverage your **${scopedData.trainerCount} certified trainers** to conduct 15-minute goal realignment check-ins with intermediate and beginner members.
4. **Community Challenges**: Launch monthly in-gym missions (e.g., 20 workouts in 30 days) with gym merchandise or subscription discounts as rewards.${disclaimerNote}`;
    }

    if (q.includes('revenue') || q.includes('finance') || q.includes('money') || q.includes('growth')) {
      return `### Facility Commercial & Revenue Optimization
**Financial Health for ${scopedData.gymName}:**
- **Recorded Paid Invoices**: ₹${scopedData.monthlyRevenue.toLocaleString('en-IN')}
- **Active Enrolled Roster**: ${scopedData.memberCount} members across ${scopedData.trainerCount} trainers.

**Revenue Amplifiers:**
1. **Tiered PT Packages**: Introduce 12-session and 24-session personal training packages with progressive periodization.
2. **Add-on Services**: Bundle premium nutrition macro consultations with standard facility access.
3. **Annual Upgrades**: Offer an incentive (e.g., 2 months complimentary) to transition monthly recurring members to annual commitments.${disclaimerNote}`;
    }

    return `### Facility Management Copilot — ${scopedData.gymName}
**Current Operational Status:**
- **Facility Members**: ${scopedData.memberCount} athletes enrolled
- **Training Staff**: ${scopedData.trainerCount} trainers on active duty
- **Revenue Monitored**: ₹${scopedData.monthlyRevenue.toLocaleString('en-IN')}

Ask me about equipment lifecycle management, peak hour floor distribution, personal training packages, or member retention campaigns.${disclaimerNote}`;
  }

  // TRAINER INQUIRIES
  if (contextType === 'trainer') {
    if (q.includes('student') || q.includes('client') || q.includes('plan') || q.includes('program')) {
      return `### Client Athletic Programming Blueprint
**Trainer Context for Coach ${scopedData.trainerName}:**
- **Assigned Active Students**: ${scopedData.assignedClientCount} (${scopedData.assignedClients.join(', ') || 'Current Roster'})
- **Total Conducted Sessions**: ${scopedData.totalSessionsConducted}

**Periodization Strategy for Assigned Clients:**
1. **Compound Foundation**: Anchor workouts around compound movement patterns (Squat, Hinge, Horizontal/Vertical Push & Pull).
2. **Volume Regulation**: Keep weekly working sets between 12-18 sets per muscle group per student.
3. **Progressive Overload Tracking**: Ensure load weights and actual completed reps are recorded per set in the Workout Player to calculate accurate session volume (${'kg'}).
4. **Safety & Form**: Screen for anterior shoulder tilt during bench presses and pelvic tilt during heavy deadlifts.${disclaimerNote}`;
    }

    return `### Athletic Trainer Guidance — Coach ${scopedData.trainerName}
**Assigned Roster Overview:**
- You are actively managing **${scopedData.assignedClientCount} assigned athletes**: ${scopedData.assignedClients.join(', ') || 'No active 1-on-1 students'}.
- All client programming is strictly isolated to your assigned roster.

How can I help you program for your clients' hypertrophy, strength, or recovery goals today?${disclaimerNote}`;
  }

  // ATHLETE / GYM MEMBER INQUIRIES
  if (q.includes('protein') || q.includes('macro') || q.includes('diet') || q.includes('eat') || q.includes('food')) {
    const targetProtein = Math.round((scopedData.currentWeight || 75) * 2.0);
    const targetCalories = Math.round((scopedData.currentWeight || 75) * 28);

    return `### Calibrated Nutrition & Macro Strategy
**Personalized for ${scopedData.fullName} (${scopedData.currentWeight} kg &bull; ${(scopedData.fitnessGoal || 'Fitness').replace('_', ' ')}):**

- **Target Daily Calories**: Approximately **${targetCalories} kcal** based on your baseline metabolic rate and training activity.
- **Target Protein**: Approximately **${targetProtein}g daily** (2.0g per kg of bodyweight) to maximize muscle protein synthesis and tissue recovery.
- **Macronutrient Split**:
  - **Protein**: 30% (${targetProtein}g) — Chicken breast, whey isolate, eggs, Greek yogurt, paneer, tofu.
  - **Carbohydrates**: 45% (~${Math.round((targetCalories * 0.45) / 4)}g) — Oats, basmati rice, sweet potatoes, whole grain rotis.
  - **Healthy Fats**: 25% (~${Math.round((targetCalories * 0.25) / 9)}g) — Olive oil, almonds, walnuts, omega-3 sources.
- **Hydration**: Consume 3.0 to 3.5 Liters of water daily to maintain electrolyte equilibrium.${disclaimerNote}`;
  }

  if (q.includes('chest') || q.includes('bench') || q.includes('push') || q.includes('arm') || q.includes('workout')) {
    return `### Progressive Hypertrophy Routine
**Calibrated for ${scopedData.fullName} (${scopedData.availableTime} min / session &bull; ${scopedData.experience} level):**

1. **Barbell Flat Bench Press**: 4 sets x 6-8 reps (2-second controlled lowering, pause on chest, explosive drive).
2. **Incline Dumbbell Press (30°)**: 3 sets x 8-10 reps (Maximizes upper clavicular pectoral recruitment).
3. **Parallel Bar Dips / Cable Flyes**: 3 sets x 12-15 reps (Peak squeeze contraction at midline).
4. **Overhead Tricep Extension**: 3 sets x 12 reps (Focus on long-head tricep stretch).

**Progression Rule**: When you hit the top rep target on all sets with clean form, increase load by 1.25–2.5 kg next session.${disclaimerNote}`;
  }

  if (q.includes('squat') || q.includes('leg') || q.includes('quad')) {
    return `### Lower Body Compound Architecture
**Calibrated for ${scopedData.fullName}:**

1. **Barbell Back Squat**: 4 sets x 6-8 reps (Brace core with Valsalva maneuver, break at hips and knees simultaneously).
2. **Romanian Deadlift (RDL)**: 3 sets x 8-10 reps (Deep hamstring hinge, maintain flat spine, bar close to shins).
3. **Bulgarian Split Squats**: 3 sets x 10-12 reps per leg (Unilateral quad and glute stabilizer development).
4. **Standing Calf Raises**: 3 sets x 15 reps (2-second pause at maximum stretch).${disclaimerNote}`;
  }

  if (q.includes('lose weight') || q.includes('fat') || q.includes('cut') || q.includes('deficit')) {
    return `### Scientific Fat Loss & Recomposition Protocol
**Target: Weight Loss (${scopedData.currentWeight} kg → ${scopedData.targetWeight} kg):**

1. **Moderate Caloric Deficit**: Maintain a 350-500 kcal deficit below your TDEE (~${Math.max(1500, Math.round((scopedData.currentWeight || 75) * 28 - 450))} kcal daily).
2. **Preserve Lean Mass**: Keep protein elevated at 2.0–2.2g/kg (${Math.round((scopedData.currentWeight || 75) * 2.1)}g) to prevent muscle catabolism during deficit.
3. **Resistance Priority**: Train heavy compound movements 3-4 days per week to signal your body to retain muscle tissue.
4. **Daily Step Volume**: Target 8,000–10,000 daily steps for steady non-exercise activity thermogenesis (NEAT).${disclaimerNote}`;
  }

  return `### Strategic Performance Analysis
**Calibrated for ${scopedData.fullName} (${(scopedData.fitnessGoal || 'General Fitness').replace('_', ' ')}):**

- **Time-Efficient Structure**: Within your **${scopedData.availableTime} minute session window**, prioritize 3-4 multi-joint compound exercises before isolation drills.
- **Progressive Overload Rule**: Track every set in the Workout Player. Aim to either add one rep, increase load by 1 kg, or improve control each week.
- **Recovery Optimization**: Muscle protein synthesis and central nervous system recovery peak during slow-wave sleep. Ensure 7.5 to 8.5 hours nightly.

What specific exercise, split, or nutrition question would you like to explore today?${disclaimerNote}`;
}
