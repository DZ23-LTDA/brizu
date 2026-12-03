-- =============================================================================
-- BRIZU — SÓ A ÚLTIMA TENTATIVA DE CONECTAR O GOOGLE GRAVA
--
-- Duas abas (ou dois cliques) podem abrir o consentimento do Google ao mesmo
-- tempo. Se terminarem fora de ordem, o retorno ANTIGO não pode sobrescrever a
-- conexão mais nova (a sincronização iria para a conta errada).
--
-- Ao iniciar, o servidor grava a tentativa (nonce do state assinado). No
-- retorno, a gravação da conexão é UMA função atômica: confere que o nonce
-- ainda é o da última tentativa, consome a tentativa e grava — tudo sob
-- trava da linha. Retorno de tentativa antiga devolve 'obsoleta' e nada muda.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.google_oauth_tentativas (
  professional_id uuid PRIMARY KEY REFERENCES public.professionals (id) ON DELETE CASCADE,
  nonce text NOT NULL,
  criada_em timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.google_oauth_tentativas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.google_oauth_tentativas FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.google_oauth_tentativas TO service_role;
-- Tentativa aberta por um CONVITE: o convite só é gasto quando a conexão é
-- gravada de verdade (cancelar no Google ou falha no meio não queima o link).
ALTER TABLE public.google_oauth_tentativas
  ADD COLUMN IF NOT EXISTS convite_id uuid
  REFERENCES public.google_connect_invites (id) ON DELETE CASCADE;

CREATE OR REPLACE FUNCTION public.brizu_registrar_tentativa_google(
  p_professional uuid,
  p_nonce text
) RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  INSERT INTO public.google_oauth_tentativas (professional_id, nonce, criada_em, convite_id)
  VALUES (p_professional, p_nonce, clock_timestamp(), NULL)
  ON CONFLICT (professional_id)
  DO UPDATE SET nonce = excluded.nonce, criada_em = excluded.criada_em, convite_id = NULL;
$$;

-- Devolve 'ok', 'obsoleta' (não é a última tentativa, ou já usada/vencida)
-- ou 'sem_refresh_token' (sem refresh token novo e a conta não é a mesma).
CREATE OR REPLACE FUNCTION public.brizu_gravar_conexao_google(
  p_professional uuid,
  p_nonce text,
  p_access_enc text,
  p_refresh_enc text,
  p_expires_at timestamptz,
  p_scope text,
  p_email text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_refresh text := p_refresh_enc;
  v_antiga public.professional_calendar_tokens%ROWTYPE;
  v_convite uuid;
  v_email_anterior text;
BEGIN
  -- Consome a tentativa só se for a ÚLTIMA iniciada e tiver menos de 1 hora.
  DELETE FROM public.google_oauth_tentativas
   WHERE professional_id = p_professional
     AND nonce = p_nonce
     AND criada_em > clock_timestamp() - interval '1 hour'
  RETURNING convite_id INTO v_convite;
  IF NOT FOUND THEN
    RETURN 'obsoleta';
  END IF;
  -- Sem o e-mail da conta não dá para saber QUAL conta Google é (Contatos e a
  -- troca de conta dependem disso): recusa e a tela pede para conectar de novo.
  IF p_email IS NULL OR btrim(p_email) = '' THEN
    RETURN 'sem_email';
  END IF;

  IF v_refresh IS NULL THEN
    -- Sem refresh token novo: só reaproveita o anterior se for a MESMA conta.
    SELECT * INTO v_antiga
      FROM public.professional_calendar_tokens
     WHERE professional_id = p_professional AND provider = 'google'
     FOR UPDATE;
    IF NOT FOUND
       OR v_antiga.refresh_token_enc IS NULL
       OR v_antiga.email IS NULL
       OR p_email IS NULL
       OR lower(btrim(v_antiga.email)) <> lower(btrim(p_email)) THEN
      RETURN 'sem_refresh_token';
    END IF;
    v_refresh := v_antiga.refresh_token_enc;
  END IF;

  -- conta que estava conectada antes (para saber se houve TROCA de conta)
  SELECT email INTO v_email_anterior
    FROM public.professional_calendar_tokens
   WHERE professional_id = p_professional AND provider = 'google';
  -- Tentativa aberta por convite: só agora, com tudo validado e logo antes
  -- de gravar, o convite é gasto (tem de continuar valendo, não revogado).
  -- Qualquer recusa acima ("sem_refresh_token") deixa o convite intacto.
  IF v_convite IS NOT NULL THEN
    UPDATE public.google_connect_invites
       SET status = 'USED', used_at = clock_timestamp()
     WHERE id = v_convite AND status = 'PENDING'
       -- o convite tem de estar dentro da validade também no RETORNO
       AND expires_at > clock_timestamp();
    IF NOT FOUND THEN
      UPDATE public.google_connect_invites SET status = 'EXPIRED'
       WHERE id = v_convite AND status = 'PENDING' AND expires_at <= clock_timestamp();
      RETURN 'obsoleta';
    END IF;
  END IF;

  INSERT INTO public.professional_calendar_tokens AS t
    (professional_id, provider, access_token, refresh_token, access_token_enc,
     refresh_token_enc, expires_at, scope, email, state, error_message, updated_at)
  VALUES
    (p_professional, 'google', NULL, NULL, p_access_enc,
     v_refresh, p_expires_at, p_scope, p_email, 'CONNECTED', NULL, clock_timestamp())
  ON CONFLICT (professional_id, provider) DO UPDATE SET
    access_token = NULL,
    refresh_token = NULL,
    access_token_enc = excluded.access_token_enc,
    refresh_token_enc = excluded.refresh_token_enc,
    expires_at = excluded.expires_at,
    scope = excluded.scope,
    email = excluded.email,
    state = 'CONNECTED',
    error_message = NULL,
    updated_at = excluded.updated_at;
  -- TROCOU de conta Google: os períodos ocupados da conta anterior saem; a
  -- importação que roda logo depois de conectar traz os da conta atual. Se é a
  -- MESMA conta (reconectar, aceitar Contatos), nada sai: os bloqueios atuais
  -- continuam valendo e não abre buraco na agenda enquanto reimporta.
  IF v_email_anterior IS NOT NULL AND p_email IS NOT NULL
     AND lower(btrim(v_email_anterior)) <> lower(btrim(p_email)) THEN
    DELETE FROM public.calendar_busy_blocks
     WHERE professional_id = p_professional
       AND source IN ('GOOGLE', 'google_sync');
    DELETE FROM public.barber_schedule_blocks
     WHERE professional_id = p_professional AND reason LIKE 'gcal:%';
  END IF;
  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_registrar_tentativa_google(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_gravar_conexao_google(uuid, text, text, text, timestamptz, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_registrar_tentativa_google(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_gravar_conexao_google(uuid, text, text, text, timestamptz, text, text) TO service_role;

-- Convite de uso único: o clique só ABRE uma tentativa ligada ao convite (com
-- o convite travado e validado). O convite é gasto em brizu_gravar_conexao_google,
-- quando a conexão é gravada de verdade. Cancelar no Google, erro na troca do
-- código ou falha ao gravar: o link continua valendo. Dois cliques: vale o
-- último (o retorno do anterior vira "obsoleta"); só uma conexão grava e
-- então o convite é gasto.
CREATE OR REPLACE FUNCTION public.brizu_aceitar_convite_google(
  p_token_hash text,
  p_professional uuid,
  p_nonce text
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_convite public.google_connect_invites%ROWTYPE;
BEGIN
  SELECT * INTO v_convite
    FROM public.google_connect_invites
   WHERE token_hash = p_token_hash
   FOR UPDATE;
  IF NOT FOUND
     OR v_convite.status <> 'PENDING'
     OR v_convite.professional_id <> p_professional THEN
    RETURN NULL;
  END IF;
  IF v_convite.expires_at < clock_timestamp() THEN
    UPDATE public.google_connect_invites SET status = 'EXPIRED' WHERE id = v_convite.id;
    RETURN NULL;
  END IF;
  INSERT INTO public.google_oauth_tentativas (professional_id, nonce, criada_em, convite_id)
  VALUES (p_professional, p_nonce, clock_timestamp(), v_convite.id)
  ON CONFLICT (professional_id)
  DO UPDATE SET nonce = excluded.nonce, criada_em = excluded.criada_em,
                convite_id = excluded.convite_id;
  RETURN v_convite.professional_id;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_aceitar_convite_google(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_aceitar_convite_google(text, uuid, text) TO service_role;

-- Desconectar: apaga a conexão QUE FOI LIDA E REVOGADA (mesma chave) e os
-- períodos ocupados numa única transação (tudo ou nada). Sem conexão (já
-- apagada antes), só limpa os períodos que tenham sobrado: repetir é seguro.
-- Se uma reconexão gravou outra conexão no meio, ela NÃO é apagada (mudou).
-- Mas a revogação no Google já aconteceu: se a reconexão foi da MESMA conta
-- Google (mesmo e-mail), o Google também invalidou o acesso novo — então a
-- conexão nova é marcada TOKEN_EXPIRED e o painel pede para conectar de novo,
-- em vez de mostrar "conectado" sem funcionar. Devolve ok ou mudou.
-- A identidade da conexão é a chave (refresh token) que foi REVOGADA. Se uma
-- reconexão da mesma conta reaproveitou essa mesma chave (o Google não mandou
-- uma nova), a conexão "nova" usa uma chave que acabou de ser revogada e não
-- funciona: apagá-la junto (estado final: desconectado, conectar de novo) é o
-- resultado correto, de propósito.
DROP FUNCTION IF EXISTS public.brizu_desconectar_google(uuid, text);
CREATE OR REPLACE FUNCTION public.brizu_desconectar_google(
  p_professional uuid,
  p_refresh_enc text,
  p_email text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_atual public.professional_calendar_tokens%ROWTYPE;
BEGIN
  SELECT * INTO v_atual
    FROM public.professional_calendar_tokens
   WHERE professional_id = p_professional AND provider = 'google'
   FOR UPDATE;
  IF FOUND THEN
    IF v_atual.refresh_token_enc IS DISTINCT FROM p_refresh_enc THEN
      -- Outra conexão gravada no meio. Se for a mesma conta Google, o acesso
      -- dela caiu junto com a revogação: pede para reconectar.
      IF p_email IS NOT NULL AND v_atual.email IS NOT NULL
         AND lower(btrim(v_atual.email)) = lower(btrim(p_email)) THEN
        UPDATE public.professional_calendar_tokens
           SET state = 'TOKEN_EXPIRED',
               error_message = 'revogado_por_desconexao_simultanea',
               updated_at = clock_timestamp()
         WHERE professional_id = p_professional AND provider = 'google';
      END IF;
      RETURN 'mudou';
    END IF;
    DELETE FROM public.professional_calendar_tokens
     WHERE professional_id = p_professional AND provider = 'google';
  END IF;
  -- só os períodos que vieram do Google (outras origens ficam intactas):
  -- 'GOOGLE' é o padrão da tabela e 'google_sync' é o que o importador grava
  -- (src/lib/realtime/google-calendar-hardening.server.ts)
  DELETE FROM public.calendar_busy_blocks
   WHERE professional_id = p_professional
     AND source IN ('GOOGLE', 'google_sync');
  -- e os bloqueios que a importação da agenda grava na agenda do Brizu
  DELETE FROM public.barber_schedule_blocks
   WHERE professional_id = p_professional AND reason LIKE 'gcal:%';
  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_desconectar_google(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_desconectar_google(uuid, text, text) TO service_role;

-- Barreira da desconexão: ANTES de revogar no Google, a conexão lida passa a
-- DISCONNECTING. Toda sincronização confere "CONNECTED + mesma chave" logo
-- antes de enviar dados ao Google (e de novo depois de criar), então nenhuma
-- escrita nova sai depois do clique em Desconectar. Se o Google não confirmar
-- a revogação, brizu_cancelar_desconexao_google volta para CONNECTED.
CREATE OR REPLACE FUNCTION public.brizu_marcar_desconectando_google(
  p_professional uuid,
  p_refresh_enc text
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  UPDATE public.professional_calendar_tokens
     SET state = 'DISCONNECTING', updated_at = clock_timestamp()
   WHERE professional_id = p_professional
     AND provider = 'google'
     AND refresh_token_enc IS NOT DISTINCT FROM p_refresh_enc;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.brizu_cancelar_desconexao_google(
  p_professional uuid,
  p_refresh_enc text
) RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  UPDATE public.professional_calendar_tokens
     SET state = 'CONNECTED', updated_at = clock_timestamp()
   WHERE professional_id = p_professional
     AND provider = 'google'
     AND state = 'DISCONNECTING'
     AND refresh_token_enc IS NOT DISTINCT FROM p_refresh_enc;
$$;

REVOKE ALL ON FUNCTION public.brizu_marcar_desconectando_google(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_cancelar_desconexao_google(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_marcar_desconectando_google(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_cancelar_desconexao_google(uuid, text) TO service_role;

-- Recibo do evento da Agenda: grava o ID do evento no agendamento SÓ se a
-- conexão usada para criar ainda é a mesma (mesma chave) e está CONNECTED —
-- tudo na mesma transação, com a conexão travada. Se a dona desconectou ou
-- trocou de conta durante a criação, devolve 'mudou' e nada é gravado (o
-- evento nasceu na conta antiga). Devolve 'ok', 'mudou' ou 'ja_tem' (outro
-- processador já gravou um ID).
CREATE OR REPLACE FUNCTION public.brizu_gravar_evento_google(
  p_appointment uuid,
  p_shop uuid,
  p_professional uuid,
  p_refresh_enc text,
  p_event_id text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  PERFORM 1
    FROM public.professional_calendar_tokens
   WHERE professional_id = p_professional
     AND provider = 'google'
     AND state = 'CONNECTED'
     AND refresh_token_enc IS NOT DISTINCT FROM p_refresh_enc
   FOR SHARE;
  IF NOT FOUND THEN
    RETURN 'mudou';
  END IF;
  PERFORM 1 FROM public.appointments
   WHERE id = p_appointment AND shop_id = p_shop AND professional_id = p_professional
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'nao_encontrado';
  END IF;
  UPDATE public.appointments
     SET google_event_id = p_event_id
   WHERE id = p_appointment
     AND shop_id = p_shop
     AND professional_id = p_professional
     AND google_event_id IS NULL;
  IF NOT FOUND THEN
    RETURN 'ja_tem';
  END IF;
  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_gravar_evento_google(uuid, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_gravar_evento_google(uuid, uuid, uuid, text, text) TO service_role;

-- Envios ao Google "em voo": cada escrita no Google (Agenda ou Contatos)
-- registra-se aqui ANTES de enviar, com a conexão travada e exigindo
-- CONNECTED + mesma chave. A desconexão marca DISCONNECTING (o que espera a
-- trava) e depois aguarda os envios registrados terminarem antes de revogar.
-- Resultado: depois que DISCONNECTING vale, nenhum envio novo começa, e os
-- que já tinham começado terminam antes da revogação.
CREATE TABLE IF NOT EXISTS public.google_envios_em_voo (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  professional_id uuid NOT NULL REFERENCES public.professionals (id) ON DELETE CASCADE,
  iniciado_em timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS google_envios_em_voo_prof_idx
  ON public.google_envios_em_voo (professional_id, iniciado_em);
ALTER TABLE public.google_envios_em_voo ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.google_envios_em_voo FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.google_envios_em_voo TO service_role;

-- Devolve o id do envio, ou NULL se a conexão não está CONNECTED com a chave.
CREATE OR REPLACE FUNCTION public.brizu_iniciar_envio_google(
  p_professional uuid,
  p_refresh_enc text
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  PERFORM 1
    FROM public.professional_calendar_tokens
   WHERE professional_id = p_professional
     AND provider = 'google'
     AND state = 'CONNECTED'
     AND refresh_token_enc IS NOT DISTINCT FROM p_refresh_enc
   FOR SHARE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  -- faxina: registros de processo que caiu (sem crescer para sempre)
  DELETE FROM public.google_envios_em_voo
   WHERE professional_id = p_professional
     AND iniciado_em < clock_timestamp() - interval '1 day';
  INSERT INTO public.google_envios_em_voo (professional_id)
  VALUES (p_professional)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.brizu_terminar_envio_google(p_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  DELETE FROM public.google_envios_em_voo WHERE id = p_id;
$$;

-- Envios ainda em andamento (os de mais de 600 s são de processo que caiu:
-- toda chamada ao Google tem prazo de 10 s; a importação da agenda, a mais
-- longa, tem no máximo 20 páginas e termina bem antes disso).
CREATE OR REPLACE FUNCTION public.brizu_envios_google_em_voo(p_professional uuid)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT count(*)::integer
    FROM public.google_envios_em_voo
   WHERE professional_id = p_professional
     AND iniciado_em > clock_timestamp() - interval '600 seconds';
$$;

REVOKE ALL ON FUNCTION public.brizu_iniciar_envio_google(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_terminar_envio_google(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_envios_google_em_voo(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_iniciar_envio_google(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_terminar_envio_google(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_envios_google_em_voo(uuid) TO service_role;
