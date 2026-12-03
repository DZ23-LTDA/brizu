\pset pager off
\t on
\a
SELECT linha FROM (
  SELECT 'COL '||table_name||'.'||column_name||':'||data_type||':'||is_nullable AS linha
    FROM information_schema.columns WHERE table_schema='public'
  UNION ALL
  SELECT 'POL '||tablename||'.'||policyname||':'||cmd||':'||roles::text||':'||coalesce(qual,'')||':'||coalesce(with_check,'')
    FROM pg_policies WHERE schemaname='public'
  UNION ALL
  SELECT 'FUN '||p.oid::regprocedure::text||':'||p.prosecdef::text||':'||md5(p.prosrc)
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
  UNION ALL
  SELECT 'GRA '||table_name||':'||grantee||':'||privilege_type
    FROM information_schema.role_table_grants WHERE table_schema='public'
  UNION ALL
  SELECT 'FGR '||p.oid::regprocedure::text||':'||r.rolname
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    CROSS JOIN (SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')) r
   WHERE n.nspname='public' AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')
  UNION ALL
  SELECT 'VIE '||c.relname||':'||coalesce(c.reloptions::text,'-')||':'||md5(pg_get_viewdef(c.oid))
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='v'
  UNION ALL
  SELECT 'TRG '||c.relname||'.'||t.tgname
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND NOT t.tgisinternal
  UNION ALL
  SELECT 'CRN '||jobname||':'||schedule||':'||md5(command) FROM cron.job
) t ORDER BY linha;
