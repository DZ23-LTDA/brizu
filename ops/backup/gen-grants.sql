-- Gera o estado de GRANTs de tabela do schema public para os papéis do PostgREST.
-- pg_dump só emite GRANT (nunca REVOKE) e assume objeto virgem; num cluster novo o
-- ALTER DEFAULT PRIVILEGES do Supabase já concedeu ALL a anon/authenticated, então o
-- restore fica MAIS PERMISSIVO que a origem. Este arquivo restabelece a origem.
SELECT string_agg(stmt, E'\n' ORDER BY relname, grantee)
FROM (
  SELECT c.relname,
         r.rolname AS grantee,
         'REVOKE ALL ON TABLE public.' || quote_ident(c.relname) || ' FROM ' || quote_ident(r.rolname) || ';' ||
         CASE WHEN privs.p IS NULL OR privs.p = '' THEN ''
              ELSE E'\nGRANT ' || privs.p || ' ON TABLE public.' || quote_ident(c.relname) || ' TO ' || quote_ident(r.rolname) || ';'
         END AS stmt
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN (SELECT oid, rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')) r
  LEFT JOIN LATERAL (
    SELECT string_agg(p, ', ') AS p FROM (
      SELECT unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) AS p
    ) all_p WHERE has_table_privilege(r.rolname, c.oid, all_p.p)
  ) privs ON true
  WHERE n.nspname = 'public' AND c.relkind IN ('r','v','m','p')
) s;
