-- 1. Políticas de RLS para Storage (Bucket Policies)

-- shop-assets
DO $$ BEGIN
  CREATE POLICY "Public Read shop-assets" ON storage.objects FOR SELECT TO public USING (bucket_id = 'shop-assets');
EXCEPTION WHEN OTHERS THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "Shop Members Upload shop-assets" ON storage.objects FOR INSERT TO authenticated WITH CHECK (
    bucket_id = 'shop-assets' AND
    (storage.foldername(name))[1] IS NOT NULL AND
    public.is_shop_member((storage.foldername(name))[1]::uuid, auth.uid())
  );
EXCEPTION WHEN OTHERS THEN NULL; END $$;

-- whatsapp-media
DO $$ BEGIN
  CREATE POLICY "Shop Members Access whatsapp-media" ON storage.objects FOR ALL TO authenticated USING (
    bucket_id = 'whatsapp-media' AND
    (storage.foldername(name))[1] IS NOT NULL AND
    public.is_shop_member((storage.foldername(name))[1]::uuid, auth.uid())
  );
EXCEPTION WHEN OTHERS THEN NULL; END $$;

-- client-photos
DO $$ BEGIN
  CREATE POLICY "Client/Shop Access client-photos" ON storage.objects FOR ALL TO authenticated USING (
    bucket_id = 'client-photos' AND
    (
      (storage.foldername(name))[1] IS NOT NULL AND
      (
        public.is_shop_member((storage.foldername(name))[1]::uuid, auth.uid()) OR
        EXISTS (
          SELECT 1 FROM public.clients c
          WHERE c.shop_id = (storage.foldername(name))[1]::uuid
            AND (c.auth_user_id = auth.uid() OR c.user_id = auth.uid())
            AND c.id::text = (storage.foldername(name))[2]
        )
      )
    )
  );
EXCEPTION WHEN OTHERS THEN NULL; END $$;

-- blog-covers
DO $$ BEGIN
  CREATE POLICY "Public Read blog-covers" ON storage.objects FOR SELECT TO public USING (bucket_id = 'blog-covers');
EXCEPTION WHEN OTHERS THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "Admins Upload blog-covers" ON storage.objects FOR INSERT TO authenticated WITH CHECK (
    bucket_id = 'blog-covers' AND
    EXISTS (
      SELECT 1 FROM public.user_roles
      WHERE user_id = auth.uid() AND role IN ('admin', 'super_admin')
    )
  );
EXCEPTION WHEN OTHERS THEN NULL; END $$;

-- 2. Agendamento do Cron de Lembradores (Barber Reminders)
-- O job precisa chamar o endpoint /api/public/hooks/barber-reminders

-- Tenta limpar jobs antigos para evitar duplicidade
DO $$
BEGIN
  PERFORM cron.unschedule('barber-reminders-job');
  PERFORM cron.unschedule('cleanup-appointment-holds');
  PERFORM cron.unschedule('cleanup-sofia-audit-log');
  PERFORM cron.unschedule('expire-shop-claim-invites');
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

-- Recriando todos os jobs fundamentais
SELECT cron.schedule('cleanup-appointment-holds', '*/5 * * * *', $$ SELECT public.cleanup_expired_appointment_holds(); $$);
SELECT cron.schedule('cleanup-sofia-audit-log', '10 3 * * *', $$ SELECT public.cleanup_sofia_audit_log(90); $$);
SELECT cron.schedule('expire-shop-claim-invites', '0 * * * *', $$ SELECT public.expire_shop_claim_invites(); $$);

-- O job de lembretes que chama a API externa via HTTP
SELECT cron.schedule(
  'barber-reminders-job',
  '*/15 * * * *',
  $$
  SELECT
    net.http_post(
      url:='https://id-preview--8d891c38-cf08-4552-8d28-088813893603.lovable.app/api/public/hooks/barber-reminders',
      headers:=jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || COALESCE(current_setting('app.settings.cron_secret', true), 'MANUAL_REQUIRED')
      ),
      body:='{}'
    ) as request_id;
  $$
);
