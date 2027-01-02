-- Vincular cada intento a sus datos y al usuario antes de devolver un recibo.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS public.checkout_receipts (
  attempt text PRIMARY KEY,
  fingerprint bytea NOT NULL,
  receipt jsonb NOT NULL
);
ALTER TABLE public.checkout_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.checkout_receipts FROM PUBLIC, anon, authenticated;
ALTER FUNCTION public.create_order_atomic(jsonb) RENAME TO jbs_create_order_v18;
REVOKE ALL ON FUNCTION public.jbs_create_order_v18(jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.create_order_atomic(order_data jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  k text := btrim(coalesce(order_data->>'idempotencyKey',order_data->>'idempotency_key'));
  signature bytea;
  prior public.checkout_receipts;
  result jsonb;
BEGIN
  -- Compatibilidad con los clientes anteriores sin clave.
  IF k IS NULL THEN RETURN public.jbs_create_order_v18(order_data); END IF;
  IF length(k) NOT BETWEEN 1 AND 128 OR
     (order_data ? 'idempotencyKey' AND order_data ? 'idempotency_key'
      AND order_data->>'idempotencyKey' IS DISTINCT FROM order_data->>'idempotency_key') THEN
    RAISE EXCEPTION 'Clave de intento inválida' USING ERRCODE='22023';
  END IF;
  -- date la genera el navegador en cada envío. La fecha oficial la asigna el servidor.
  signature := sha256(convert_to(jsonb_build_array(auth.uid(),
    order_data - ARRAY['date','idempotencyKey','idempotency_key'])::text,'UTF8'));
  PERFORM pg_advisory_xact_lock(hashtextextended(k,0));
  SELECT * INTO prior FROM public.checkout_receipts WHERE attempt=k;
  IF FOUND AND prior.fingerprint = signature THEN
    RETURN prior.receipt || '{"replayed":true}'::jsonb;
  END IF;
  -- Un pedido previo a esta migración carece de firma verificable.
  IF prior.attempt IS NOT NULL OR EXISTS(SELECT FROM public.orders WHERE idempotency_key=k) THEN
    RAISE EXCEPTION 'El intento ya fue utilizado. Verifica el pedido anterior antes de iniciar otro.'
      USING ERRCODE='PT409';
  END IF;
  result := public.jbs_create_order_v18(order_data);
  result := jsonb_build_object('id',result->'id','order_id_custom',result->'order_id_custom',
    'order_number',result->'order_number','total',result->'total');
  INSERT INTO public.checkout_receipts VALUES(k,signature,result);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.create_order_atomic(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_order_atomic(jsonb) TO anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
