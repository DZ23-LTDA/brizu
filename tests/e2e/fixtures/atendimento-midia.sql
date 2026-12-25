-- Fixture do e2e da mídia do Atendimento (fatia 2 da fila de mídia, 2410).
--
-- Cria, com IDs FIXOS (e2410000-…) e telefones fictícios próprios, duas conversas
-- na loja A da semente do CI, uma por tamanho de tela (o desktop e o celular não
-- veem o pedido um do outro), já assumidas pela dona A (human_active e
-- assigned_to = ela): é ela quem entra pela sessão de tests/e2e/support/equipe-de-teste.ts.
-- O token da execução vai no nome do contato: o spec só segue se o app mostrar
-- esse nome (prova de que lê ESTE banco).
--
-- Nada de usuário, senha ou dado pessoal aqui: só as duas conversas. Tudo o que
-- o e2e gravar nelas sai por scripts/e2e/remover-atendimento-midia.sh, pelos
-- mesmos IDs, no fim de toda execução (também no CI e se o teste falhar).
-- Só roda em banco marcado como local, depois da semente, e recusa se qualquer
-- um dos IDs ou telefones já existir (sobra de execução interrompida: rode a
-- remoção antes: scripts/e2e/remover-atendimento-midia.sh).

\set ON_ERROR_STOP 1
\if :{?e2e_token}
\else
  \echo 'e2e_token é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif

\o /dev/null
SELECT set_config('brizu.e2e_token', :'e2e_token', false);
\o

DO $fixture$
DECLARE
  v_dona uuid := 'c1000000-0000-4000-8000-0000000000a1';
  v_token text := current_setting('brizu.e2e_token');
  v_loja uuid;
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database()
                       AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  IF v_token !~ '^[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'recusado: token da execução inválido';
  END IF;

  SELECT s.id INTO v_loja
    FROM public.shops s
   WHERE s.slug = 'ci-semente-loja-a' AND s.owner_id = v_dona;
  IF v_loja IS NULL THEN
    RAISE EXCEPTION 'recusado: a semente do CI (loja A da dona A) não está no banco';
  END IF;

  IF EXISTS (SELECT 1 FROM public.whatsapp_conversations
              WHERE id IN ('e2410000-0000-4000-8000-0000000000c1',
                           'e2410000-0000-4000-8000-0000000000c2')
                 OR phone IN ('5511900024101', '5511900024102')) THEN
    RAISE EXCEPTION 'recusado: sobra do e2e da mídia no banco; rode scripts/e2e/remover-atendimento-midia.sh';
  END IF;

  INSERT INTO public.whatsapp_conversations
    (id, shop_id, phone, status, pipeline_status, assigned_to, contact_name)
  VALUES
    ('e2410000-0000-4000-8000-0000000000c1', v_loja, '5511900024101', 'open', 'human_active',
     v_dona, 'Mídia e2e desktop ' || v_token),
    ('e2410000-0000-4000-8000-0000000000c2', v_loja, '5511900024102', 'open', 'human_active',
     v_dona, 'Mídia e2e celular ' || v_token);

END
$fixture$;

-- Só na entrega da mídia (E2E_ENTREGA_MIDIA=1, com a Evolution simulada no ar):
-- a loja fica conectada à instância simulada, e é por ela que o worker entrega.
-- A limpeza devolve os campos ao padrão (desconectada, sem instância).
\if :{?entrega_midia}
UPDATE public.shops
   SET active_whatsapp_provider = 'evolution',
       whatsapp_instance_name = 'dz23_' || left(replace(id::text, '-', ''), 24),
       whatsapp_status = 'connected'
 WHERE slug = 'ci-semente-loja-a' AND owner_id = 'c1000000-0000-4000-8000-0000000000a1';
-- isola a fila de eventos que já existe (sobra dos e2e anteriores do banco de CI,
-- em retentativa): o worker pega por ordem de criação, e esses eventos atrasariam
-- a mídia desta execução. Marcados com next_attempt_at = infinity: nunca são
-- reivindicados, sem mudar status nem apagar nada. Os eventos da mídia são criados
-- depois, pelo e2e, e entram sem fila. A limpeza (remover-atendimento-midia.sql)
-- devolve a fila (next_attempt_at NULL = elegível, como era). Só roda no banco de CI.
DO $isolar$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database() AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: o isolamento da fila só roda no banco de CI (marcas de banco local)';
  END IF;
  UPDATE public.outbox_events SET next_attempt_at = 'infinity'::timestamptz
   WHERE status = 'PENDING';
END
$isolar$;
\endif
