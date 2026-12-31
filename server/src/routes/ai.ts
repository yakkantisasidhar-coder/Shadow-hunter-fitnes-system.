import { Router, Response, NextFunction } from 'express';
import { dbStore } from '../db/store.js';
import { getActiveBackend } from '../db/pg.js';
import { communicationRepository, userProfileRepository } from '../db/repositories/index.js';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import { ChatMessage, UserRole } from '../types.js';

export const aiRouter = Router();

const GEMINI_MODEL = process.env.GEMINI_MODEL?.trim() || 'gemini-2.0-flash';
const GEMINI_VISION_MODEL = process.env.GEMINI_VISION_MODEL?.trim() || GEMINI_MODEL;
const GEMINI_IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL?.trim() || 'imagen-3.0-generate-002';

// Per-user sliding rate limiter (25 chat requests / min, 6 image generations / min)
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();
const imgRateLimitMap = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const MAX_CHAT_PER_WINDOW = 25;
const MAX_IMAGE_GEN_PER_WINDOW = 6;

const ALLOWED_VISION_MIME = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,(.+)$/i;
const MAX_VISION_BASE64_LEN = 7 * 1024 * 1024; // ~5.25MB decoded

function checkLimit(map: Map<string, { count: number; resetAt: number }>, userId: string, max: number): boolean {
  const now = Date.now();
  const record = map.get(userId);
  if (!record || now > record.resetAt) {
    map.set(userId, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (record.count >= max) return false;
  record.count += 1;
  return true;
}

function hasValidMagicBytes(mime: string, buf: Buffer): boolean {
  if (buf.length < 4) return false;
  const m = mime.toLowerCase();
  if (m === 'image/png') {
    return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (m === 'image/jpeg' || m === 'image/jpg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (m === 'image/gif') {
    const hdr = buf.subarray(0, 6).toString('ascii');
    return hdr === 'GIF87a' || hdr === 'GIF89a';
  }
  if (m === 'image/webp') {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

function parseVisionImage(raw: unknown): { ok: true; mimeType: string; data: string } | { ok: false; error: string } {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, error: 'Invalid image attachment.' };
  }
  const trimmed = raw.trim();
  if (trimmed.length > MAX_VISION_BASE64_LEN) {
    return { ok: false, error: 'Image attachment exceeds maximum allowed size (~5MB).' };
  }
  const match = trimmed.match(ALLOWED_VISION_MIME);
  if (!match) {
    return { ok: false, error: 'Unsupported image format for AI analysis. Allowed: PNG, JPEG, WebP, GIF.' };
  }
  const rawMime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  const base64Data = match[2];
  const sample = Buffer.from(base64Data.slice(0, 64), 'base64');
  if (!hasValidMagicBytes(rawMime, sample)) {
    return { ok: false, error: 'Invalid image content. Please upload a real image file.' };
  }
  return { ok: true, mimeType: rawMime, data: base64Data };
}

function getContextTypeForRole(role: string, isTrainer = false): 'super_admin' | 'gym_owner' | 'trainer' | 'gym_member' | 'athlete' {
  if (role === 'super_admin') return 'super_admin';
  if (role === 'gym_owner') return 'gym_owner';
  if (isTrainer) return 'trainer';
  if (role === 'gym_member') return 'gym_member';
  return 'athlete';
}

function resolveUserRoleContext(userId: string) {
  const user = dbStore.getData().users.find((u) => u.id === userId);
  const profile = dbStore.getUserProfile(userId);
  const role: UserRole = user?.role || profile?.role || 'individual';
  const isTrainer = Boolean(
    profile?.subRoles?.includes('trainer') ||
      (dbStore.getData().gymTrainers || []).some((t) => t.userId === userId)
  );
  const contextType = getContextTypeForRole(role, isTrainer);
  return {
    role,
    isTrainer,
    isGymOwner: role === 'gym_owner',
    isSuperAdmin: role === 'super_admin',
    isGymMember: role === 'gym_member',
    contextType
  };
}

function getInitialGreeting(contextType: string, fullName: string): string {
  switch (contextType) {
    case 'super_admin':
      return `Hello ${fullName}. I am SHADOW HUNTER AI — your platform assistant for analytics, security, technology, and general questions. You can chat normally, attach images for analysis, or switch to Image Gen to create artwork.`;
    case 'gym_owner':
      return `Welcome ${fullName}! Ask me anything — gym operations, member retention, marketing ideas, coding, science, business, or everyday questions. You can also upload photos for analysis or generate promotional gym posters.`;
    case 'trainer':
      return `Welcome Coach ${fullName}! I can help with workout programming, exercise form analysis from uploaded photos, nutrition education, and general questions across any topic.`;
    default:
      return `Welcome ${fullName}! Ask me anything — fitness, nutrition, workout form (upload a photo!), science, coding, business, career, or everyday questions. Switch to Image Gen anytime to create custom artwork.`;
  }
}

function buildSystemInstruction(contextType: string, userContextSummary: string): string {
  return `You are SHADOW HUNTER AI, an intelligent, versatile, conversational AI assistant integrated inside the SHADOW HUNTER FITNESS SYSTEM.

CAPABILITIES & BEHAVIOR:
- Answer general knowledge and everyday questions accurately across ALL domains: science, technology, programming, math, education, business, career, writing, fitness, nutrition, workout planning, and gym management.
- Do NOT restrict yourself to fitness-only topics.
- Maintain full conversational context across follow-up turns.
- When an image is attached, analyze its actual visual content thoroughly and honestly.
- Use clear, structured Markdown formatting (short paragraphs, bullet points, code blocks when helpful).
- For medical, legal, or financial questions, provide helpful educational information with a brief note to consult a qualified professional for high-impact decisions.
- Never fabricate statistics or claim access to private records you were not given.
- Respect multi-tenant security: only discuss the caller's authorized scope below.

CALLER CONTEXT:
Role Context: ${contextType}
${userContextSummary}`.trim();
}

interface GeminiTurn {
  role: 'user' | 'model';
  parts: Array<{ text: string } | { inline_data: { mime_type: string; data: string } }>;
}

async function callGeminiChat(params: {
  apiKey: string;
  model: string;
  systemInstruction: string;
  turns: GeminiTurn[];
  timeoutMs?: number;
}): Promise<{ ok: true; text: string } | { ok: false; status: number; error: string }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), params.timeoutMs ?? 25000);

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.model)}:generateContent?key=${encodeURIComponent(params.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: params.systemInstruction }] },
          contents: params.turns,
          generationConfig: {
            temperature: 0.7,
            maxOutputTokens: 2048
          }
        }),
        signal: controller.signal
      }
    );

    if (!response.ok) {
      const errBody: any = await response.json().catch(() => ({}));
      const msg = errBody?.error?.message || `AI provider returned HTTP ${response.status}.`;
      return { ok: false, status: response.status, error: msg };
    }

    const data: any = await response.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const text = parts
      .map((p: any) => (typeof p?.text === 'string' ? p.text : ''))
      .join('')
      .trim();

    if (!text) {
      const blockReason = data?.promptFeedback?.blockReason || data?.candidates?.[0]?.finishReason;
      return {
        ok: false,
        status: 502,
        error: blockReason
          ? `AI response was blocked or empty (${blockReason}).`
          : 'AI provider returned an empty response.'
      };
    }

    return { ok: true, text };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return { ok: false, status: 504, error: 'AI response timed out. Please try again.' };
    }
    return { ok: false, status: 502, error: err?.message || 'Unable to reach AI provider.' };
  } finally {
    clearTimeout(timeoutId);
  }
}

