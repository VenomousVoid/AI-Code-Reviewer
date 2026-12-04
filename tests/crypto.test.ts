import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret } from '../server/infra/crypto.ts';

describe('AES-256-GCM encryption', () => {
  const masterKey = crypto.randomBytes(32).toString('base64');
  const context = { userId: 'user_123', keyVersion: 1, purpose: 'gemini_key' };

  it('round-trips plaintext through encryptSecret and decryptSecret', () => {
    const secret = 'AIzaSyDummyTestKeyValue1234567890';
    const encrypted = encryptSecret(secret, context, masterKey);

    expect(encrypted.ciphertext).not.toBe(secret);
    expect(Buffer.from(encrypted.iv, 'base64')).toHaveLength(12);
    expect(Buffer.from(encrypted.authTag, 'base64')).toHaveLength(16);

    const decrypted = decryptSecret(encrypted, context, masterKey);
    expect(decrypted).toBe(secret);
  });

  it('produces unique IVs for repeated encryptions of the same secret', () => {
    const secret = 'AIzaSyDummyTestKeyValue1234567890';
    const first = encryptSecret(secret, context, masterKey);
    const second = encryptSecret(secret, context, masterKey);

    expect(first.iv).not.toBe(second.iv);
    expect(first.ciphertext).not.toBe(second.ciphertext);
  });

  it('rejects tampered ciphertext, authTag, IV, or AAD context', () => {
    const secret = 'AIzaSyDummyTestKeyValue1234567890';
    const encrypted = encryptSecret(secret, context, masterKey);

    const badCiphertextBuf = Buffer.from(encrypted.ciphertext, 'base64');
    badCiphertextBuf[0] ^= 0xff;
    expect(() =>
      decryptSecret(
        { ...encrypted, ciphertext: badCiphertextBuf.toString('base64') },
        context,
        masterKey,
      ),
    ).toThrow();

    const badTagBuf = Buffer.from(encrypted.authTag, 'base64');
    badTagBuf[0] ^= 0xff;
    expect(() =>
      decryptSecret(
        { ...encrypted, authTag: badTagBuf.toString('base64') },
        context,
        masterKey,
      ),
    ).toThrow();

    const badIvBuf = Buffer.from(encrypted.iv, 'base64');
    badIvBuf[0] ^= 0xff;
    expect(() =>
      decryptSecret(
        { ...encrypted, iv: badIvBuf.toString('base64') },
        context,
        masterKey,
      ),
    ).toThrow();

    expect(() =>
      decryptSecret(encrypted, { ...context, userId: 'user_other' }, masterKey),
    ).toThrow();

    expect(() =>
      decryptSecret(encrypted, { ...context, keyVersion: 2 }, masterKey),
    ).toThrow();
  });
});
