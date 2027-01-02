import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CART_EXPIRATION_MS,
  buildStoredCartPayload,
  parseStoredCartPayload,
  formatHnlCurrency,
  generateCheckoutIdempotencyKey,
  buildCartSignature
} from '../cartCalculations.js';

describe('Misión 20 — Carrito local con caducidad, idempotencia y reconciliación HNL', () => {
  it('buildStoredCartPayload guarda versión 2 con caducidad y sin datos personales', () => {
    const now = 1_800_000_000_000;
    const payload = buildStoredCartPayload([
      {
        id: 'prod-1',
        product: { id: 'prod-1', name: 'Sonajero QA', sellingPrice: 250, discountPrice: 200, stock: 5, sku: 'QA-1' },
        quantity: 2,
        customerEmail: 'no-debe-guardarse@example.test',
        customerPhone: '99990000'
      }
    ], now);

    assert.equal(payload.version, 2);
    assert.equal(payload.updatedAt, now);
    assert.equal(payload.expiresAt, now + CART_EXPIRATION_MS);
    assert.equal(payload.items.length, 1);
    assert.equal('customerEmail' in payload.items[0], false);
    assert.equal('customerPhone' in payload.items[0], false);
  });

  it('parseStoredCartPayload expira automáticamente carritos vencidos y recupera vigentes', () => {
    const now = 1_800_000_000_000;
    const payload = buildStoredCartPayload([
      { id: 'prod-1', product: { id: 'prod-1', name: 'Sonajero QA', sellingPrice: 250, stock: 3 }, quantity: 1 }
    ], now, 1000);

    const active = parseStoredCartPayload(payload, now + 500);
    assert.equal(active.expired, false);
    assert.equal(active.isRecovered, true);
    assert.equal(active.items.length, 1);

    const expired = parseStoredCartPayload(payload, now + 1001);
    assert.equal(expired.expired, true);
    assert.equal(expired.isRecovered, false);
    assert.deepEqual(expired.items, []);
  });

  it('formatHnlCurrency formatea importes en Lempiras sin usar código ISO inválido LPS', () => {
    assert.equal(formatHnlCurrency(500), 'L. 500.00');
    assert.equal(formatHnlCurrency(1250.5), 'L. 1,250.50');
    assert.equal(formatHnlCurrency(null), 'L. 0.00');
  });

  it('generateCheckoutIdempotencyKey y buildCartSignature distinguen reintentos del mismo carrito', () => {
    const k1 = generateCheckoutIdempotencyKey();
    const k2 = generateCheckoutIdempotencyKey();
    assert.ok(k1.startsWith('jbs-'));
    assert.notEqual(k1, k2);

    const sigA = buildCartSignature([
      { product: { id: 'b' }, quantity: 1 },
      { product: { id: 'a' }, quantity: 2 }
    ]);
    const sigB = buildCartSignature([
      { product: { id: 'a' }, quantity: 2 },
      { product: { id: 'b' }, quantity: 1 }
    ]);
    const sigC = buildCartSignature([
      { product: { id: 'a' }, quantity: 3 },
      { product: { id: 'b' }, quantity: 1 }
    ]);
    assert.equal(sigA, sigB);
    assert.notEqual(sigA, sigC);
  });

  it('Migración 18 y su rollback existen, protegen idempotency_key y CheckoutModal no usa currency LPS ni prefijo [Frontend]', () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url));
    const root = path.resolve(testDir, '../../..');
    const mig18 = fs.readFileSync(path.join(root, 'supabase/migrations/18_20270101_order_idempotency.sql'), 'utf8');
    const rb18 = fs.readFileSync(path.join(root, 'supabase/rollbacks/18_20270101_order_idempotency.rollback.sql'), 'utf8');
    const modal = fs.readFileSync(path.join(root, 'src/components/CheckoutModal.jsx'), 'utf8');

    assert.match(mig18, /idx_orders_idempotency_key_unique/);
    assert.match(mig18, /pg_advisory_xact_lock/);
    assert.match(rb18, /DROP INDEX IF EXISTS public\.idx_orders_idempotency_key_unique/);
    assert.equal(modal.includes("currency: 'LPS'"), false);
    assert.equal(modal.includes('[Frontend]'), false);
    assert.match(modal, /idempotencyKey:\s*checkoutAttemptKeyRef\.current/);
    assert.match(modal, /Number\(newOrder\?\.total \?\? finalTotal\)/);
  });
});
