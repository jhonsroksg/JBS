import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchProducts } from '../../../scripts/generate-sitemap.js';

function client(...pages) {
  return {
    from(view) { assert.equal(view, 'products_public'); return this; },
    select(fields, options) {
      assert.equal(fields, 'id, created_at, stock');
      assert.equal(options.count, 'exact');
      return this;
    },
    gt(field, value) { assert.deepEqual([field, value], ['stock', 0]); return this; },
    order(field) { assert.equal(field, 'id'); return this; },
    range(start) {
      const page = pages.shift();
      assert.equal(start, page.start ?? 0);
      return page;
    },
  };
}

test('sitemap recorre la vista pública incluso con páginas limitadas por el servidor', async () => {
  const rows = [{ id: 'a' }, { id: 'b' }];
  assert.deepEqual(await fetchProducts(client(
    { data: [rows[0]], count: 2 },
    { start: 1, data: [rows[1]], count: 2 },
  )), rows);
});

test('sitemap distingue un catálogo vacío de una consulta fallida', async () => {
  assert.deepEqual(await fetchProducts(client({ data: [], count: 0 })), []);
  await assert.rejects(fetchProducts(client({ error: { message: 'consulta fallida' } })), /consulta fallida/);
});

test('sitemap rechaza páginas incompletas o inconsistentes', async () => {
  for (const page of [{ data: [], count: 2 }, { data: [], count: 1 }, { data: null }]) {
    await assert.rejects(fetchProducts(client({ data: [{ id: 'a' }], count: 2 },
      { ...page, start: 1 })), /incompleta/);
  }
});
