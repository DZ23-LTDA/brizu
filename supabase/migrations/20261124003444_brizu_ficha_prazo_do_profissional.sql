-- 3444 (item 1.184): o profissional deixa de ler a ficha de saúde por causa de um atendimento antigo.
-- Antes (3176), qualquer atendimento passado, de anos atrás, mantinha a leitura enquanto a pessoa
-- estivesse na equipe. Agora vale até 90 dias depois do último atendimento dela com a ficha; voltou a
-- atender ou a ter horário nos próximos 7 dias, volta. Falta (no_show) deixa de contar. Só a função do
-- papel muda; ficha_ler, ficha_gravar, ficha_sinais e o registro passam por ela. Permissões iguais.
-- Rollback: docs/deploy/rollback/20261124003444-desfaz-ficha-prazo-do-profissional.sql
-- Prova: tests/sql/ficha-do-cliente.sql (bloco 5)
BEGIN;

CREATE OR REPLACE FUNCTION private.brizu_ficha_papel(_shop_id uuid, _client_id uuid, _user_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF _user_id IS NULL OR _shop_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF public.is_shop_manager(_shop_id, _user_id) THEN
    RETURN 'gestao';
  END IF;
  IF EXISTS (SELECT 1 FROM public.shop_members AS m
              WHERE m.shop_id = _shop_id AND m.user_id = _user_id AND m.role = 'reception') THEN
    IF EXISTS (SELECT 1 FROM public.ficha_config_loja AS f WHERE f.shop_id = _shop_id AND f.recepcao_le) THEN
      RETURN 'recepcao_liberada';
    END IF;
    RETURN 'recepcao';
  END IF;
  IF EXISTS (SELECT 1 FROM public.shop_members AS m
              WHERE m.shop_id = _shop_id AND m.user_id = _user_id AND m.role = 'professional')
     AND EXISTS (
       SELECT 1
         FROM public.appointments AS a
         JOIN public.professionals AS p ON p.id = a.professional_id AND p.shop_id = a.shop_id
        WHERE a.shop_id = _shop_id
          AND a.client_id = _client_id
          -- horário marcado para OUTRA pessoa (003165) não dá acesso à ficha de quem marcou
          AND a.atendido_nome IS NULL
          AND p.user_id = _user_id
          AND p.active
          -- horário cancelado ou com falta não é atendimento
          AND a.status NOT IN ('canceled', 'no_show')
          -- o acesso vai até 90 dias depois do último atendimento DELE com a ficha (3444);
          -- para a frente, o teto de 7 dias da 3176 continua
          AND a.starts_at >= pg_catalog.now() - pg_catalog.make_interval(days => 90)
          AND a.starts_at <= pg_catalog.now() + pg_catalog.make_interval(days => 7)) THEN
    RETURN 'profissional';
  END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION private.brizu_ficha_papel(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_ficha_papel(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
