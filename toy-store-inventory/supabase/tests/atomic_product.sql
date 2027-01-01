BEGIN;
DO $$
DECLARE u uuid; item uuid:=gen_random_uuid(); result public.products;
BEGIN
 SELECT user_id INTO STRICT u FROM public.user_roles WHERE role='admin' LIMIT 1;
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated','aal','aal1')::text,true);
 SET LOCAL ROLE authenticated;
 BEGIN
   PERFORM public.save_product_atomic(item,5,0,'{"stock":6}','Prueba');
   RAISE EXCEPTION 'AAL1';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated','aal','aal2')::text,true);
 BEGIN
   INSERT INTO public.products(id,name,stock,"sellingPrice","costPrice") VALUES(item,'QA',-1,100,33);
   RAISE EXCEPTION 'Negativo admitido';
 EXCEPTION WHEN check_violation THEN NULL; END;
 INSERT INTO public.products(id,name,stock,"sellingPrice","costPrice") VALUES(item,'QA',5,100,33);
 BEGIN
   PERFORM public.save_product_atomic(item,5,0,'{"stock":6,"name":"parcial"}','');
   RAISE EXCEPTION 'Falta motivo' USING ERRCODE='P0020';
 EXCEPTION WHEN SQLSTATE 'P0001' THEN NULL; END;
 IF (SELECT name FROM public.products WHERE id=item) IS DISTINCT FROM 'QA' THEN RAISE EXCEPTION 'Cambio parcial'; END IF;
 result:=public.save_product_atomic(item,5,0,'{"stock":3,"name":"ok"}','Prueba');
 IF result.stock<>3 OR result.stock_revision<>1 OR result.name<>'ok' THEN RAISE EXCEPTION 'Edición'; END IF;
 BEGIN
   PERFORM public.save_product_atomic(item,5,0,'{"stock":7}','Prueba','IMPORTACION_EXCEL');
   RAISE EXCEPTION 'Excel obsoleto';
 EXCEPTION WHEN serialization_failure THEN NULL; END;
 result:=public.save_product_atomic(item,3,1,'{"stock":5}','Prueba','IMPORTACION_EXCEL');
 BEGIN
   PERFORM public.save_product_atomic(item,5,0,'{"stock":7}','Prueba');
   RAISE EXCEPTION 'Versión obsoleta';
 EXCEPTION WHEN serialization_failure THEN NULL; END;
 IF (SELECT sum(quantity_delta) FROM public.inventory_kardex WHERE product_id=item) IS DISTINCT FROM 5 THEN RAISE EXCEPTION 'Descuadre'; END IF;
END $$;
ROLLBACK;
