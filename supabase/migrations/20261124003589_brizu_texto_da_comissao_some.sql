-- O texto livre das comissões e do histórico some com a ficha do cliente e com o profissional que sai.
--
-- Ficavam depois da anonimização o motivo da comissão tirada por serviço devolvido (003559), o questionamento e a resposta
-- (003474), o pedido e a resposta (003516), e o motivo de desfazer a conclusão (003540) e a chegada (001970).
-- Some o texto. Valor, data, situação e quem decidiu ficam; o que estava aberto continua aberto e se responde.
-- Os marcadores são os que já existem: 'Apagado' nas comissões, '[removido]' no que se desfaz no horário.
-- O escrito depois, sobre atendimento de ficha já anonimizada, nem chega a ser gravado, como na 003524.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
    LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

-- 1) o que já foi escrito
CREATE FUNCTION private.brizu_tirar_textos_da_ficha(_client_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_comissoes uuid[];
BEGIN
  -- a do atendimento, a do serviço da comanda, a da sessão de pacote (que pode não ter atendimento) e a do clube, e as diferenças
  WITH origem AS (
    SELECT c.id FROM public.appointments AS a JOIN public.commissions AS c ON c.appointment_id = a.id
     WHERE a.client_id = _client_id
    UNION
    SELECT c.id FROM public.comandas AS k JOIN public.comanda_items AS i ON i.comanda_id = k.id
      JOIN public.commissions AS c ON c.comanda_item_id = i.id
     WHERE k.client_id = _client_id
    UNION
    SELECT c.id FROM public.client_packages AS cp JOIN public.commissions AS c ON c.client_package_id = cp.id
     WHERE cp.client_id = _client_id
    UNION
    SELECT c.id FROM public.subscriptions AS s JOIN public.commissions AS c ON c.subscription_id = s.id
     WHERE s.client_id = _client_id
  )
  SELECT array_agg(t.id) INTO v_comissoes
    FROM (SELECT o.id FROM origem AS o
          UNION SELECT d.id FROM origem AS o JOIN public.commissions AS d ON d.diferenca_de = o.id) AS t;

  UPDATE private.brizu_comissoes_devolvidas AS x SET motivo = 'Apagado' WHERE x.comissao_id = ANY (v_comissoes);
  UPDATE private.brizu_questionamentos_de_comissao AS q
     SET texto = CASE WHEN q.texto IS NOT NULL THEN 'Apagado' END, resposta = CASE WHEN q.resposta IS NOT NULL THEN 'Apagado' END
   WHERE q.commission_id = ANY (v_comissoes);
  UPDATE private.brizu_pedidos_de_comissao AS p
     SET texto = CASE WHEN p.texto IS NOT NULL THEN 'Apagado' END, resposta = CASE WHEN p.resposta IS NOT NULL THEN 'Apagado' END
    FROM public.appointments AS a WHERE a.id = p.appointment_id AND a.client_id = _client_id;
  -- só o que alguém digitou; "atraso de 15 min" e a troca de serviço são escritos pelo sistema
  UPDATE public.appointment_status_history AS h SET motivo = '[removido]'
    FROM public.appointments AS a
   WHERE a.id = h.appointment_id AND a.client_id = _client_id AND h.motivo IS NOT NULL
     AND (h.origem = 'desfazer_conclusao' OR h.evento = 'desfazer_chegada');
END;
$$;
COMMENT ON FUNCTION private.brizu_tirar_textos_da_ficha(uuid) IS
  'LGPD: apaga o texto livre das comissões e do histórico dos atendimentos de uma ficha. Valor, data, situação e quem decidiu ficam.';
REVOKE ALL ON FUNCTION private.brizu_tirar_textos_da_ficha(uuid) FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar('private.brizu_motivo_da_devolucao_some()',
$de$  RETURN NULL;
$de$,
$para$  PERFORM private.brizu_tirar_textos_da_ficha(NEW.id);
  RETURN NULL;
$para$);

-- 2) a anonimização prende os atendimentos, as comandas, os pacotes e os clubes, por id, antes de mexer em qualquer um: quem está escrevendo termina
-- primeiro, e quem vier depois encontra a ficha anonimizada. A 003524 já prende os atendimentos
SELECT pg_temp.trocar('public.lgpd_anonimizar_ficha(uuid, uuid)',
$de$    v_fone := private.brizu_cadastro_fone_nacional(v_ficha.phone);
$de$,
$para$    PERFORM 1 FROM public.appointments AS a WHERE a.client_id = v_ficha.id ORDER BY a.id FOR UPDATE;
    v_fone := private.brizu_cadastro_fone_nacional(v_ficha.phone);
$para$)
 WHERE strpos(pg_get_functiondef('public.lgpd_anonimizar_ficha(uuid, uuid)'::regprocedure),
              'FROM public.appointments AS a WHERE a.client_id = v_ficha.id ORDER BY a.id FOR UPDATE') = 0;
