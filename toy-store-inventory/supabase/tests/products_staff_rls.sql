-- QA aislada con catálogo ficticio. No persiste usuarios de prueba.
BEGIN;
DO $$
DECLARE
  actor record;
  uid uuid;
  r text;
  op text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    FOREACH op IN ARRAY ARRAY['INSERT','UPDATE','DELETE','TRUNCATE'] LOOP
      IF has_table_privilege(r,'public.products_public',op) THEN
        RAISE EXCEPTION 'Vista pública modificable por %',r;
      END IF;
    END LOOP;
  END LOOP;
  SET LOCAL ROLE anon;
  IF NOT EXISTS (SELECT FROM public.products_public) OR
     has_table_privilege('anon','public.products','SELECT') THEN
    RAISE EXCEPTION 'Catálogo público o permisos anónimos incorrectos';
  END IF;
  RESET ROLE;
  FOR actor IN SELECT * FROM (VALUES
    ('cliente',false,'aal1',false), ('vendedor',false,'aal1',false),
    ('inventario',true,'aal1',true), ('empleado',true,'aal1',true),
    ('admin',true,'aal1',false), ('admin',false,'aal2',true)
  ) a(kind,products,level,allowed) LOOP
    uid := gen_random_uuid();
    INSERT INTO auth.users(id,email) VALUES(uid,uid::text || '@example.invalid');
    IF actor.kind <> 'cliente' THEN
      INSERT INTO public.user_roles(user_id,email,role,permissions)
      VALUES(uid,uid::text || '@example.invalid',actor.kind,jsonb_build_object('productos',actor.products));
    END IF;
    PERFORM set_config('request.jwt.claims',jsonb_build_object(
      'sub',uid,'role','authenticated','aal',actor.level)::text,true);
    SET LOCAL ROLE authenticated;
    IF NOT EXISTS (SELECT FROM public.products_public) OR
      (EXISTS (SELECT "costPrice" FROM public.products)) <> actor.allowed THEN
      RAISE EXCEPTION 'Acceso incorrecto para % %',actor.kind,actor.level;
    END IF;
    IF NOT actor.allowed THEN
      UPDATE public.products SET stock=stock WHERE id=(SELECT id FROM public.products_public LIMIT 1);
      IF FOUND THEN RAISE EXCEPTION 'Escritura indebida para %',actor.kind; END IF;
    END IF;
    RESET ROLE;
  END LOOP;
END $$;
ROLLBACK;
