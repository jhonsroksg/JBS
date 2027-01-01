export function stockQuantity(value) {
  if (!['number', 'string'].includes(typeof value) || !/^[0-9]+$/.test(String(value)) || Number(value) > 2147483647) {
    throw new Error('El stock debe ser un entero entre 0 y 2147483647.')
  }
  return Number(value)
}

export function validateInventoryRows(rows, products) {
  const bySku = new Map(products.map(p => [p.sku, p]))
  const seen = new Set()
  for (const row of rows) {
    const sku = String(row.SKU ?? '').trim()
    if (!sku) continue
    if (seen.has(sku)) throw new Error('SKU duplicado en el archivo.')
    seen.add(sku)
    stockQuantity(row.Stock)
    const current = bySku.get(sku)
    if (current && String(row['Versión stock']) !== String(current.stock_revision)) {
      throw new Error('Versión de inventario ausente o desactualizada. Exporta de nuevo el catálogo.')
    }
  }
}
