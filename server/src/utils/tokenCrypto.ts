// server/src/utils/tokenCrypto.ts
// Authenticated AES-256-GCM encryption/decryption for sensitive integration tokens (e.g. WhatsApp access tokens).
// Format: v1:<iv_base64url>:<authTag_base64url>:<ciphertext_base64url>
// Never uses Base64-only encoding and never logs plaintext tokens or keys.

import crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const VERSION_PREFIX = 'v1';

function resolveKeyBuffer(explicitKey?: string): Buffer {
  const raw =
    explicitKey?.trim() ||
    process.env.WA_TOKEN_ENCRYPTION_KEY?.trim() ||
    process.env.TOKEN_ENCRYPTION_KEY?.trim();

  if (!raw) {
    throw new Error(
      'Token encryption key not configured. Set WA_TOKEN_ENCRYPTION_KEY (32-byte hex or passphrase).'
    );
  }

  // If 64 hex characters, decode directly as 32-byte key
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }

  // Otherwise derive a fixed 32-byte key via SHA-256
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

export function encryptToken(plaintext: string, explicitKey?: string): string {
  const trimmed = plaintext.trim();
  if (!trimmed) {
    throw new Error('Cannot encrypt an empty token.');
  }

  const key = resolveKeyBuffer(explicitKey);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    VERSION_PREFIX,
    iv.toString('base64url'),
    authTag.toString('base64url'),
    encrypted.toString('base64url')
  ].join(':');
}

export function decryptToken(payload: string, explicitKey?: string): string {
  if (!payload || typeof payload !== 'string') {
    throw new Error('Encrypted token payload is required.');
  }

  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION_PREFIX) {
    throw new Error('Invalid encrypted token format (expected AES-256-GCM v1 envelope).');
  }

  const [, ivB64, tagB64, cipherB64] = parts;
  const key = resolveKeyBuffer(explicitKey);
  const iv = Buffer.from(ivB64, 'base64url');
  const authTag = Buffer.from(tagB64, 'base64url');
  const ciphertext = Buffer.from(cipherB64, 'base64url');

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

export function isEncryptedTokenEnvelope(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(`${VERSION_PREFIX}:`) && value.split(':').length === 4;
}
