-- Histórico do atendimento para a equipe, sem vazamento entre colegas.
--
-- O histórico (appointment_status_history: quem mudou o status, quem registrou a chegada, quem desfez a falta)
-- era legível por QUALQUER membro da loja (política "equipe le historico de status", is_shop_member): o
-- profissional lia o histórico dos atendimentos dos colegas, e o nome de quem fez (feito_por é um uuid) não era
-- legível pelo cliente da API. Nenhuma tela lia a tabela direto (conferido: nada em src, supabase/functions,
-- scripts; as funções que a leem são todas SECURITY DEFINER e não dependem da política).
--
-- Agora:
--   * a política de SELECT direto fica só para quem OPERA a agenda (a dona e os membros owner/admin/manager/
--     reception da loja, a mesma regra de brizu_operador_da_agenda e da política dos atendimentos);
--   * brizu_historico_do_atendimento(_appointment_id) é o caminho da tela: devolve até 50 linhas do atendimento,
--     em ordem cronológica, com o NOME de quem fez (profiles.full_name; sem nome, "Equipe"; nunca o uuid; sem
--     ator, NULL = sistema ou servidor), só ao operador da loja OU ao profissional DO atendimento. Quem não vê e
--     o atendimento que não existe recebem o mesmo resultado (zero linhas): sem oráculo.
-- Rollback: docs/deploy/rollback/20261124003005-desfaz-historico-do-atendimento.sql.
BEGIN;

DROP POLICY IF EXISTS "equipe le historico de status" ON public.appointment_status_history;
DROP POLICY IF EXISTS "operadores leem historico de status" ON public.appointment_status_history;
CREATE POLICY "operadores leem historico de status" ON public.appointment_status_history
  FOR SELECT TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.shops shop
             WHERE shop.id = appointment_status_history.shop_id
               AND shop.owner_id = (SELECT auth.uid()))
    OR EXISTS (SELECT 1 FROM public.shop_members member
                WHERE member.shop_id = appointment_status_history.shop_id
                  AND member.user_id = (SELECT auth.uid())
                  AND member.role = ANY (ARRAY['owner', 'admin', 'manager', 'reception']::public.member_role[]))
  );

COMMENT ON TABLE public.appointment_status_history IS
  'Histórico de status e check-in dos atendimentos (gatilho brizu_registra_historico_status). feito_por: auth.uid() ou o ator informado pela função; NULL = servidor/sistema. Leitura direta só de quem opera a agenda da loja; a tela lê por brizu_historico_do_atendimento (operador ou o profissional do atendimento, com o nome de quem fez).';

CREATE OR REPLACE FUNCTION public.brizu_historico_do_atendimento(_appointment_id uuid)
RETURNS TABLE (
  criado_em timestamptz,
  evento text,
  de text,
  para text,
  quem text,
  quem_e_cliente boolean,
  origem text,
  motivo text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT ultimas.criado_em, ultimas.evento, ultimas.de, ultimas.para, ultimas.quem, ultimas.quem_e_cliente,
           ultimas.origem, ultimas.motivo
    FROM (
      SELECT h.criado_em, h.evento, h.de::text AS de, h.para::text AS para,
             CASE WHEN h.feito_por IS NULL THEN NULL
                  ELSE coalesce(nullif(btrim(p.full_name), ''), 'Equipe') END AS quem,
             -- quem fez é o CLIENTE deste atendimento: a conta dona da ficha, ou a que agendou logada. Não deduz
             -- por exclusão da equipe (quem saiu da equipe depois deixaria de ser membro e viraria "cliente")
             coalesce(
               h.feito_por IS NOT NULL
               AND (coalesce(a.agendado_por = h.feito_por, false)
                    OR EXISTS (SELECT 1 FROM public.clients c
                                WHERE c.id = a.client_id
                                  AND (c.user_id = h.feito_por OR c.auth_user_id = h.feito_por))),
               false) AS quem_e_cliente,
             h.origem, h.motivo, h.id
        FROM public.appointments a
        JOIN public.appointment_status_history h ON h.appointment_id = a.id
        LEFT JOIN public.profiles p ON p.id = h.feito_por
       WHERE a.id = _appointment_id
         AND auth.uid() IS NOT NULL
         AND (public.brizu_operador_da_agenda(a.shop_id, auth.uid())
              OR public.brizu_profissional_do_atendimento(a.id, auth.uid()))
       ORDER BY h.criado_em DESC, h.id DESC
       LIMIT 50
    ) AS ultimas
   ORDER BY ultimas.criado_em ASC, ultimas.id ASC;
$$;

COMMENT ON FUNCTION public.brizu_historico_do_atendimento(uuid) IS
  'Histórico do atendimento (até 50 linhas, em ordem cronológica) com o nome de quem fez; só o operador da loja ou o profissional DO atendimento veem; os demais, e o atendimento inexistente, recebem zero linhas. Nunca devolve o uuid do ator; quem_e_cliente diz se quem fez é o cliente do atendimento (a conta dona da ficha ou a que agendou logada); quem saiu da equipe aparece só com o nome.';

REVOKE ALL ON FUNCTION public.brizu_historico_do_atendimento(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_historico_do_atendimento(uuid) TO authenticated;

COMMIT;