SELECT pg_temp.trocar('public.lgpd_anonimizar_ficha(uuid, uuid)',
$de$    v_fone := private.brizu_cadastro_fone_nacional(v_ficha.phone);
$de$,
$para$    PERFORM 1 FROM public.comandas AS k WHERE k.client_id = v_ficha.id ORDER BY k.id FOR UPDATE;
    PERFORM 1 FROM public.client_packages AS cp WHERE cp.client_id = v_ficha.id ORDER BY cp.id FOR UPDATE;
    PERFORM 1 FROM public.subscriptions AS s WHERE s.client_id = v_ficha.id ORDER BY s.id FOR UPDATE;
    v_fone := private.brizu_cadastro_fone_nacional(v_ficha.phone);
$para$);

-- 3) o escrito depois
CREATE FUNCTION private.brizu_ficha_ja_anonimizada(_appointment_id uuid, _comissao_id uuid DEFAULT NULL) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_atendimento uuid := _appointment_id;
  v_comanda uuid;
  v_pacote uuid;
  v_clube uuid;
BEGIN
  IF _comissao_id IS NOT NULL THEN
    SELECT o.appointment_id, i.comanda_id, o.client_package_id, o.subscription_id INTO v_atendimento, v_comanda, v_pacote, v_clube
      FROM public.commissions AS c
      JOIN public.commissions AS o ON o.id = coalesce(c.diferenca_de, c.id)
      LEFT JOIN public.comanda_items AS i ON i.id = o.comanda_item_id
     WHERE c.id = _comissao_id;
  END IF;
  -- espera a anonimização em curso e segura a próxima até o texto estar gravado
  PERFORM 1 FROM public.appointments AS a WHERE a.id = v_atendimento FOR KEY SHARE;
  PERFORM 1 FROM public.comandas AS k WHERE k.id = v_comanda FOR KEY SHARE;
  PERFORM 1 FROM public.client_packages AS cp WHERE cp.id = v_pacote FOR KEY SHARE;
  PERFORM 1 FROM public.subscriptions AS s WHERE s.id = v_clube FOR KEY SHARE;
  RETURN EXISTS (SELECT 1 FROM public.clients AS c
                  WHERE c.anonimizada_em IS NOT NULL
                    AND c.id IN (SELECT a.client_id FROM public.appointments AS a WHERE a.id = v_atendimento
                                 UNION ALL SELECT k.client_id FROM public.comandas AS k WHERE k.id = v_comanda
                                 UNION ALL SELECT cp.client_id FROM public.client_packages AS cp WHERE cp.id = v_pacote
                                 UNION ALL SELECT s.client_id FROM public.subscriptions AS s WHERE s.id = v_clube));
END;
$$;
COMMENT ON FUNCTION private.brizu_ficha_ja_anonimizada(uuid, uuid) IS
  'LGPD: prende o atendimento, a comanda, o pacote ou o clube e diz se a ficha do cliente já foi anonimizada. Falso quando não há ficha.';
