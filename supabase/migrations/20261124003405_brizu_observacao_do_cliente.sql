-- O que o cliente escreve ao agendar (R62, item 1.143): alergia, preferência.
-- Tabela própria, e não coluna em appointments: a política do cliente (003336)
-- ainda mostra a quem herdou o número o horário em aberto marcado até 90 dias
-- antes da ligação, e uma coluna ali levaria o texto junto. Aqui só a equipe
-- lê; o titular recebe na exportação.
-- Uma observação por horário, gravada só pelo servidor do agendamento.
--
-- Exportação, anonimização e o descarte por prazo (003382) mudam trocando um
-- trecho na definição EM VIGOR (como a 003390), sem copiar texto antigo; se o
-- trecho não estiver lá uma única vez, a migração falha inteira.
-- Desfazer: docs/deploy/rollback/20261124003405-desfaz-observacao-do-cliente.sql

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE public.brizu_observacoes_do_cliente (
  appointment_id uuid PRIMARY KEY REFERENCES public.appointments(id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  texto text NOT NULL CHECK (char_length(btrim(texto)) > 0 AND char_length(texto) <= 280),
  criada_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX brizu_observacoes_do_cliente_loja_idx ON public.brizu_observacoes_do_cliente (shop_id);
COMMENT ON TABLE public.brizu_observacoes_do_cliente IS
  'O que o cliente escreveu ao agendar. Só a equipe lê. Tratamento: apagar (na anonimização da ficha; 12 meses depois do horário, pela rotina brizu-descarte-do-que-venceu). Fora de private.lgpd_decisao_por_tabela porque chega ao cliente só pelo horário, sem coluna de ficha.';

ALTER TABLE public.brizu_observacoes_do_cliente ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.brizu_observacoes_do_cliente FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.brizu_observacoes_do_cliente TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.brizu_observacoes_do_cliente TO service_role;

-- Quem lê: dona, sócia, gerência e recepção (is_shop_staff) e o profissional
-- DAQUELE horário (is_shop_staff não o inclui; a condição é a da política
-- "professionals read own appointments"). O cliente não lê, nem o herdeiro.
CREATE POLICY "observacao do cliente: equipe le" ON public.brizu_observacoes_do_cliente
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.appointments AS a
       WHERE a.id = appointment_id
         AND (
           public.is_shop_staff(a.shop_id, (SELECT auth.uid()))
           OR EXISTS (
             SELECT 1
               FROM public.shop_members AS m
               JOIN public.professionals AS p
                 ON p.id = a.professional_id AND p.shop_id = a.shop_id
                AND p.user_id = m.user_id AND p.active
              WHERE m.shop_id = a.shop_id AND m.user_id = (SELECT auth.uid())
                AND m.role = 'professional'
           )
         )
    )
  );

-- Só grava no horário de quem pede: a conta que agendou (_user_id, conferida
-- pelo servidor) ou o próprio pedido (_chave, a Idempotency-Key da reserva).
CREATE FUNCTION public.brizu_gravar_observacao_do_cliente(
  _appointment_id uuid,
  _texto text,
  _user_id uuid DEFAULT NULL,
  _chave text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_texto text := pg_catalog.btrim(_texto);
  v_loja uuid;
  v_anonimizada timestamptz;
BEGIN
  IF v_texto IS NULL OR v_texto = '' OR pg_catalog.char_length(v_texto) > 280 THEN
    RETURN false;
  END IF;
  -- a ficha fica travada até o fim: a anonimização (FOR UPDATE) espera e apaga
  -- o que entrou, ou já terminou e a releitura abaixo a enxerga
  SELECT c.anonimizada_em INTO v_anonimizada
    FROM public.clients AS c
   WHERE c.id = (SELECT x.client_id FROM public.appointments AS x WHERE x.id = _appointment_id)
     FOR SHARE;
  IF v_anonimizada IS NOT NULL THEN
    RETURN false;
  END IF;
  SELECT a.shop_id INTO v_loja
    FROM public.appointments AS a
   WHERE a.id = _appointment_id
     AND a.status IN ('pending', 'confirmed')
     AND a.ends_at > pg_catalog.now()
     AND (
       (_user_id IS NOT NULL AND a.agendado_por = _user_id)
       OR (_chave IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.idempotency_keys AS i
             WHERE i.key = _chave
               AND i.scope = 'public_booking'
               AND i.expires_at > pg_catalog.now()
               AND i.response_body ->> 'appointment_id' = a.id::text))
     );
  IF v_loja IS NULL THEN
    RETURN false;
  END IF;
  -- o pedido repetido acha a linha já gravada: o primeiro texto fica
  INSERT INTO public.brizu_observacoes_do_cliente (appointment_id, shop_id, texto)
  VALUES (_appointment_id, v_loja, v_texto)
  ON CONFLICT (appointment_id) DO NOTHING;
  RETURN true;
END $$;
COMMENT ON FUNCTION public.brizu_gravar_observacao_do_cliente(uuid, text, uuid, text) IS
  'Brizu 3405: grava, uma vez, o que o cliente escreveu ao agendar. Só o servidor.';
REVOKE ALL ON FUNCTION public.brizu_gravar_observacao_do_cliente(uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_gravar_observacao_do_cliente(uuid, text, uuid, text) TO service_role;

-- as migrações podem rodar na mesma conexão: troca e apaga a função de apoio
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3405: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- "baixar meus dados": o texto sai só para a conta que o escreveu. Escrito sem
-- conta, sai o aviso de que existe, sem o texto: quem herdou o número não pode
-- receber o que outra pessoa escreveu ali.
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '''repeticao_de'', a.recurrence_parent_id)',
  '''repeticao_de'', a.recurrence_parent_id,
           ''sua_observacao'', (SELECT o.texto FROM public.brizu_observacoes_do_cliente AS o
                                 WHERE o.appointment_id = a.id AND a.agendado_por = _user_id),
           ''observacao_escrita_sem_conta'', (SELECT ''Há um texto escrito ao agendar sem conta. Você pode pedi-lo ao estabelecimento.''
                                 FROM public.brizu_observacoes_do_cliente AS o
                                 WHERE o.appointment_id = a.id AND a.agendado_por IS NULL))');

-- anonimização: o texto é apagado
SELECT pg_temp.trocar(
  'public.lgpd_anonimizar_ficha(uuid,uuid)',
  'UPDATE public.comandas SET notes = NULL WHERE client_id = v_ficha.id AND notes IS NOT NULL;',
  'UPDATE public.comandas SET notes = NULL WHERE client_id = v_ficha.id AND notes IS NOT NULL;
    DELETE FROM public.brizu_observacoes_do_cliente AS o USING public.appointments AS a
     WHERE o.appointment_id = a.id AND a.client_id = v_ficha.id;');

-- guarda: sai 12 meses depois do horário, pela rotina de hora em hora; o
-- horário fica
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  $de$('private.brizu_r49_provas_antes', 'gravado_em < pg_catalog.now() - interval ''30 days''')$de$,
  $para$('private.brizu_r49_provas_antes', 'gravado_em < pg_catalog.now() - interval ''30 days'''),
      ('public.brizu_observacoes_do_cliente', 'appointment_id IN (SELECT a.id FROM public.appointments AS a WHERE a.starts_at < pg_catalog.now() - interval ''12 months'')')$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
