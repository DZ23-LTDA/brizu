-- R64 (20261124003409): toda porta que grava dado de um estabelecimento tem decisão sobre o plano. Lê o catálogo: cada
-- tabela em que a sessão insere ou altera e cada função que a sessão ou o visitante chama e que grava, ou confere o plano no
-- banco, ou está na lista de baixo com o motivo. Porta nova sem decisão reprova; linha da lista que já não é preciso também.
-- Não prova que a conferência está no lugar certo da função: isso é do plano-na-gravacao.sql e dos testes de cada frente.
BEGIN;
CREATE TEMP TABLE livre(porta text PRIMARY KEY, motivo text NOT NULL CHECK (length(motivo) > 15)) ON COMMIT DROP;
INSERT INTO livre(porta, motivo) VALUES
  -- leitura de contato da lista de clientes (20261124003661): grava só o registro de leitura por pessoa/dia (teto),
  -- que não depende do plano; a loja sem plano ainda atende quem já é cliente
  ('função brizu_contatos_das_fichas(uuid,uuid[])',
   'lê o contato das fichas (equipe); grava só o registro de leitura (teto), que não depende do plano'),
  ('função brizu_lista_de_clientes(uuid,text,text,jsonb,integer)',
   'lista e busca com contato (equipe); grava só o registro de leitura (teto), que não depende do plano'),
  ('função brizu_contas_de_fidelidade(uuid,text,integer)',
   'busca contas de fidelidade com contato; grava só o registro de leitura (teto), que não depende do plano'),
  ('função brizu_ficha_por_telefone(uuid,text)',
   'acha a ficha pelo telefone; grava só o registro de leitura (teto), que não depende do plano'),
  ('função brizu_clientes_que_sumiram(uuid,date,uuid,integer)',
   'lista de recuperação (gerência) com contato; entrou no teto em 20261124003662, grava só o registro de leitura, que não depende do plano'),
  ('função brizu_aceitar_termos(integer,text,uuid)',
   'é da conta da pessoa: o aceite dos termos'),
  ('função brizu_apagar_deste_aparelho()',
   'é da conta da pessoa, sem estabelecimento'),
  ('função brizu_aprovar_resgate(uuid,uuid,text[],text,boolean)',
   'resgate de conta, decidido pela plataforma'),
  ('função brizu_buscar_conta_guardada(text,text,text)',
   'resgate de conta, lido pela plataforma'),
  ('função brizu_cancelar_resgate_da_conta(uuid)',
   'é da conta da pessoa: ela cancela o resgate'),
  ('função brizu_codigo_deste_aparelho()',
   'é da conta da pessoa: confirma o aparelho'),
  ('função brizu_confirmar_resgate(uuid)',
   'resgate de conta, decidido pela plataforma'),
  ('função brizu_denuncia_agir(uuid,text,text)',
   'denúncia de perfil, decidida pela plataforma'),
  ('função brizu_desligar_google_sem_acesso(uuid,uuid)',
   'resgate de conta: só desliga um login'),
  ('função brizu_destaque_conceder(uuid,text,integer)',
   'destaque patrocinado, ativado pela plataforma sem depender do plano (decisão da dona)'),
  ('função brizu_destaque_configurar(boolean,integer,integer,integer,integer,integer)',
   'venda, vagas e preço do destaque, configurados pela plataforma'),
  ('função brizu_destaque_encerrar(uuid,text)',
   'destaque patrocinado, encerrado pela plataforma'),
  ('função brizu_devolver_conta_pela_plataforma(uuid,text[],text)',
   'resgate de conta, decidido pela plataforma'),
  ('função brizu_dominio_cadastrar(uuid,text)',
   'confere o plano por private.brizu_plano_tem_dominio (003755)'),
  ('função brizu_dominio_remover(uuid,uuid)',
   'retirar o próprio domínio vale também com o plano vencido'),
  ('função brizu_encerrar_resgate(uuid,text)',
   'resgate de conta, decidido pela plataforma'),
  ('função brizu_dispensar_comece_por_aqui(uuid)',
   'resposta do cadastro, não depende do plano'),
  ('função brizu_ficha_sinais(uuid[])',
   'lê a ficha; grava só o registro de quem abriu'),
  ('função brizu_gerar_codigo_de_indicacao(uuid)',
   'indicar outro estabelecimento não depende do plano'),
  ('função brizu_gravar_lista_do_resgate(text[])',
   'resgate de conta, mantido pela plataforma'),
  ('função brizu_informar_indicacao(uuid,text)',
   'dizer quem indicou não depende do plano'),
  ('função brizu_responder_cadastro(uuid,text,text,text)',
   'resposta do cadastro, não depende do plano'),
  ('função brizu_liberar_credencial(text,text)',
   'é da conta da pessoa, sem estabelecimento'),
  ('função brizu_perfil_esconder(uuid,boolean,text)',
   'denúncia de perfil, decidida pela plataforma'),
  ('função brizu_perfil_mostrar(uuid,text)',
   'denúncia de perfil, decidida pela plataforma'),
  ('função brizu_publicar_termos(timestamp with time zone,text,text,boolean,boolean)',
   'os termos são publicados pela plataforma'),
  ('função brizu_reconhecer_aparelho(text)',
   'é da conta da pessoa: reconhece o aparelho'),
  ('função brizu_reenviar_link_do_resgate(uuid)',
   'resgate de conta, decidido pela plataforma'),
  ('função brizu_registro_ler(uuid,uuid,uuid)',
   'lê o registro; grava só quem abriu'),
  ('função brizu_responder_aparelho(uuid,boolean)',
   'é da conta da pessoa: responde se foi ela'),
  ('função brizu_tirar_indicacao(uuid)',
   'retirar a indicação não depende do plano'),
  ('função abrir_pedido_de_midia_whatsapp(uuid,text,text,text,text,boolean)',
   'o gatilho do plano de whatsapp_media_pedidos confere'),
  ('função assume_conversation(uuid)',
   'só assume a conversa; responder nela exige plano'),
  ('função aviso_senha_redefinida(boolean)',
   'é da conta da pessoa, sem estabelecimento'),
  ('função book_appointment_customer(uuid,uuid,uuid,uuid,timestamp with time zone,timestamp with time zone,text,text,text,text)',
   'o gatilho brizu_agenda_exige_plano de appointments confere'),
  ('função brizu_assistente_publicar(uuid)',
   'liga o agendamento, e o gatilho do plano de shops confere'),
  ('função brizu_bloquear_ficha(uuid,text)',
   'proteção contra abuso: bloquear e desbloquear não dependem do plano'),
  ('função brizu_entrar_na_fila(uuid,date,uuid,uuid)',
   'recusa sem plano por brizu_fila_disponivel, e o gatilho a0_exige_plano da lista de espera confere'),
  ('função brizu_liberar_faltas(uuid)',
   'proteção contra abuso, como bloquear e desbloquear: não depende do plano'),
  ('função brizu_marcar_de_novo(uuid,uuid)',
   'marca pelas rotinas de sempre, e o gatilho brizu_agenda_exige_plano de appointments confere'),
  ('função brizu_comunicado_apagar_rascunho(uuid)',
   'comunicado do Brizu, escrito pela plataforma'),
  ('função brizu_comunicado_encerrar(uuid)',
   'comunicado do Brizu, escrito pela plataforma'),
  ('função brizu_comunicado_guardar(uuid,text,text,text,timestamp with time zone,timestamp with time zone,timestamp with time zone,text,text,boolean,boolean)',
   'comunicado do Brizu, escrito pela plataforma'),
  ('função brizu_comunicado_li(uuid,uuid)',
   'a dona diz que leu a mudança de contrato'),
  ('função brizu_comunicado_mudar_fim(uuid,timestamp with time zone)',
   'comunicado do Brizu, escrito pela plataforma'),
  ('função brizu_comunicado_publicar(uuid,boolean)',
   'comunicado do Brizu, escrito pela plataforma'),
  ('função brizu_confirmar_fuso_da_loja(uuid,text)',
   'dado do estabelecimento, livre como nome e endereço'),
  ('função brizu_confirmar_titular_da_ficha(uuid)',
   'LGPD: pedido do titular não depende do plano'),
  ('função brizu_contar_caixa(uuid,integer)',
   'contar faz parte de fechar o caixa, livre com plano vencido'),
  ('função brizu_criar_empresa(text,text,text[],text)',
   'o estabelecimento nasce aqui, com o teste grátis'),
  ('função brizu_criar_recorrencia(uuid,text,integer,timestamp with time zone[],timestamp with time zone[])',
   'o gatilho brizu_agenda_exige_plano de appointments confere cada repetição'),
  ('função brizu_definir_canal_de_aviso(text,text)',
   'preferência da conta da pessoa, sem estabelecimento'),
  ('função brizu_definir_inicio_pelo_profissional(uuid,boolean)',
   'o gatilho do plano de shops confere'),
  ('função brizu_definir_meta(uuid,uuid,date,integer,integer)',
   'private.brizu_exigir_metas_abertas, chamada nela, confere'),
  ('função brizu_definir_meu_consentimento(uuid,boolean,text)',
   'LGPD: a escolha é do cliente, não do estabelecimento'),
  ('função brizu_desfazer_confirmacao_do_titular(uuid)',
   'LGPD: pedido do titular não depende do plano'),
  ('função brizu_desfazer_falta(uuid,text)',
   'corrige um atendimento que já existe'),
  ('função brizu_cancelar_lancamento(uuid,text)',
   'private.brizu_mudar_lancamento, chamada nela, confere'),
  ('função brizu_corrigir_lancamento(uuid,integer,date,text,uuid,text,text)',
   'private.brizu_mudar_lancamento, chamada nela, confere'),
  ('função brizu_despesa_do_caixa(uuid,integer,text,uuid)',
   'brizu_movimentar_caixa, que tira o dinheiro da gaveta, confere'),
  ('função brizu_encerrar_bloqueio_semanal(uuid)',
   'só encerra o bloqueio que já existe'),
  ('função brizu_exportar_clientes(uuid,boolean)',
   'levar os próprios dados é livre; grava só o registro'),
  ('função brizu_exportar_para_o_contador(uuid,date,date)',
   'levar os próprios dados do estabelecimento é livre, mesmo com plano vencido; grava só o registro da exportação'),
  ('função brizu_conferir_importacao_de_clientes(uuid,jsonb)',
   'só lê a prévia da importação; recusa sem gestão e sem escrita (dz23_can_write) por brizu_exige_gestao_para_importar'),
  ('função brizu_importar_clientes(uuid,uuid,text,jsonb)',
   'cria só fichas novas; recusa sem gestão e sem escrita (dz23_can_write) por brizu_exige_gestao_para_importar'),
  ('função brizu_desfazer_importacao_de_clientes(uuid,uuid)',
   'desfazer um erro não exige plano; só apaga as fichas intocadas que a importação criou'),
  ('função brizu_nota_baixar(uuid,text)',
   'a nota já emitida é documento fiscal de quem a recebeu e do estabelecimento; grava só o registro de quem baixou'),
  ('função brizu_incluir_no_clube(uuid,uuid,uuid,text,uuid)',
   'private.brizu_clube_aceita_receber, chamada nela, confere'),
  ('função brizu_meus_consentimentos()',
   'LGPD: a leitura é do cliente, não do estabelecimento'),
  ('função brizu_trocar_fuso_da_loja(uuid,text,text)',
   'dado do estabelecimento, livre como nome e endereço'),
  ('função brizu_nao_chamar_mais(uuid,uuid)',
   'LGPD: registra que a pessoa não quer mensagens'),
  ('função brizu_prever_recorrencia(uuid,text,integer)',
   'é só a prévia; quem grava é brizu_criar_recorrencia'),
  ('função brizu_receber_clube(uuid,text,date,uuid)',
   'private.brizu_clube_aceita_receber, chamada nela, confere'),
  ('função brizu_repetir_metas(uuid,date)',
   'private.brizu_exigir_metas_abertas, chamada nela, confere'),
  ('função brizu_usar_sessao_do_pacote(uuid,uuid,uuid,uuid)',
   'consume_package_session, chamada nela, confere'),
  ('função cancel_appointment(uuid,text)',
   'cancelar encerra o que já estava marcado'),
  ('função cancelar_pedido_de_midia_whatsapp(uuid,uuid)',
   'desiste de um envio que já foi aberto'),
  ('função dz23_close_cash_session(uuid,integer,text)',
   'fecha o caixa que já estava aberto'),
  ('função enqueue_whatsapp_media(uuid,text,text,text)',
   'o gatilho do plano de whatsapp_messages confere'),
  ('função enqueue_whatsapp_reply(uuid,uuid,text,uuid)',
   'o gatilho do plano de whatsapp_messages confere'),
  ('função lgpd_denuncias_do_contato(text,boolean)',
   'pedido de titular, atendido pela plataforma'),
  ('função release_conversation(uuid)',
   'só solta a conversa que já foi assumida'),
  ('função switch_whatsapp_provider(uuid,text)',
   'o gatilho do plano de shops confere'),
  ('função brizu_avisar_atraso(uuid,integer,jsonb)',
   'atraso só muda o que já estava marcado, como o mover'),
  ('função brizu_definir_chaves_do_profissional(uuid,boolean,boolean,boolean,boolean)',
   'só liga ou desliga o que o profissional pode fazer'),
  ('função brizu_oferecer_novo_horario(uuid)',
   'ausência: avisa sobre horário que já estava marcado'),
  ('tabela shop_reviews UPDATE',
   'responder à avaliação é livre, e o cliente corrige a dele'),
  ('tabela shops UPDATE',
   'nome, telefone e endereço são livres; o que exige plano está no gatilho do plano');

