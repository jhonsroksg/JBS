import test from 'node:test'
import assert from 'node:assert/strict'
import { stockQuantity, validateInventoryRows } from '../inventoryInput.js'

test('El stock acepta cero y enteros en el rango de PostgreSQL', () => {
  for (const bad of [-1, '1.5', '', '2x', null, [], false, 2147483648]) assert.throws(() => stockQuantity(bad))
  assert.equal(stockQuantity('0'), 0)
  assert.equal(stockQuantity(2147483647), 2147483647)
})

test('Excel valida todas las filas y exige la revisión exportada para actualizar', () => {
  const items = [{ sku: 'A', stock_revision: 2 }]
  const row = { SKU: 'A', Stock: 9, 'Versión stock': '2' }
  validateInventoryRows([row, { SKU: 'B', Stock: 0 }], items)
  for (const revision of [undefined, '', '1']) {
    assert.throws(() => validateInventoryRows([{ ...row, 'Versión stock': revision }], items))
  }
  assert.throws(() => validateInventoryRows([row, row], items))
  assert.throws(() => validateInventoryRows([row, { SKU: 'B', Stock: -1 }], items))
})
