import { describe, expect, it } from 'vitest';
import {
  generateOpaqueToken,
  hashPassword,
  hashToken,
  verifyPassword
} from '../src/modules/auth/crypto.js';

describe('auth crypto', () => {
  it('hashes and verifies passwords with Argon2id', async () => {
    const hash = await hashPassword('CorrectHorseBattery99!');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(hash, 'CorrectHorseBattery99!')).toBe(true);
    expect(await verifyPassword(hash, 'WrongPassword123!')).toBe(false);
  });

  it('generates opaque bearer tokens and SHA-256 hex hashes', () => {
    const first = generateOpaqueToken();
    const second = generateOpaqueToken();

    expect(first.rawToken).not.toBe(second.rawToken);
    expect(first.rawToken).not.toBe(first.tokenHash);
    expect(first.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(hashToken(first.rawToken)).toBe(first.tokenHash);
  });
});