CREATE FUNCTION pg_temp.confere_plano(_texto text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $f$
  SELECT coalesce(_texto ~ '(dz23_can_write|dz23_plan_state|brizu_loja_aceita_escrita|brizu_pode_encerrar|brizu_so_vencido|brizu_plano_acesso|brizu_exige_plano)\(', false)
$f$;

CREATE TEMP TABLE portas ON COMMIT DROP AS
WITH tabela AS (
  SELECT c.oid, c.relname, c.relrowsecurity
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
     AND (c.relname = 'shops' OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'shop_id' AND NOT a.attisdropped))
), modo AS (
  SELECT t.*, m.verbo, m.cmd, m.bit FROM tabela t CROSS JOIN (VALUES ('INSERT', 'a', 4), ('UPDATE', 'w', 16)) AS m(verbo, cmd, bit)
   WHERE has_any_column_privilege('authenticated', t.oid, m.verbo)
     AND (NOT t.relrowsecurity OR EXISTS (
       SELECT 1 FROM pg_policy p WHERE p.polrelid = t.oid AND p.polpermissive AND p.polcmd IN (m.cmd::"char", '*')
          AND (p.polroles @> ARRAY[0::oid] OR p.polroles @> ARRAY['authenticated'::regrole::oid])))
)
SELECT 'tabela ' || relname || ' ' || verbo AS porta,
       -- toda política que deixa gravar confere o plano, ou uma que restringe confere, ou um gatilho confere
       (modo.relrowsecurity AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = modo.oid AND p.polpermissive
                  AND p.polcmd IN (modo.cmd::"char", '*')
                  AND (p.polroles @> ARRAY[0::oid] OR p.polroles @> ARRAY['authenticated'::regrole::oid])
                  AND NOT pg_temp.confere_plano(pg_get_expr(coalesce(p.polwithcheck, p.polqual), p.polrelid))))
       OR EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = modo.oid AND NOT p.polpermissive AND p.polcmd IN (modo.cmd::"char", '*')
                  AND (p.polroles @> ARRAY[0::oid] OR p.polroles @> ARRAY['authenticated'::regrole::oid])
                  AND pg_temp.confere_plano(pg_get_expr(p.polwithcheck, p.polrelid)))
       OR EXISTS (SELECT 1 FROM pg_trigger g JOIN pg_proc f ON f.oid = g.tgfoid
                   WHERE g.tgrelid = modo.oid AND g.tgenabled = 'O' AND g.tgtype & modo.bit <> 0
                     AND g.tgqual IS NULL AND pg_temp.confere_plano(f.prosrc)) AS confere
  FROM modo
