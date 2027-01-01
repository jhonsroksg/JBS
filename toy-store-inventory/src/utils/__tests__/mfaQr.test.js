import test from 'node:test';
import assert from 'node:assert/strict';
import { localMfaQr } from '../mfaQr.js';

test('El QR de MFA solo acepta imágenes incrustadas', () => {
  for (const uri of ['data:image/svg+xml;utf-8,%3Csvg%3E', 'data:image/png;base64,AA==']) {
    assert.equal(localMfaQr(uri), uri);
  }
  for (const uri of [undefined, null, '', 'otpauth://totp/test', 'https://example.invalid/qr', '//example.invalid', 'data:text/html,test']) {
    assert.equal(localMfaQr(uri), null);
  }
});
