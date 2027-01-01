# Auditoría de Acciones Administrativas · JOA Baby Shop (JBS)

## 1. Separación del Kardex y Enlace por Referencia
- La bitácora administrativa (`public.admin_audit_log`) es independiente del Kardex de inventario y **nunca duplica saldos ni existencias**.
- Cada evento sobre productos o pedidos guarda `kardex_ref_type` (`product`, `order`) y `kardex_ref_id` (`product.id` u `order.id`) junto con `correlation_id`.
- Cuando se integre con el Kardex (Misión 02), ambos historiales se enlazan mediante `kardex_ref_id = inventory_kardex.reference_id` sin modificar ni duplicar movimientos de stock.

## 2. Identidad, Lista Blanca y Exclusión de PII/Secretos
- `actor_id`, `actor_role`, `actor_aal` y `occurred_at` se obtienen **exclusivamente en servidor** (`auth.uid()`, `public.user_roles`, `auth.jwt() ->> 'aal'`, `clock_timestamp()`).
- `jbs_audit_filter_fields` aplica una lista blanca por entidad y excluye contraseñas, claves, tokens, correos, teléfonos, direcciones, nombres de compradores y cuerpos completos de pedidos (`items`).
- Las transacciones revertidas (conflictos de concurrencia o `ROLLBACK`) deshacen también cualquier inserción en `admin_audit_log`, garantizando que ninguna operación fallida figure como `CONFIRMED`. Los intentos rechazados registrados explícitamente se separan con `outcome = 'REJECTED'`.

## 3. Control de Acceso, Rendimiento y Retención
- **Acceso:** solo administradores con MFA verificado (`AAL2`) pueden consultar la bitácora vía `get_admin_audit_log_page`. Ningún cliente tiene permisos de escritura (`INSERT`/`UPDATE`/`DELETE`) y el trigger `trg_admin_audit_immutable` impide alteraciones.
- **Índices:** `idx_admin_audit_occurred`, `idx_admin_audit_actor`, `idx_admin_audit_action`, `idx_admin_audit_entity`, `idx_admin_audit_outcome` para paginación eficiente por rango, actor, acción y entidad.
- **Retención y privacidad propuesta (sin purga automática activa):** conservar registros operativos en línea por **24 meses**, archivar en almacenamiento frío cifrado hasta **5 años** para cumplimiento contable/fiscal, y mantener cero PII de compradores en el historial. Cualquier integración externa de SIEM/webhooks permanece **desactivada**.

## 4. Reversión Segura sin Destruir Evidencia
- El script [`15_20261231_admin_audit_log.rollback.sql`](../toy-store-inventory/supabase/migrations/15_20261231_admin_audit_log.rollback.sql) desactiva los triggers y la RPC de consulta dejando intacta la tabla `public.admin_audit_log` y su trigger de inmutabilidad.
