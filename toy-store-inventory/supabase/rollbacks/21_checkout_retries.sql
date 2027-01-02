-- Conservar los recibos y sus permisos restringidos para la reaplicación.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION public.create_order_atomic(jsonb);
ALTER FUNCTION public.jbs_create_order_v18(jsonb) RENAME TO create_order_atomic;
GRANT EXECUTE ON FUNCTION public.create_order_atomic(jsonb) TO anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
