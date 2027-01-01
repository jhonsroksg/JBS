-- Mantener el contador y la restricción al volver a la aplicación anterior.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION IF EXISTS public.save_product_atomic(uuid,integer,bigint,jsonb,text,text);
GRANT EXECUTE ON FUNCTION public.adjust_product_stock_atomic(uuid,integer,text,text,text) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