REVOKE ALL ON FUNCTION private.brizu_ficha_ja_anonimizada(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_texto_sem_ficha() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_apagada boolean;
BEGIN
  -- comparações separadas: cada tabela só tem as próprias colunas
  IF TG_TABLE_NAME IN ('appointment_status_history', 'brizu_pedidos_de_comissao') THEN
    v_apagada := private.brizu_ficha_ja_anonimizada(NEW.appointment_id);
  ELSIF TG_TABLE_NAME = 'brizu_comissoes_devolvidas' THEN
    v_apagada := private.brizu_ficha_ja_anonimizada(NULL, NEW.comissao_id);
  ELSE
    v_apagada := private.brizu_ficha_ja_anonimizada(NULL, NEW.commission_id);
  END IF;
  IF NOT v_apagada THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'appointment_status_history' THEN
    NEW.motivo := '[removido]';
  ELSIF TG_TABLE_NAME = 'brizu_comissoes_devolvidas' THEN
    NEW.motivo := 'Apagado';
  ELSE
    NEW.texto := CASE WHEN NEW.texto IS NOT NULL THEN 'Apagado' END;
    NEW.resposta := CASE WHEN NEW.resposta IS NOT NULL THEN 'Apagado' END;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_texto_sem_ficha() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER brizu_texto_sem_ficha BEFORE INSERT OR UPDATE OF motivo ON private.brizu_comissoes_devolvidas
  FOR EACH ROW WHEN (NEW.motivo <> 'Apagado') EXECUTE FUNCTION private.brizu_texto_sem_ficha();
CREATE TRIGGER brizu_texto_sem_ficha BEFORE INSERT OR UPDATE OF texto, resposta ON private.brizu_questionamentos_de_comissao
  FOR EACH ROW WHEN (NEW.texto <> 'Apagado' OR NEW.resposta <> 'Apagado') EXECUTE FUNCTION private.brizu_texto_sem_ficha();
CREATE TRIGGER brizu_texto_sem_ficha BEFORE INSERT OR UPDATE OF texto, resposta ON private.brizu_pedidos_de_comissao
  FOR EACH ROW WHEN (NEW.texto <> 'Apagado' OR NEW.resposta <> 'Apagado') EXECUTE FUNCTION private.brizu_texto_sem_ficha();
CREATE TRIGGER brizu_texto_sem_ficha BEFORE INSERT OR UPDATE OF motivo ON public.appointment_status_history
  FOR EACH ROW WHEN (NEW.motivo <> '[removido]' AND (NEW.origem = 'desfazer_conclusao' OR NEW.evento = 'desfazer_chegada'))
  EXECUTE FUNCTION private.brizu_texto_sem_ficha();

-- quem escreve sobre a comissão prende o atendimento antes dela, como quem desfaz a conclusão e quem anonimiza: sem impasse
SELECT pg_temp.trocar('public.brizu_questionar_comissao(uuid, text, text)',
$de$  PERFORM 1 FROM public.commissions c WHERE c.id = _commission_id FOR NO KEY UPDATE;
$de$,
$para$  PERFORM private.brizu_ficha_ja_anonimizada(NULL, _commission_id);
  PERFORM 1 FROM public.commissions c WHERE c.id = _commission_id FOR NO KEY UPDATE;
$para$);
SELECT pg_temp.trocar('public.brizu_manter_comissao(bigint, text)',
$de$  UPDATE private.brizu_questionamentos_de_comissao q
$de$,
$para$  PERFORM private.brizu_ficha_ja_anonimizada(NULL, q.commission_id)
     FROM private.brizu_questionamentos_de_comissao q WHERE q.id = _questionamento_id;
  UPDATE private.brizu_questionamentos_de_comissao q
$para$);
SELECT pg_temp.trocar('public.brizu_corrigir_comissao(uuid, integer, text)',
$de$  -- a original e as diferenças dela, na ordem em que$de$,
$para$  PERFORM private.brizu_ficha_ja_anonimizada(NULL, _commission_id);
  -- a original e as diferenças dela, na ordem em que$para$);
SELECT pg_temp.trocar('public.brizu_tirar_comissao_devolvida(uuid, text, bigint, text)',
$de$  SELECT x.* INTO c FROM public.commissions AS x WHERE x.id = _comissao_id FOR UPDATE;
$de$,
$para$  PERFORM private.brizu_ficha_ja_anonimizada(NULL, _comissao_id);
  SELECT x.* INTO c FROM public.commissions AS x WHERE x.id = _comissao_id FOR UPDATE;
$para$);

-- 4) o profissional que exclui a conta: o que ele perguntou e o que responderam a ele
CREATE FUNCTION private.brizu_tirar_textos_do_profissional(_professional_id uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  UPDATE private.brizu_questionamentos_de_comissao AS q
     SET texto = CASE WHEN q.texto IS NOT NULL THEN 'Apagado' END, resposta = CASE WHEN q.resposta IS NOT NULL THEN 'Apagado' END
    FROM public.commissions AS c WHERE c.id = q.commission_id AND c.professional_id = _professional_id;
  UPDATE private.brizu_pedidos_de_comissao AS p
     SET texto = CASE WHEN p.texto IS NOT NULL THEN 'Apagado' END, resposta = CASE WHEN p.resposta IS NOT NULL THEN 'Apagado' END
   WHERE p.professional_id = _professional_id;
$$;
COMMENT ON FUNCTION private.brizu_tirar_textos_do_profissional(uuid) IS
  'LGPD: apaga as perguntas e os pedidos de comissão de um profissional, e as respostas. O que estava aberto continua aberto.';
REVOKE ALL ON FUNCTION private.brizu_tirar_textos_do_profissional(uuid) FROM PUBLIC, anon, authenticated, service_role;
SELECT pg_temp.trocar('private.brizu_tirar_dados_do_profissional(uuid, uuid)',
$de$  UPDATE private.brizu_gorjetas AS g SET profissional_nome = 'Profissional que saiu'
$de$,
$para$  PERFORM private.brizu_tirar_textos_do_profissional(f) FROM private.brizu_fichas_da_conta(_user_id) AS f;
  UPDATE private.brizu_gorjetas AS g SET profissional_nome = 'Profissional que saiu'
$para$);

-- 5) quem já tinha saído antes desta migração. A ficha de profissional que passou a outra conta é de quem está nela
SELECT private.brizu_tirar_textos_do_profissional(s.professional_id)
  FROM private.brizu_nomes_de_quem_saiu AS s JOIN public.professionals AS pr ON pr.id = s.professional_id AND pr.user_id IS NULL;
SELECT private.brizu_tirar_textos_da_ficha(c.id) FROM public.clients AS c WHERE c.anonimizada_em IS NOT NULL ORDER BY c.id;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
