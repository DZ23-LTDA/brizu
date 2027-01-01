-- A nota fiscal chega a quem pagou, e a equipe baixa o XML e o PDF (R66, fatia 4).
--
--  - brizu_nota_baixar confere quem pede, registra e devolve o arquivo no mesmo comando: sem registro não há arquivo.
--    Equipe: dona, sócia, administração, gerência e recepção do estabelecimento da nota; profissional não, porque o
--    arquivo tem CPF e endereço. Cliente: só a conta dona da ficha, com o corte da ficha herdada (20261124003276). Quem
--    agendou para outra pessoa vê o recibo, não a nota.
--  - A nota de teste nunca aparece para o cliente, nem na exportação dos dados dele.
--  - A sessão aberta pelo suporte é recusada (20261124003453). Por isso as duas funções são da pessoa (auth.uid()), não do
--    servidor: com a chave dele, a sessão de quem pediu não apareceria.
--  - Número novo no WhatsApp com a MESMA conta antiga é da 20261124003378: aqui a conta é a mesma, e o corte não a separa.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regprocedure('private.brizu_em_suporte()') IS NULL THEN
    RAISE EXCEPTION 'Falta private.brizu_em_suporte(). Aplique antes a 20261124003453: sem ela, o suporte baixaria a nota do cliente.';
  END IF;
END $$;

-- O número que o órgão deu, lido do XML pelo servidor. Vazio = o XML não trouxe, ou trouxe algo que não é número.
ALTER TABLE private.brizu_nota_arquivos ADD COLUMN numero text CHECK (numero ~ '^[0-9]{1,15}$');