UNION ALL
SELECT 'função ' || f.oid::regprocedure::text, pg_temp.confere_plano(f.prosrc)
  FROM pg_proc f JOIN pg_namespace n ON n.oid = f.pronamespace
 WHERE n.nspname = 'public' AND f.prokind = 'f' AND f.prosecdef AND f.provolatile = 'v' AND f.prorettype <> 'trigger'::regtype
   AND (has_function_privilege('authenticated', f.oid, 'EXECUTE') OR has_function_privilege('anon', f.oid, 'EXECUTE'))
   AND f.prosrc ~* '\m(insert\s+into|update\s+(only\s+)?("?\w+"?\.)?"?\w+"?(\s+(as\s+)?\w+)?\s+set|private\.\w+\s*\()';

DO $$
DECLARE v text;
BEGIN
  IF (SELECT count(*) FROM portas WHERE porta LIKE 'tabela %') < 20 OR (SELECT count(*) FROM portas WHERE porta LIKE 'função %') < 40 THEN
    RAISE EXCEPTION 'FALHOU: a leitura do catálogo achou portas de menos (%); a consulta deixou de enxergar', (SELECT count(*) FROM portas);
  END IF;
  SELECT string_agg(porta, E'\n' ORDER BY porta) INTO v FROM portas WHERE NOT confere AND porta NOT IN (SELECT l.porta FROM livre l);
  IF v IS NOT NULL THEN
    RAISE EXCEPTION E'FALHOU: porta que grava sem decisão sobre o plano. Confira o plano no banco ou escreva o motivo na lista:\n%', v; END IF;
  SELECT string_agg(l.porta, E'\n' ORDER BY l.porta) INTO v FROM livre l
   WHERE NOT EXISTS (SELECT 1 FROM portas p WHERE p.porta = l.porta AND NOT p.confere);
  IF v IS NOT NULL THEN RAISE EXCEPTION E'FALHOU: sobra na lista (já confere, mudou de nome ou não existe mais):\n%', v; END IF;

  -- os gatilhos do plano deixam passar a sessão do próprio banco: nada que a API chama pode virar essa sessão. Agendar uma
  -- rotina só vale para o servidor e sem argumento: quem chama não escolhe o que a rotina faz
  SELECT string_agg(f.oid::regprocedure::text, E'\n') INTO v
    FROM pg_proc f JOIN pg_namespace n ON n.oid = f.pronamespace
    CROSS JOIN LATERAL (SELECT has_function_privilege('anon', f.oid, 'EXECUTE')
                            OR has_function_privilege('authenticated', f.oid, 'EXECUTE') AS pessoa,
                          has_function_privilege('service_role', f.oid, 'EXECUTE') AS servidor) q
   WHERE n.nspname IN ('public', 'private') AND (q.pessoa OR q.servidor)
     AND (f.prosrc ~* '\m(dblink|pg_background|postgres_fdw)|session\s+authorization|session_authorization'
          OR EXISTS (SELECT 1 FROM unnest(f.proconfig) c WHERE c ILIKE 'session_authorization%')
          OR (f.prosrc ~* 'cron\.(schedule|alter_job)' AND (q.pessoa OR f.pronargs > 0)));
  IF v IS NOT NULL THEN RAISE EXCEPTION E'FALHOU: função da API que pode gravar como a sessão do banco:\n%', v; END IF;
END $$;

-- e, numa função SECURITY DEFINER do dono do banco, a sessão continua sendo a da API
CREATE FUNCTION pg_temp.quem_e() RETURNS text LANGUAGE sql SECURITY DEFINER AS 'SELECT session_user::text';
SET SESSION AUTHORIZATION authenticator;
DO $$
DECLARE r text; v text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    EXECUTE 'SET LOCAL ROLE ' || r;
    v := pg_temp.quem_e();
    RESET ROLE;
    IF v <> 'authenticator' THEN RAISE EXCEPTION 'FALHOU: % grava como %', r, v; END IF;
  END LOOP;
END $$;
RESET SESSION AUTHORIZATION;
-- só superusuário troca a sessão (SET SESSION AUTHORIZATION), e quem se conecta pela API não é
DO $$
BEGIN
  IF (SELECT rolsuper FROM pg_roles WHERE rolname = 'authenticator') IS NOT FALSE THEN
    RAISE EXCEPTION 'FALHOU: a conexão da API é de superusuário e pode virar a sessão do banco'; END IF;
END $$;
SELECT 'toda porta que grava tem decisão sobre o plano: OK' AS resultado;
ROLLBACK;
