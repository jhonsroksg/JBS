import { it } from 'node:test';
import assert from 'node:assert/strict';
import { requestCheckoutEmail } from '../checkoutEmail.js';

const send = () => requestCheckoutEmail('/test', 'test', { order_id: 'QA' });

for (const [status, body, expected] of [
  [200, { success: true, email_sent: true }, true],
  [200, { success: true, email_sent: false }, false],
  [200, { success: true }, false],
  [200, { success: false, email_sent: true }, false],
  [200, { success: true, email_sent: 'false' }, false],
  [503, { success: true, email_sent: true }, false]
]) {
  it(`interpreta HTTP ${status} con respuesta ${JSON.stringify(body)}`, async t => {
    t.mock.method(globalThis, 'fetch', async () => Response.json(body, { status }));
    assert.equal(await send(), expected);
  });
}

it('no confirma una respuesta ilegible ni un fallo de red', async t => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => new Response('html'));
  assert.equal(await send(), false);
  fetchMock.mock.mockImplementation(async () => { throw new Error('Sin conexión'); });
  assert.equal(await send(), false);
});

it('deja de esperar si el servicio no responde', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(globalThis, 'fetch', (_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  }));
  const result = send();
  t.mock.timers.tick(15000);
  assert.equal(await result, false);
});