// 1. AI Engine Status Endpoint
aiRouter.get('/status', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  const hasApiKey = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0);
  const roleContext =
    getActiveBackend() === 'postgres'
      ? { role: req.user.role, contextType: getContextTypeForRole(req.user.role) }
      : resolveUserRoleContext(req.user.id);

  res.json({
    configured: hasApiKey,
    visionSupported: hasApiKey,
    imageGenConfigured: hasApiKey,
    model: GEMINI_MODEL,
    visionModel: GEMINI_VISION_MODEL,
    imageModel: GEMINI_IMAGE_MODEL,
    engine: hasApiKey ? GEMINI_MODEL : 'unconfigured',
    liveGeminiBlocked: !hasApiKey,
    status: hasApiKey ? 'OPERATIONAL' : 'NOT CONFIGURED (GEMINI_API_KEY required on server)',
    userRole: roleContext.role,
    contextType: roleContext.contextType,
    rateLimitRemaining: MAX_CHAT_PER_WINDOW
  });
});

// 2. Get Conversation History
aiRouter.get('/history', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const userId = req.user.id;

  if (getActiveBackend() === 'postgres') {
    try {
      const [rows, profile] = await Promise.all([
        communicationRepository.listOwnChatMessages({ userId }),
        userProfileRepository.getOwnProfile({ userId }).catch(() => null)
      ]);
      const fullName = profile?.fullName || 'Athlete';
      const isTrainer = Boolean(profile?.subRoles?.includes('trainer'));
      const contextType = getContextTypeForRole(req.user.role, isTrainer);
      const history =
        rows.length > 0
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
  if (!dbStore.getData().chatMessages) dbStore.getData().chatMessages = {};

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

// 3. Clear / New Conversation History
aiRouter.delete('/history', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const userId = req.user.id;

  if (getActiveBackend() === 'postgres') {
    try {
      await communicationRepository.clearOwnChatHistory({ userId });
      const profile = await userProfileRepository.getOwnProfile({ userId }).catch(() => null);
      const fullName = profile?.fullName || 'Athlete';
      const isTrainer = Boolean(profile?.subRoles?.includes('trainer'));
      const contextType = getContextTypeForRole(req.user.role, isTrainer);
      const initialMsg = {
        id: `chat-init-${Date.now()}`,
        role: 'assistant',
        content: getInitialGreeting(contextType, fullName),
        timestamp: new Date().toISOString()
      };
      return res.json({ message: 'Conversation reset', history: [initialMsg] });
    } catch (err) {
      return next(err);
    }
  }

  const profile = dbStore.getUserProfile(userId);
  const fullName = profile?.fullName || 'Athlete';
  const roleContext = resolveUserRoleContext(userId);
  if (!dbStore.getData().chatMessages) dbStore.getData().chatMessages = {};

  const initialMsg: ChatMessage = {
    id: `chat-init-${Date.now()}`,
    role: 'assistant',
    content: getInitialGreeting(roleContext.contextType, fullName),
    timestamp: new Date().toISOString()
  };
  dbStore.getData().chatMessages[userId] = [initialMsg];
  dbStore.save();
  res.json({ message: 'Conversation reset', history: [initialMsg] });
});

// 4. Multi-Turn Conversational Chat + Image Vision (Live Gemini on BOTH PG and JSON modes)
aiRouter.post('/chat', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const userId = req.user.id;

  if (!checkLimit(rateLimitMap, userId, MAX_CHAT_PER_WINDOW)) {
    return res.status(429).json({
      error: 'Rate limit exceeded (25 messages per minute). Please wait a moment and try again.'
    });
  }

  const rawMessage = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  const rawImage = req.body?.imageData;
  const hasImage = typeof rawImage === 'string' && rawImage.trim().length > 0;

  if (!rawMessage && !hasImage) {
    return res.status(400).json({ error: 'Please enter a message or attach an image.' });
  }
  if (rawMessage.length > 4000) {
    return res.status(400).json({ error: 'Message exceeds the 4,000 character limit.' });
  }

  let parsedImage: { mimeType: string; data: string } | null = null;
  if (hasImage) {
    const imgCheck = parseVisionImage(rawImage);
    if (!imgCheck.ok) {
      return res.status(400).json({ error: imgCheck.error });
    }
    parsedImage = { mimeType: imgCheck.mimeType, data: imgCheck.data };
  }

  const cleanMessage = rawMessage || 'Please analyze this image in detail.';
  const apiKey = process.env.GEMINI_API_KEY?.trim() || '';

  // Build authorized, isolated caller context + prior conversation turns
  let contextType: string = getContextTypeForRole(req.user.role);
  let contextSummary = '';
  let priorTurns: GeminiTurn[] = [];

  if (getActiveBackend() === 'postgres') {
    try {
      const [profile, recentRows] = await Promise.all([
        userProfileRepository.getOwnProfile({ userId }).catch(() => null),
        communicationRepository.listOwnChatMessages({ userId }).catch(() => [])
      ]);
      const isTrainer = Boolean(profile?.subRoles?.includes('trainer'));
      contextType = getContextTypeForRole(req.user.role, isTrainer);
      contextSummary = [
        `Name: ${profile?.fullName || 'User'}`,
        profile?.gymName ? `Authorized Gym: ${profile.gymName}` : null,
        profile?.subscriptionTier ? `Plan: ${profile.subscriptionTier}` : null
      ]
        .filter(Boolean)
        .join('\n');

      priorTurns = recentRows
        .filter((m: any) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
        .slice(-16)
        .map((m: any) => ({
          role: m.role === 'user' ? 'user' : 'model',
          parts: [{ text: m.content }]
        }));
    } catch (err) {
      return next(err);
    }
  } else {
    const profile = dbStore.getUserProfile(userId);
    const roleCtx = resolveUserRoleContext(userId);
    contextType = roleCtx.contextType;
    contextSummary = buildJsonRoleSummary(userId, profile, roleCtx);

    const existing = dbStore.getData().chatMessages?.[userId] || [];
    priorTurns = existing
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content?.trim())
      .slice(-16)
      .map((m) => ({
        role: m.role === 'user' ? 'user' : 'model',
        parts: [{ text: m.content }]
      }));
  }

  // Honest failure when Gemini API key is missing — never fake AI responses
  if (!apiKey) {
    return res.status(503).json({
      error:
        'Live AI is not configured on this server yet. Please set GEMINI_API_KEY in the backend environment variables (Render) to enable conversational chat, image understanding, and image generation.',
      configured: false,
      liveGeminiBlocked: true
    });
  }

  const userParts: GeminiTurn['parts'] = [{ text: cleanMessage }];
  if (parsedImage) {
    userParts.push({
      inline_data: {
        mime_type: parsedImage.mimeType,
        data: parsedImage.data
      }
    });
  }

  const modelToUse = parsedImage ? GEMINI_VISION_MODEL : GEMINI_MODEL;
  const geminiResult = await callGeminiChat({
    apiKey,
    model: modelToUse,
    systemInstruction: buildSystemInstruction(contextType, contextSummary),
    turns: [...priorTurns, { role: 'user', parts: userParts }]
  });

  if (!geminiResult.ok) {
    const httpStatus = geminiResult.status === 429 ? 429 : geminiResult.status === 504 ? 504 : 502;
    return res.status(httpStatus).json({
      error: `AI request failed: ${geminiResult.error}`,
      engine: modelToUse,
      isLiveGemini: false
    });
  }

  const userRecordText = parsedImage ? `${cleanMessage}\n[Attached image]` : cleanMessage;
  const timestamp = new Date().toISOString();

  if (getActiveBackend() === 'postgres') {
    try {
      await communicationRepository.appendChatMessage(
        { userId },
        { id: `msg-${Date.now()}-u`, role: 'user', content: userRecordText }
      );
      const assistantMsg = await communicationRepository.appendChatMessage(
        { userId },
        { id: `msg-${Date.now() + 1}-a`, role: 'assistant', content: geminiResult.text }
      );
      return res.json({
        reply: assistantMsg,
        engine: modelToUse,
        isLiveGemini: true,
        liveGeminiBlocked: false,
        visionUsed: Boolean(parsedImage),
        contextType
      });
    } catch (err) {
      return next(err);
    }
  }

  if (!dbStore.getData().chatMessages) dbStore.getData().chatMessages = {};
  if (!dbStore.getData().chatMessages[userId]) dbStore.getData().chatMessages[userId] = [];

  dbStore.getData().chatMessages[userId].push({
    id: `msg-${Date.now()}-u`,
    role: 'user',
    content: userRecordText,
    timestamp
  });
  const assistantMsg: ChatMessage = {
    id: `msg-${Date.now() + 1}-a`,
    role: 'assistant',
    content: geminiResult.text,
    timestamp: new Date().toISOString()
  };
  dbStore.getData().chatMessages[userId].push(assistantMsg);
  dbStore.save();

  return res.json({
    reply: assistantMsg,
    engine: modelToUse,
    isLiveGemini: true,
    liveGeminiBlocked: false,
    visionUsed: Boolean(parsedImage),
    contextType
  });
});

// 5. Real Text-to-Image Generation (fails closed — never returns stock/mock images)
aiRouter.post('/generate-image', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const userId = req.user.id;

  if (!checkLimit(imgRateLimitMap, userId, MAX_IMAGE_GEN_PER_WINDOW)) {
    return res.status(429).json({
      error: 'Image generation rate limit exceeded (6 images per minute). Please wait briefly.'
    });
  }

  const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
  if (!prompt || prompt.length < 3) {
    return res.status(400).json({ error: 'Please provide a clear image prompt (at least 3 characters).' });
  }
  if (prompt.length > 1000) {
    return res.status(400).json({ error: 'Image prompt exceeds 1,000 characters.' });
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim() || '';
  if (!apiKey) {
    return res.status(503).json({
      error:
        'AI image generation is not configured on this server yet. Please set GEMINI_API_KEY (with Imagen access enabled) in your backend environment variables.'
    });
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 35000);
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_IMAGE_MODEL)}:predict?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instances: [{ prompt }],
          parameters: { sampleCount: 1 }
        }),
        signal: controller.signal
      }
    );

    if (!response.ok) {
      const errBody: any = await response.json().catch(() => ({}));
      const msg =
        errBody?.error?.message ||
        `Image generation provider returned HTTP ${response.status}. Verify GEMINI_IMAGE_MODEL and billing access.`;
      return res.status(response.status === 429 ? 429 : 502).json({ error: msg });
    }

    const data: any = await response.json();
    const prediction = data?.predictions?.[0];
    const b64 = prediction?.bytesBase64Encoded;
    const mime = prediction?.mimeType || 'image/png';
    if (!b64) {
      return res.status(502).json({ error: 'Image generation provider returned no image data.' });
    }

    return res.json({
      imageUrl: `data:${mime};base64,${b64}`,
      model: GEMINI_IMAGE_MODEL,
      prompt
    });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return res.status(504).json({ error: 'Image generation timed out. Please try a simpler prompt.' });
    }
    return res.status(502).json({ error: err?.message || 'Unable to reach image generation provider.' });
  } finally {
    clearTimeout(timeoutId);
  }
});