CREATE TABLE private.brizu_nota_downloads (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nota_id uuid NOT NULL REFERENCES private.brizu_notas(id) ON DELETE CASCADE,
  quem uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  tipo text NOT NULL CHECK (tipo IN ('xml', 'pdf')),
  como text NOT NULL CHECK (como IN ('equipe', 'cliente')),
  baixada_em timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE private.brizu_nota_downloads IS
  'Quem baixou cada arquivo de nota, e quando (20261124003603). Sai com 12 meses, em private.brizu_descartar_vencidos().';
CREATE INDEX brizu_nota_downloads_da_nota ON private.brizu_nota_downloads (nota_id);
CREATE INDEX brizu_nota_downloads_de_quem ON private.brizu_nota_downloads (quem, baixada_em);
CREATE INDEX brizu_nota_downloads_vencidos ON private.brizu_nota_downloads (baixada_em);
REVOKE ALL ON TABLE private.brizu_nota_downloads FROM PUBLIC, anon, authenticated, service_role;

-- As notas de verdade que são desta conta.
CREATE FUNCTION private.brizu_notas_do_titular(_quem uuid)
RETURNS TABLE(id uuid, agendamento_id uuid, estabelecimento text, numero text, emitida_em timestamptz, dia_do_servico date,
              valor_centavos integer, estado text, tem_xml boolean, tem_pdf boolean, nome_na_nota text, cpf_ou_cnpj text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT n.id, c.appointment_id, s.name, a.numero, n.emitida_em, n.dia_do_servico, n.valor_centavos, n.estado,
         a.xml IS NOT NULL, a.pdf IS NOT NULL, n.nome_na_nota, n.cpf_ou_cnpj
    FROM public.clients f
    JOIN private.brizu_notas n ON n.client_id = f.id
    -- a comanda que passou para outra ficha depois da nota não mostra a nota a ninguém
    JOIN public.comandas c ON c.id = n.comanda_id AND c.client_id = f.id
    JOIN public.shops s ON s.id = n.shop_id
    LEFT JOIN public.appointments ap ON ap.id = c.appointment_id
    LEFT JOIN private.brizu_nota_arquivos a ON a.nota_id = n.id
   WHERE (f.auth_user_id = _quem OR f.user_id = _quem)
     AND n.ambiente = 'producao' AND n.estado IN ('emitida', 'cancelada')
     -- a nota pedida hoje de um atendimento antigo é de quem foi atendido: vale a data mais antiga
     AND least(n.pedida_em, c.opened_at, c.created_at, ap.created_at) >= private.brizu_ficha_corte(f.id, _quem);
$$;
REVOKE ALL ON FUNCTION private.brizu_notas_do_titular(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- As notas da conta que chama, para o histórico e para a exportação (_com_downloads), que leva também o nome e o documento da nota. ok = false: suporte, ou sem conta.
CREATE FUNCTION public.brizu_minhas_notas(_com_downloads boolean DEFAULT false)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT CASE WHEN private.brizu_em_suporte() IS NOT FALSE OR auth.uid() IS NULL
    THEN '{"ok": false, "notas": [], "downloads": []}'::jsonb
    ELSE jsonb_build_object(
      'ok', true,
      'notas', coalesce((SELECT jsonb_agg(to_jsonb(n) - CASE WHEN _com_downloads THEN '{}'::text[] ELSE '{nome_na_nota,cpf_ou_cnpj}' END
                                            ORDER BY n.emitida_em DESC, n.id)
                           FROM private.brizu_notas_do_titular(auth.uid()) n), '[]'::jsonb),
      'downloads', coalesce((SELECT jsonb_agg(d.baixada_em ORDER BY d.baixada_em DESC)
                               FROM private.brizu_nota_downloads d
                              WHERE _com_downloads AND d.quem = auth.uid()), '[]'::jsonb)) END;
$$;

-- O XML em texto, ou o PDF em base64. "nao_encontrada" para tudo que a pessoa não pode ver, exista ou não.
CREATE FUNCTION public.brizu_nota_baixar(_nota_id uuid, _tipo text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  -- por hora, por pessoa, somando os estabelecimentos
  c_limite constant integer := 60;
  v_quem constant uuid := auth.uid();
  n private.brizu_notas%ROWTYPE;
  v_como text;
  v_numero text;
  v_conteudo text;
BEGIN
  IF private.brizu_em_suporte() IS NOT FALSE OR v_quem IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'porque', 'nao_encontrada');
  END IF;
  SELECT * INTO n FROM private.brizu_notas x WHERE x.id = _nota_id;
  v_como := CASE
    WHEN n.id IS NULL OR _tipo IS NULL OR _tipo NOT IN ('xml', 'pdf') THEN NULL
    WHEN public.is_shop_staff(n.shop_id, v_quem) THEN 'equipe'
    WHEN EXISTS (SELECT 1 FROM private.brizu_notas_do_titular(v_quem) t WHERE t.id = n.id) THEN 'cliente' END;
  IF v_como IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'porque', 'nao_encontrada');
  END IF;

  SELECT a.numero, CASE _tipo WHEN 'xml' THEN a.xml ELSE encode(a.pdf, 'base64') END
    INTO v_numero, v_conteudo
    FROM private.brizu_nota_arquivos a WHERE a.nota_id = n.id;
  IF v_conteudo IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'porque', 'sem_arquivo');
  END IF;

  -- dois pedidos juntos da mesma pessoa esperam um pelo outro: o limite não se fura em paralelo
  PERFORM pg_advisory_xact_lock(hashtextextended('nota.baixar:' || v_quem, 0));
  IF (SELECT count(*) FROM private.brizu_nota_downloads d
       WHERE d.quem = v_quem AND d.baixada_em > now() - interval '1 hour') >= c_limite THEN
    RETURN jsonb_build_object('ok', false, 'porque', 'limite');
  END IF;
  INSERT INTO private.brizu_nota_downloads (nota_id, quem, tipo, como) VALUES (n.id, v_quem, _tipo, v_como);
  RETURN jsonb_build_object('ok', true, 'conteudo', v_conteudo, 'numero', v_numero, 'de_teste', n.ambiente <> 'producao');
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_minhas_notas(boolean), public.brizu_nota_baixar(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_minhas_notas(boolean), public.brizu_nota_baixar(uuid, text) TO authenticated;

-- Igual à da 20261124003601, com o número. Ele entra só junto do XML que ficou guardado.
DROP FUNCTION public.brizu_nota_guardar(uuid, text, text);
CREATE FUNCTION public.brizu_nota_guardar(_id uuid, _xml text, _pdf_base64 text, _numero text DEFAULT NULL)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  UPDATE private.brizu_nota_arquivos a
     SET numero = CASE WHEN a.xml IS NULL AND _xml IS NOT NULL AND _numero ~ '^[0-9]{1,15}$' THEN _numero ELSE a.numero END,
         xml = coalesce(a.xml, _xml), pdf = coalesce(a.pdf, decode(_pdf_base64, 'base64'))
   WHERE a.nota_id = _id;
$$;
REVOKE ALL ON FUNCTION public.brizu_nota_guardar(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_nota_guardar(uuid, text, text, text) TO service_role;

-- Igual à da 20261124003601, com o id, o número e quais arquivos já chegaram.
CREATE OR REPLACE FUNCTION public.brizu_nota_ver(_shop_id uuid, _comanda_id uuid, _quem uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT jsonb_build_object(
    'usa_emissor', EXISTS (SELECT 1 FROM private.brizu_emissor_da_loja e WHERE e.shop_id = _shop_id),
    'recusa', q.recusa, 'valor_centavos', q.valor_centavos,
    'nota', (
      SELECT jsonb_build_object('estado', n.estado, 'motivo', n.motivo, 'detalhe', n.detalhe, 'de_teste', n.ambiente <> 'producao',
                                'valor_centavos', n.valor_centavos, 'mudou_em', n.mudou_em, 'id', n.id, 'numero', a.numero,
                                'tem_xml', a.xml IS NOT NULL, 'tem_pdf', a.pdf IS NOT NULL)
        FROM private.brizu_notas n LEFT JOIN private.brizu_nota_arquivos a ON a.nota_id = n.id
       WHERE n.comanda_id = _comanda_id
       ORDER BY n.pedida_em DESC, n.estado <> 'recusada' DESC LIMIT 1))
    FROM public.comandas c, private.brizu_nota_conta(c.id) q
   WHERE c.id = _comanda_id AND c.shop_id = _shop_id AND public.is_shop_staff(_shop_id, _quem);
$$;

-- O registro de downloads vence em 12 meses, na lista do descarte que já roda de hora em hora (20261124003382).
-- Acrescenta a linha à definição EM VIGOR: 3432, 3433, 3434 e 3445 também somam prazos nela, e todos continuam.
-- a troca é na definição que estiver no banco, e falha se o trecho não aparecer exatamente uma vez. Nesta forma ela é lida
-- também por tests/support/schema-brizu.ts
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '20261124003603: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar('private.brizu_descartar_vencidos(integer)',
  $de$('public.error_logs', 'created_at < pg_catalog.now() - interval ''90 days'''),$de$,
  $para$('public.error_logs', 'created_at < pg_catalog.now() - interval ''90 days'''),
      ('private.brizu_nota_downloads', 'baixada_em < pg_catalog.now() - interval ''12 months'''),$para$);
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

NOTIFY pgrst, 'reload schema';
COMMIT;
