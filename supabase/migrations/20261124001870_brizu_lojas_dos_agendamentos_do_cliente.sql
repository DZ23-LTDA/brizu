-- Nomes de loja, serviço e profissional nos agendamentos do próprio cliente.
--
-- As telas do cliente (/app, /app/historico) leem o nome do serviço e do
-- profissional por public.client_booked_services e
-- public.client_booked_professionals, que eram security_invoker. A RLS de
-- public.services e public.professionals só deixa a EQUIPE da loja ler
-- ("Srv: members read", "Pro: members read"), então as duas voltavam VAZIAS
-- para um cliente que não é membro da loja (provado no banco local: cliente
-- puro com 1 agendamento visível via 0 linhas nas duas). O nome da loja vinha
-- de public.marketplace_shops, que só traz loja visível, com plano ativo e
-- pronta para agendar: loja fora da vitrine sumia do histórico.
--
-- Agora as três views rodam com os direitos da dona (security_invoker=false)
-- DE PROPÓSITO, como marketplace_shops, public_services e public_professionals:
--   * a posse fica no filtro: só linhas ligadas a agendamentos do PRÓPRIO
--     cliente, por public.eh_cliente_do_usuario(a.client_id) (auth.uid(), os
--     dois vínculos da ficha: auth_user_id e user_id);
--   * security_barrier=true: um filtro do chamador não roda antes do da view;
--   * só colunas id, shop_id e name (loja: id e name); nada de preço,
--     telefone ou dado interno;
--   * SELECT só para authenticated e service_role; anon e PUBLIC sem acesso.
-- A consulta parte das fichas do PRÓPRIO usuário (índices de clients por
-- auth_user_id e user_id), passa pelos agendamentos dessas fichas
-- (appt_client_idx) e só então chega a loja, serviço ou profissional pela
-- chave: o custo acompanha o histórico do cliente, não o volume global. O
-- pré-filtro por auth.uid() só ESTREITA; quem decide a posse continua sendo
-- eh_cliente_do_usuario (predicado único, ver o comentário dela).
-- Ficha, agendamento e serviço/profissional têm de ser da MESMA loja: as
-- chaves estrangeiras de appointments são independentes, e um agendamento
-- incoerente (legado, importação) não pode levar ao cliente o nome de um
-- recurso de outra loja por uma view que roda com os direitos da dona.
-- Outro cliente, a equipe sem agendamento como cliente e anon não veem nada.

-- tudo ou nada (o CI aplica com psql -f simples, sem transação em volta)
BEGIN;

-- serviços e profissionais: mesmas colunas, agora definer e partindo das fichas
CREATE OR REPLACE VIEW public.client_booked_services WITH (security_barrier='true', security_invoker='false') AS
 SELECT s.id,
    s.shop_id,
    s.name
   FROM public.services s
  WHERE (s.id, s.shop_id) IN (
     SELECT a.service_id, a.shop_id FROM public.appointments a
       JOIN public.clients c ON c.id = a.client_id AND c.shop_id = a.shop_id
      WHERE (c.auth_user_id = (SELECT auth.uid()) OR c.user_id = (SELECT auth.uid()))
        AND public.eh_cliente_do_usuario(c.id));

CREATE OR REPLACE VIEW public.client_booked_professionals WITH (security_barrier='true', security_invoker='false') AS
 SELECT p.id,
    p.shop_id,
    p.name
   FROM public.professionals p
  WHERE (p.id, p.shop_id) IN (
     SELECT a.professional_id, a.shop_id FROM public.appointments a
       JOIN public.clients c ON c.id = a.client_id AND c.shop_id = a.shop_id
      WHERE (c.auth_user_id = (SELECT auth.uid()) OR c.user_id = (SELECT auth.uid()))
        AND public.eh_cliente_do_usuario(c.id));

-- lojas: nova
CREATE VIEW public.client_booked_shops WITH (security_barrier='true', security_invoker='false') AS
 SELECT s.id,
    s.name
   FROM public.shops s
  WHERE s.id IN (
     SELECT a.shop_id FROM public.appointments a
       JOIN public.clients c ON c.id = a.client_id AND c.shop_id = a.shop_id
      WHERE (c.auth_user_id = (SELECT auth.uid()) OR c.user_id = (SELECT auth.uid()))
        AND public.eh_cliente_do_usuario(c.id));

COMMENT ON VIEW public.client_booked_services IS
  'Id, loja e nome dos serviços dos agendamentos do usuário logado como cliente (eh_cliente_do_usuario). Roda com os direitos da dona (security_invoker=false) de propósito: a RLS de services só libera a equipe; a posse está no filtro por auth.uid(). security_barrier=true.';
COMMENT ON VIEW public.client_booked_professionals IS
  'Id, loja e nome dos profissionais dos agendamentos do usuário logado como cliente (eh_cliente_do_usuario). Roda com os direitos da dona (security_invoker=false) de propósito: a RLS de professionals só libera a equipe; a posse está no filtro por auth.uid(). security_barrier=true.';
COMMENT ON VIEW public.client_booked_shops IS
  'Id e nome das lojas em que o usuário logado tem agendamento como cliente (eh_cliente_do_usuario), mesmo fora da vitrine. Roda com os direitos da dona (security_invoker=false) de propósito: a RLS de shops só libera a equipe; a posse está no filtro por auth.uid(). security_barrier=true.';

REVOKE ALL ON TABLE public.client_booked_services FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.client_booked_professionals FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.client_booked_shops FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.client_booked_services TO authenticated;
GRANT SELECT ON TABLE public.client_booked_professionals TO authenticated;
GRANT SELECT ON TABLE public.client_booked_shops TO authenticated;
GRANT SELECT ON TABLE public.client_booked_services TO service_role;
GRANT SELECT ON TABLE public.client_booked_professionals TO service_role;
GRANT SELECT ON TABLE public.client_booked_shops TO service_role;

COMMIT;