// Strict multi-tenant JSON context summary (no cross-gym || gyms[0] fallback!)
function buildJsonRoleSummary(
  userId: string,
  profile: any,
  roleCtx: ReturnType<typeof resolveUserRoleContext>
): string {
  if (roleCtx.contextType === 'super_admin') {
    const gyms = dbStore.getData().gyms || [];
    const totalUsers = dbStore.getData().users?.length || 0;
    return `Super Admin | Gyms: ${gyms.length} | Users: ${totalUsers}`;
  }
  if (roleCtx.contextType === 'gym_owner') {
    const gyms = dbStore.getData().gyms || [];
    const ownerGym = gyms.find((g) => g.ownerId === userId || g.id === profile?.gymId);
    if (!ownerGym) return `Gym Owner: ${profile?.fullName || 'Owner'} | No gym assigned`;
    const members = (dbStore.getData().gymMembers || []).filter((m) => m.gymId === ownerGym.id);
    const trainers = (dbStore.getData().gymTrainers || []).filter((t) => t.gymId === ownerGym.id && t.isActive !== false);
    return `Gym Owner | Facility: ${ownerGym.name} (${ownerGym.city || 'India'}) | Members: ${members.length} | Trainers: ${trainers.length}`;
  }
  if (roleCtx.contextType === 'trainer') {
    return `Trainer: ${profile?.fullName || 'Coach'}`;
  }
  return [
    `Name: ${profile?.fullName || 'Athlete'}`,
    profile?.fitnessGoal ? `Goal: ${profile.fitnessGoal}` : null,
    profile?.currentWeight ? `Current Weight: ${profile.currentWeight} kg` : null,
    profile?.targetWeight ? `Target Weight: ${profile.targetWeight} kg` : null,
    profile?.gymName ? `Gym: ${profile.gymName}` : null
  ]
    .filter(Boolean)
    .join(' | ');
}
