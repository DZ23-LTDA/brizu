-- Pré-voo do deploy das migrações do Brizu (SOMENTE LEITURA).
-- Rodar no banco de PRODUÇÃO antes de aplicar as migrações pendentes; nada aqui
-- altera dados. Roteiro e o que fazer com cada resultado: docs/deploy/pre-voo.md
-- (riscos R2, R7 e R9 do PLANO-BRIZU.md).
--
-- Cada passo é UM select. O SQL Editor do Supabase só mostra o resultado do
-- último comando executado: rode um passo por vez (selecione o bloco e Run).
--
-- Ao acrescentar uma migração nova em supabase/migrations/, acrescente a versão
-- na lista do passo 0 (o teste tests/unit/pre-voo-migracoes.test.ts cobra isso).
-- Uma versão da lista que ainda não foi aplicada aparece como 'faltando' até o
-- deploy: a ordem é aplicar a migração e só então rodar este passo 0 de novo.
--
-- AMARRAÇÃO DE DEPLOY: a 20261124002300 (trava única do profissional) só vai
-- para produção JUNTO com a 20261124002310 (ordem das travas no mover e na
-- remarcação pelo cliente). Nunca uma sem a outra (decisão do orquestrador).
--
-- AMARRAÇÃO DE DEPLOY: a 20261124002610 (pedidos LGPD do titular às lojas) só
-- vai para produção JUNTO com a 20261124002620 (a loja atende o pedido,
-- anonimizando a ficha). Sem ela a loja só poderia recusar (decisão do
-- orquestrador, D5 da LGPD fase 2).
--
-- AMARRAÇÃO DE DEPLOY: a 20261124002800 (consentimento de marketing) só vai para
-- produção DEPOIS de a dona aprovar o texto do aceite que ela grava como prova
-- (private.brizu_texto_do_aceite_de_marketing). Mudou o texto antes disso: trocar
-- na própria migração; depois de aplicada em produção, só com versão nova.

-- AMARRAÇÃO DE DEPLOY: a 20261124002250 (telefone e conta da ficha) só vai
-- para produção JUNTO com a 20261124002330 (agendado_por): sem ela, quem
-- agenda logado com telefone não provado não vê o agendamento no /app.

-- 0) Migrações: cada versão esperada (arquivos do repositório a partir de
--    20261124001400) como 'aplicada', 'faltando' ou 'BLOQUEADOR: sem histórico';
--    e cada versão registrada no banco sem arquivo aqui como 'inesperada'.
with esperadas(versao) as (
  values
    ('20261124001400'), ('20261124001410'), ('20261124001420'), ('20261124001430'),
    ('20261124001440'), ('20261124001450'), ('20261124001460'), ('20261124001470'),
    ('20261124001480'), ('20261124001490'), ('20261124001500'), ('20261124001510'),
    ('20261124001520'), ('20261124001530'), ('20261124001540'), ('20261124001550'), ('20261124001560'),
    ('20261124001580'), ('20261124001590'), ('20261124001600'), ('20261124001610'), ('20261124001620'),
    ('20261124001630'), ('20261124001640'), ('20261124001650'), ('20261124001660'), ('20261124001670'),
    ('20261124001680'), ('20261124001690'), ('20261124001700'), ('20261124001710'), ('20261124001720'), ('20261124001730'), ('20261124001740'), ('20261124001750'),
    ('20261124001760'), ('20261124001770'),
    ('20261124001790'), ('20261124001800'), ('20261124001810'), ('20261124001820'), ('20261124001830'), ('20261124001840'),
    ('20261124001850'), ('20261124001860'), ('20261124001870'), ('20261124001880'), ('20261124001890'), ('20261124001900'),
    ('20261124001910'), ('20261124001920'), ('20261124001930'), ('20261124001940'), ('20261124001950'), ('20261124001960'), ('20261124001970'), ('20261124001980'), ('20261124001990'), ('20261124002000'), ('20261124002010'), ('20261124002020'), ('20261124002030'), ('20261124002040'), ('20261124002050'), ('20261124002060'), ('20261124002070'), ('20261124002080'), ('20261124002090'), ('20261124002100'), ('20261124002110'), ('20261124002120'), ('20261124002130'), ('20261124002140'), ('20261124002150'), ('20261124002160'), ('20261124002180'), ('20261124002190'), ('20261124002200'), ('20261124002210'), ('20261124002240'), ('20261124002250'), ('20261124002300'), ('20261124002310'), ('20261124002315'), ('20261124002320'), ('20261124002330'), ('20261124002350'), ('20261124002370'), ('20261124002390'), ('20261124002410'), ('20261124002420'), ('20261124002440'), ('20261124002450'), ('20261124002470'), ('20261124002480'), ('20261124002490'), ('20261124002500'), ('20261124002520'), ('20261124002530'), ('20261124002540'), ('20261124002550'), ('20261124002560'), ('20261124002570'), ('20261124002580'), ('20261124002590'), ('20261124002610'), ('20261124002620'), ('20261124002640'), ('20261124002650'), ('20261124002660'), ('20261124002670'), ('20261124002680'), ('20261124002690'), ('20261124002710'), ('20261124002720'), ('20261124002730'), ('20261124002740'), ('20261124002750'), ('20261124002760'), ('20261124002770'), ('20261124002780'), ('20261124002790'), ('20261124002800'), ('20261124002810'), ('20261124002820'), ('20261124002830'), ('20261124002840'), ('20261124002850'), ('20261124002860'), ('20261124002870'), ('20261124002880'), ('20261124002910'), ('20261124002920'), ('20261124002930'), ('20261124002950'), ('20261124002960'), ('20261124002970'), ('20261124002980'), ('20261124002985'), ('20261124002990'), ('20261124003000'), ('20261124003005'), ('20261124003010'), ('20261124003025'), ('20261124003030'), ('20261124003035'), ('20261124003050'), ('20261124003070'), ('20261124003080'), ('20261124003085'), ('20261124003090'), ('20261124003095'), ('20261124003100'), ('20261124003105'), ('20261124003115'), ('20261124003120'), ('20261124003122'), ('20261124003125'), ('20261124003140'), ('20261124003142'), ('20261124003143'), ('20261124003144'), ('20261124003145'), ('20261124003146'), ('20261124003147'), ('20261124003148'), ('20261124003149'), ('20261124003150'), ('20261124003151'), ('20261124003152'), ('20261124003153'), ('20261124003154'), ('20261124003156'), ('20261124003157'), ('20261124003158'), ('20261124003159'), ('20261124003160'), ('20261124003161'), ('20261124003162'), ('20261124003165'), ('20261124003176'), ('20261124003179'), ('20261124003180'), ('20261124003182'), ('20261124003183'), ('20261124003200'), ('20261124003256'), ('20261124003260'), ('20261124003261'), ('20261124003270'), ('20261124003271'), ('20261124003272'), ('20261124003273'), ('20261124003275'), ('20261124003276'), ('20261124003278'), ('20261124003279'), ('20261124003310'), ('20261124003311'), ('20261124003320'), ('20261124003321'), ('20261124003322'), ('20261124003324'), ('20261124003327'), ('20261124003330'), ('20261124003331'), ('20261124003332'), ('20261124003333'), ('20261124003335'), ('20261124003336'), ('20261124003340'), ('20261124003350'), ('20261124003352'), ('20261124003353'), ('20261124003360'), ('20261124003361'), ('20261124003367'), ('20261124003368'), ('20261124003369'), ('20261124003370'), ('20261124003371'), ('20261124003372'), ('20261124003373'), ('20261124003374'), ('20261124003375'), ('20261124003376'), ('20261124003377'), ('20261124003378'), ('20261124003380'), ('20261124003381'), ('20261124003382'), ('20261124003383'), ('20261124003384'), ('20261124003385'), ('20261124003386'), ('20261124003387'), ('20261124003388'), ('20261124003389'), ('20261124003390'), ('20261124003391'), ('20261124003392'), ('20261124003395'), ('20261124003396'), ('20261124003397'), ('20261124003398'), ('20261124003399'), ('20261124003400'), ('20261124003401'), ('20261124003404'), ('20261124003405'), ('20261124003407'), ('20261124003409'), ('20261124003410'), ('20261124003411'), ('20261124003414'), ('20261124003415'), ('20261124003416'), ('20261124003417'), ('20261124003427'), ('20261124003430'), ('20261124003431'), ('20261124003432'), ('20261124003433'), ('20261124003434'), ('20261124003436'), ('20261124003437'), ('20261124003438'), ('20261124003441'), ('20261124003442'), ('20261124003443'), ('20261124003444'), ('20261124003445'), ('20261124003446'), ('20261124003447'), ('20261124003448'), ('20261124003449'), ('20261124003451'), ('20261124003453'), ('20261124003458'), ('20261124003460'), ('20261124003463'), ('20261124003464'), ('20261124003465'), ('20261124003466'), ('20261124003468'), ('20261124003469'), ('20261124003470'), ('20261124003473'), ('20261124003474'), ('20261124003475'), ('20261124003477'), ('20261124003479'), ('20261124003480'), ('20261124003482'), ('20261124003483'), ('20261124003484'), ('20261124003485'), ('20261124003486'), ('20261124003494'), ('20261124003496'), ('20261124003497'), ('20261124003507'), ('20261124003511'), ('20261124003512'), ('20261124003513'), ('20261124003514'), ('20261124003515'), ('20261124003516'), ('20261124003517'), ('20261124003519'), ('20261124003520'), ('20261124003521'), ('20261124003522'), ('20261124003523'), ('20261124003527'), ('20261124003528'), ('20261124003529'), ('20261124003532'), ('20261124003533'), ('20261124003534'), ('20261124003535'), ('20261124003536'), ('20261124003538'), ('20261124003539'), ('20261124003540'), ('20261124003546'), ('20261124003547'), ('20261124003548'), ('20261124003549'), ('20261124003552'), ('20261124003554'), ('20261124003555'), ('20261124003556'), ('20261124003558'), ('20261124003559'), ('20261124003560'), ('20261124003562'), ('20261124003563'), ('20261124003564'), ('20261124003565'), ('20261124003567'), ('20261124003570'), ('20261124003572'), ('20261124003574'), ('20261124003575'), ('20261124003576'), ('20261124003577'), ('20261124003578'), ('20261124003579'), ('20261124003580'), ('20261124003581'), ('20261124003582'), ('20261124003583'), ('20261124003584'), ('20261124003585'), ('20261124003586'), ('20261124003588'), ('20261124003589'), ('20261124003590'), ('20261124003591'), ('20261124003592'), ('20261124003593'), ('20261124003595'), ('20261124003596'), ('20261124003597'), ('20261124003598'), ('20261124003599'), ('20261124003600'), ('20261124003601'), ('20261124003602'), ('20261124003603'), ('20261124003604'), ('20261124003605'), ('20261124003606'), ('20261124003607'), ('20261124003609'), ('20261124003619'), ('20261124003620'), ('20261124003625'), ('20261124003626'), ('20261124003627'), ('20261124003628'), ('20261124003630'), ('20261124003632'), ('20261124003640'), ('20261124003645'), ('20261124003646'), ('20261124003650'), ('20261124003660'), ('20261124003661'), ('20261124003662'), ('20261124003665'), ('20261124003690'), ('20261124003691'), ('20261124003692'), ('20261124003700'), ('20261124003701'), ('20261124003702'), ('20261124003703'), ('20261124003704'), ('20261124003705'), ('20261124003730'), ('20261124003731'), ('20261124003732'), ('20261124003733'), ('20261124003734'), ('20261124003740'), ('20261124003741'), ('20261124003750'), ('20261124003755'), ('20261124003760'), ('20261124003770'), ('20261124003775')
),
tem_historico as (
  select to_regclass('supabase_migrations.schema_migrations') is not null as ok
),
registradas as (
  -- só consulta a tabela de histórico se ela existir (sem ela, nenhuma linha)
  select x.versao
    from tem_historico h
    cross join lateral unnest(
      case when h.ok then
        xpath('/table/row/v/text()',
              query_to_xml(
                'select version as v from supabase_migrations.schema_migrations
                  where version >= ''20261124001400''', false, false, ''))::text[]
      else array[]::text[] end
    ) as x(versao)
)
select e.versao,
       case
         when not (select ok from tem_historico) then 'BLOQUEADOR: sem histórico da CLI'
         when e.versao in (select versao from registradas) then 'aplicada'
         else 'faltando'
       end as situacao
  from esperadas e
union all
select r.versao, 'inesperada (no banco, sem arquivo aqui)'
  from registradas r
 where r.versao not in (select versao from esperadas)
 order by 1;

-- 0b) Pares de deploy e ordem do histórico. Vazio = certo. Rodar ANTES (no
--     estado atual) e DEPOIS das migrações (etapa 6.2 do roteiro); cada linha é
--     BLOQUEADOR, e a coluna "o_que_fazer" diz o porquê:
--     * par pela metade: as migrações de cada par vão juntas para produção
--       (amarrações acima; a 2370 também depende da 2320, que ela redefine);
--     * versão faltando ABAIXO da maior já aplicada (ex.: 2320 e 2330 depois de
--       uma 2350 aplicada antes): o `supabase db push` recusa sem --include-all.
with pares(primeira, segunda, motivo) as (
  values
    ('20261124002300', '20261124002310', 'trava única do profissional + ordem das travas'),
    ('20261124002250', '20261124002330', 'telefone e conta da ficha + agendado_por'),
    ('20261124002320', '20261124002370', 'a 2370 redefine as assinaturas da 2320 (Google -> expediente)'),
    ('20261124002610', '20261124002620', 'pedidos LGPD do titular + a loja atender (anonimizar)')
),
historico as (
  select to_regclass('supabase_migrations.schema_migrations') is not null as ok
),
aplicadas as (
  select x.versao
    from historico h
    cross join lateral unnest(
      case when h.ok then
        xpath('/table/row/v/text()',
              query_to_xml(
                'select version as v from supabase_migrations.schema_migrations
                  where version >= ''20261124001400''', false, false, ''))::text[]
      else array[]::text[] end
    ) as x(versao)
),
no_repositorio(versao) as (
  -- as versões dos pares e as que podem ficar para trás de uma mais nova; a
  -- lista completa é a do passo 0
  values ('20261124002250'), ('20261124002300'), ('20261124002310'), ('20261124002315'),
         ('20261124002320'), ('20261124002330'), ('20261124002350'), ('20261124002370'), ('20261124002410'), ('20261124002470'),
         ('20261124002610'), ('20261124002620'), ('20261124002780'), ('20261124003145'), ('20261124003147'), ('20261124003157')
)
-- sem a tabela de histórico nada se confere: isso também é BLOQUEADOR (vazio aqui
-- nunca pode querer dizer "não deu para ler")
select '(histórico)' as versao,
       'BLOQUEADOR: sem supabase_migrations.schema_migrations; pares e ordem não conferidos, conferir à mão' as o_que_fazer
  from historico h
 where not h.ok
union all
select p.primeira || ' + ' || p.segunda,
       'BLOQUEADOR: par pela metade (' || p.motivo || ')'
  from pares p
 where (p.primeira in (select versao from aplicadas)) <> (p.segunda in (select versao from aplicadas))
union all
select r.versao,
       'BLOQUEADOR: faltando abaixo da ' || (select max(versao) from aplicadas)
       || ' já aplicada; aplicar na ordem dos arquivos com `supabase db push --include-all`'
       || ' depois de conferir que nenhuma depende de outra ainda não aplicada'
  from no_repositorio r
 where r.versao not in (select versao from aplicadas)
   and r.versao < (select max(versao) from aplicadas)
 order by 1;

-- 0c) Texto legal pendente (20261124002800, consentimento de marketing). Vazio =
--     aprovado. Quando a dona aprovar o texto do aceite, trocar o null abaixo pela
--     data da aprovação, no mesmo commit que confirmar o texto na migração.
with aprovacao(aprovado_em) as (values (null::date))
select 'BLOQUEADOR: o texto do aceite de marketing (20261124002800) ainda não foi aprovado pela dona'
         as situacao
  from aprovacao
 where aprovado_em is null;

-- 0d) Texto dos termos de uso pendente (20261124003449 e 20261124003533). Vazio = aprovado. A versão 1 já está no ar e ninguém achou o
--     registro de que a dona a aprovou; a cláusula da contestação de cartão ainda não tem texto aprovado. Quando a dona aprovar cada um,
--     com o advogado, trocar o null pela data da aprovação. A cláusula só entra pela tela da plataforma, nunca por migração.
with aprovacao(texto, aprovado_em) as (values
  ('a versão 1 dos termos de uso, que já está no ar', null::date),
  ('a cláusula da contestação de cartão dos termos de uso', null::date))
select 'BLOQUEADOR: falta a aprovação da dona para ' || texto as situacao
  from aprovacao
 where aprovado_em is null;

-- 1) R2 — índice único "um Pix pendente por loja" (20261124001400).
--    Qualquer linha aqui é BLOQUEADOR: a migração cancela os pendentes antigos
--    (fica o mais novo, por created_at desc, id desc — o mesmo critério da
--    001400) e só a Woovi sabe se algum deles foi pago. Antes de aplicar a 001400,
--    conferir CADA correlation_id na Woovi (painel ou API).
select p.shop_id,
       p.id,
       p.correlation_id,
       p.created_at,
       row_number() over (partition by p.shop_id order by p.created_at desc, p.id desc) = 1
         as fica_pendente
  from public.pix_charges p
 where p.status = 'pending'
   and p.shop_id in (
         select shop_id from public.pix_charges
          where status = 'pending'
          group by shop_id having count(*) > 1
       )
 order by p.shop_id, p.created_at desc;

-- 1b) Prova da pausa: o último Pix criado em todo o banco. Com a versão nova
--     (que não cria Pix) em todas as instâncias, ou com as antigas fora do modo
--     woovi e reiniciadas, este
--     horário tem de ficar parado (anterior à pausa) nas duas execuções.
select max(created_at) as ultimo_pix_criado from public.pix_charges;

-- 1c) Escrita em pix_charges fora do servidor (falha crítica corrigida pela
--     20261124001530). Antes da migração, mostra quem ainda pode escrever; depois
--     dela, tem de voltar vazio. Qualquer linha depois da 001530 é BLOQUEADOR.
--     Conta privilégio efetivo (herança, coluna, dono), não só a ACL da tabela.
select r.rolname as papel, p.priv as privilegio
  from pg_roles r
  cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p(priv)
 where r.rolname !~ '^pg_'
   and not r.rolsuper
   and r.rolname not in ('postgres', 'service_role', 'supabase_admin')
   and (has_table_privilege(r.oid, 'public.pix_charges', p.priv)
        or (p.priv in ('INSERT', 'UPDATE')
            and has_any_column_privilege(r.oid, 'public.pix_charges', p.priv)))
 order by 1, 2;

-- 1d) TODOS os Pix "pagos": até a 20261124001530, qualquer membro podia inserir
--     em pix_charges pela API desde o schema inicial, inclusive com id da Woovi e
--     "pagamento confirmado" inventados. Nenhum campo local prova o pagamento:
--     conferir CADA linha na Woovi pelo correlation_id (e o gateway_charge_id).
--     Se a cobrança não existir lá, ou o valor não bater, é fraude: o plano
--     liberado por ela tem de ser revisto à mão. "sinal_de_suspeita" só ordena
--     a conferência (suspeitos primeiro); não dispensa conferir as demais.
--     Roda antes E DEPOIS das migrações: paid_at_confirmado e ativado_em só
--     existem a partir da 001400, por isso são lidas via to_jsonb (nulas antes).
--     A conferência que vale é a de DEPOIS da 001530: só então ninguém mais
--     consegue forjar uma linha; o que entrar depois veio do webhook da Woovi.
select p.id, p.shop_id, p.plan_code, p.amount_cents, p.correlation_id,
       p.gateway_charge_id, p.paid_at,
       to_jsonb(p) ->> 'paid_at_confirmado' as paid_at_confirmado,
       to_jsonb(p) ->> 'ativado_em' as ativado_em,
       to_jsonb(p) ->> 'ativacao_resultado' as ativacao_resultado,
       p.created_at,
       (p.gateway_charge_id is null
        or coalesce(to_jsonb(p) ->> 'paid_at_confirmado', 'false') <> 'true'
        or p.correlation_id not like 'dz23-%') as sinal_de_suspeita
  from public.pix_charges p
 where p.status = 'paid'
 order by sinal_de_suspeita desc, p.created_at desc;

-- 2) R9 — fuso único America/Sao_Paulo (20261124001480).
--    Lojas fora do fuso: a migração segue e só avisa; conciliar com cada loja.
select id, name, timezone
  from public.shops
 where timezone is distinct from 'America/Sao_Paulo'
 order by name;

-- 3) Pedido de atendente humano (20261124001680): linhas que o saneamento da
--    migração vai mudar. "volta_para_fila": pedido pendente com dono, fora de
--    atendimento humano ativo (fica sem dono, waiting_customer). "ganha_horario":
--    pedido pendente sem horário (recebe updated_at). Só informativo: a migração
--    corrige sozinha; conferir se os números são plausíveis antes de aplicar.
select count(*) filter (
         where human_requested
           and assigned_to is not null
           and pipeline_status is distinct from 'closed'
           and not (pipeline_status = 'human_active'
                    and (ai_paused_until is null or ai_paused_until > clock_timestamp()))
       ) as volta_para_fila,
       count(*) filter (where human_requested and human_requested_at is null) as ganha_horario
  from public.whatsapp_conversations;

-- 4) Grupos de clientes (20261124001850): vínculos que misturam lojas (a loja
--    do vínculo difere da do cliente ou da do grupo). BLOQUEADOR se houver
--    linha: a migração para sem aplicar nada. Corrigir cada uma à mão (apagar o
--    vínculo errado ou regravá-lo na loja certa) e rodar de novo até vir vazio.
select m.id, m.shop_id as loja_do_vinculo, c.shop_id as loja_do_cliente,
       g.shop_id as loja_do_grupo, m.client_id, m.group_id
  from public.client_group_members m
  left join public.clients c on c.id = m.client_id
  left join public.client_groups g on g.id = m.group_id
 where c.shop_id is distinct from m.shop_id
    or g.shop_id is distinct from m.shop_id
 order by m.shop_id;

-- 5) Grupos de clientes (20261124001850): políticas permissivas de escrita em
--    client_group_members. ANTES da 001850, o esperado é uma linha só,
--    "client_group_members shop members" (a migração troca por três). Qualquer
--    OUTRO nome = BLOQUEADOR: a 001850 para ao ver política de escrita que não
--    é dela; conferir a origem e removê-la antes. DEPOIS da 001850: só as três
--    "client_group_members gestao ...".
select policyname, cmd
  from pg_catalog.pg_policies
 where schemaname = 'public' and tablename = 'client_group_members'
   and permissive = 'PERMISSIVE' and cmd in ('ALL', 'INSERT', 'UPDATE', 'DELETE')
 order by policyname;

-- 6) Desarme do pré-sequestro (20261124002130): o gatilho de confirmação roda
--    funções com dono postgres que, numa conta com senha confirmada por código
--    ou link, apagam a senha e revogam sessões, refresh tokens, fatores MFA e
--    identidades OAuth. Sem estes privilégios o desarme falha FECHADO: nada
--    liga para contas com senha (marca "desarme falhou"). Qualquer linha com
--    tem = false é BLOQUEADOR: conceder ao postgres antes do deploy. Depois de
--    corrigir, quem já caiu em "desarme falhou" volta com
--    select private.brizu_cadastro_reprocessar_desarme(); (como postgres).
select p.tabela, p.priv, has_table_privilege('postgres', p.tabela, p.priv) as tem
  from (values ('auth.users', 'SELECT'), ('auth.users', 'UPDATE'), ('auth.sessions', 'DELETE'),
               ('auth.refresh_tokens', 'DELETE'), ('auth.mfa_factors', 'DELETE'),
               ('auth.identities', 'DELETE')) as p(tabela, priv)
 order by p.tabela, p.priv;

-- 7) Indicadores de Recebimentos (20261124002160): comandas FECHADAS sem
--    closed_at, por loja. Não bloqueia o deploy: enquanto houver alguma, os
--    indicadores da loja (Hoje, Esta Semana, Este Mês) mostram "Indisponível"
--    em vez de um total sem ela, e Pagamentos também mostra "Indisponível"
--    (20261124002180). Corrigir cada uma com a data real do
--    fechamento, conferida com a dona; nenhuma migração mexe nesses dados.
select shop_id, count(*) as fechadas_sem_data, min(id::text) as exemplo
  from public.comandas
 where status = 'closed' and closed_at is null
 group by shop_id
 order by 2 desc;

-- 7b) Comandas CANCELADAS sem closed_at (20261124002210), por loja. Não
--    bloqueia: a recepção vê as canceladas de hoje pela data do cancelamento
--    (dz23_cancel_comanda grava closed_at); uma cancelada antiga sem data não
--    aparece para a recepção (a gestão continua vendo). Sem valor em dinheiro.
select shop_id, count(*) as canceladas_sem_data, min(id::text) as exemplo
  from public.comandas
 where status = 'canceled' and closed_at is null
 group by shop_id
 order by 2 desc;

-- 8) Forma canônica do telefone da ficha (20261124002390). SÓ CONTAGENS, por
--    loja: nenhum telefone sai daqui (dado de pessoa). Não bloqueia o deploy:
--    a migração normaliza as fichas, aponta as duplicadas para conciliação sem
--    fundir e lista as fora do padrão do Brasil (a dona confere na F24).
--    Antes do deploy, conferir o tamanho: muitas duplicadas ou fora do padrão
--    numa loja pedem conversa com a dona. RISCO DE DEPLOY: o índice único
--    clients_shop_fone_nacional_uniq depende de
--    private.brizu_cadastro_fone_nacional; mudar o corpo dela exige REINDEX
--    desse índice e esta conferência de novo.
--    O que acontece com cada tipo de linha:
--      a_normalizar      -> o telefone passa à forma canônica (DDD + número);
--                           o texto de antes fica guardado para o rollback;
--      grupos_duplicados -> mesmo número em formatos diferentes ("+55…",
--                           "55…", "11…"): nada é fundido; a titular (com conta,
--                           depois user_id, mais agendamentos, mais antiga)
--                           fica valendo e as fichas_marcadas ficam fora do
--                           único, com o telefone como estava, na lista de
--                           conciliação;
--      sem_digito        -> fica como está, marcada, e entra na lista ("invalido");
--      estrangeiro       -> "+" com DDI que não é 55: fica como está, marcada
--                           (fora do único: nunca se junta nem bloqueia o
--                           brasileiro de mesmos dígitos), na lista ("invalido");
--      fora_do_padrao    -> estrangeiro ou malformado (inclui a coluna acima):
--                           fica como está, marcada, na lista ("invalido");
--      listadas_invalido -> sem_digito + fora_do_padrao: quantas fichas a dona
--                           vai ver como "inválido" depois do corte.
--    Só ficha NOVA fora do padrão é recusada. Ficha só com dígitos e forma do
--    Brasil ("79991234567") é brasileira (DDD 79): decisão do orquestrador.
--    Conversas antigas do WhatsApp com 55 posto por tamanho NÃO são
--    reconhecíveis (o banco guarda só o número, sem o JID cru; 55 + 11 dígitos
--    tem a forma de um celular do Brasil): risco registrado no PLANO (R39).
--    A regra abaixo é a do REPOSITÓRIO, não a do banco: este passo roda ANTES
--    das migrações, quando a função de produção ainda tem o corpo antigo.
--    Por isso os três trechos marcados são cópias LITERAIS dos corpos de
--    private.brizu_cadastro_fone_nacional e de private.brizu_fone_nacional_valido
--    na última migração que os define (hoje
--    a 20261124002880, nono dígito), com duas trocas: _fone vira c.phone e,
--    na do telefone válido, private.brizu_cadastro_fone_nacional(_fone) vira
--    n.nac (a canônica já calculada). Fica em SQL puro, sem função temporária: a
--    pré-checagem roda em transação somente leitura. O teste
--    tests/unit/pre-voo-migracoes.test.ts quebra se a canônica mudar sem este
--    passo, e tests/sql/pre-voo-passo-8.sh confere as contagens contra as funções.
with f as (
  select c.shop_id, c.phone, n.nac, e.estrangeiro, v.valido
    from public.clients c
   cross join lateral (
     -- cópia: corpo de private.brizu_cadastro_fone_nacional
  SELECT nullif(CASE WHEN x ~ '^[1-9]{2}[6-9][0-9]{7}$' AND NOT estrangeiro
                     THEN substr(x, 1, 2) || '9' || substr(x, 3)
                     ELSE x END, '')
    FROM (SELECT CASE WHEN d ~ '^55[0-9]{10,11}$' THEN substr(d, 3) ELSE d END AS x,
                 btrim(coalesce(c.phone, '')) LIKE '+%' AND d !~ '^55' AS estrangeiro
            FROM (SELECT regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g') AS d) AS t) AS u
   ) as n(nac)
   cross join lateral (
     -- cópia: a parte "estrangeiro" do corpo de private.brizu_fone_nacional_valido
     SELECT btrim(coalesce(c.phone, '')) LIKE '+%'
              AND regexp_replace(c.phone, '[^0-9]', '', 'g') !~ '^55'
   ) as e(estrangeiro)
   cross join lateral (
     -- cópia: corpo de private.brizu_fone_nacional_valido (a canônica = n.nac)
  SELECT coalesce(n.nac
                    ~ '^[1-9]{2}(9[0-9]{8}|[2-5][0-9]{7})$', false)
     AND NOT (btrim(coalesce(c.phone, '')) LIKE '+%'
              AND regexp_replace(c.phone, '[^0-9]', '', 'g') !~ '^55')
   ) as v(valido)
),
g as (
  select shop_id, nac, count(*) as n from f where valido group by shop_id, nac having count(*) > 1
),
por_loja as (
  select f.shop_id,
         count(*) as fichas,
         -- inclui as irmãs de grupo duplicado, que ficam marcadas em vez de normalizadas
         count(*) filter (where f.valido and f.phone is distinct from f.nac) as fora_da_forma,
         count(*) filter (where f.nac is null) as sem_digito,
         count(*) filter (where f.estrangeiro) as estrangeiro,
         count(*) filter (where f.nac is not null and not f.valido) as fora_do_padrao,
         count(*) filter (where not f.valido) as listadas_invalido,
         (select count(*) from g where g.shop_id = f.shop_id) as grupos_duplicados,
         (select coalesce(sum(g.n - 1), 0) from g where g.shop_id = f.shop_id) as fichas_marcadas
    from f
   group by f.shop_id
)
select * from por_loja
 where fora_da_forma > 0 or listadas_invalido > 0 or grupos_duplicados > 0
 order by grupos_duplicados desc, listadas_invalido desc, fora_da_forma desc;

-- 10) Telefone da conta fora do Brasil com prova de telefone (20261124002440,
--     R43). SÓ CONTAGENS. O Auth guarda o número internacional só com dígitos:
--     "+7 999 123 4567" fica "79991234567" e era lido como DDD 79. O mesmo
--     critério da migração (private.brizu_r43_desligar_fichas):
--       fichas_a_desligar  -> ligadas a conta de outro país pelo número lido
--                             como brasileiro, e a ficha sem e-mail (sem
--                             caminho pelo e-mail): a
--                             migração DESLIGA (ids em
--                             private.brizu_r43_fichas_desligadas; o rollback
--                             não religa);
--       vinculos_que_ficam -> outros vínculos de conta de outro país (o caso do
--                             e-mail, ou sem prova): ficam; a dona confere. Não
--                             trava o deploy.
with contas as (
  select u.id, p.valor as provado
    from auth.users u
    join private.brizu_cadastro_prova_canal p on p.user_id = u.id and p.canal = 'phone'
   where regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') ~ '^[1-9]'
     and regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') !~ '^55'
     and p.valor = private.brizu_cadastro_fone_nacional(u.phone)
), a_desligar as (
  select c.id
    from public.clients c join contas k on k.id = c.auth_user_id
   where private.brizu_cadastro_fone_nacional(c.phone) = k.provado
     and nullif(btrim(c.email), '') is null
)
select (select count(*) from a_desligar) as fichas_a_desligar,
       (select count(*) from public.clients c join auth.users u on u.id = c.auth_user_id
         where regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') ~ '^[1-9]'
           and regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') !~ '^55'
           and c.id not in (select id from a_desligar)) as vinculos_que_ficam;

-- 11) Índice das mudanças da fila do Atendimento (20261124002560). SÓ NÚMEROS.
--     A criação trava a escrita na tabela enquanto dura. Acima de 200 mil
--     conversas a migração recusa: criar antes, fora de transação, com
--     CREATE INDEX CONCURRENTLY (cabeçalho da migração).
--       indice_valido vazio -> ainda não existe (a migração cria);
--       true com a definição (shop_id, updated_at) -> nada a fazer;
--       false, ou outra definição -> DROP INDEX antes (a migração recusa).
select (select count(*) from public.whatsapp_conversations) as conversas,
       pg_size_pretty(pg_total_relation_size('public.whatsapp_conversations')) as tamanho,
       (select i.indisvalid from pg_index i
         where i.indexrelid = to_regclass('public.idx_wa_conv_shop_updated')) as indice_valido,
       pg_get_indexdef(to_regclass('public.idx_wa_conv_shop_updated')) as definicao;

-- 12) Passkeys só do servidor (20261124002500, R111). SOMENTE LEITURA.
--     Antes da migração, navegador_com_acesso = true é o esperado (é o furo que
--     ela fecha); depois, tem de ser false. desafios_com_acesso_do_navegador
--     tem de ser false antes e depois (fechado desde a 20261124000200; a 2500
--     falha se não estiver). passkeys = quantas existem (a
--     migração não muda dados). contas_acima_do_teto = contas com mais de 10
--     (o gatilho do teto não apaga nada; elas só não cadastram mais). O roteiro
--     de ACL do corte não cobre tabelas: esta é a conferência da tabela.
select (select count(*) from public.user_passkeys) as passkeys,
       (select count(*) from (select user_id from public.user_passkeys
                               group by user_id having count(*) > 10) t) as contas_acima_do_teto,
       (select count(*) from pg_policies
         where schemaname = 'public' and tablename = 'user_passkeys') as politicas,
       exists (select 1
                 from unnest(array['anon', 'authenticated']) as r(papel)
                 cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE',
                                         'REFERENCES', 'TRIGGER']) as v(priv)
                where has_table_privilege(r.papel, 'public.user_passkeys', v.priv))
         as navegador_com_acesso,
       exists (select 1
                 from unnest(array['anon', 'authenticated']) as r(papel)
                 cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE',
                                         'REFERENCES', 'TRIGGER']) as v(priv)
                where has_table_privilege(r.papel, 'public.passkey_challenges', v.priv))
         as desafios_com_acesso_do_navegador,
       -- antes da migração: false (a 2500 cria); depois: true
       to_regprocedure('public.brizu_passkey_conta_por_email(text)') is not null
         as busca_por_email_existe;

-- 13) O cliente remarca na loja ativa (20261124002570). SOMENTE LEITURA.
--     regra_estreita_existe tem de ser true antes e depois (vem da 2250; a
--     migração usa a função). autorizada_corrigida e nucleo_corrigido: false
--     antes (o cliente recebe shop_read_only), true depois. nucleo_existe tem de
--     ser true antes (a 2570 vem depois da 2550, que cria o miolo).
select to_regprocedure('private.brizu_loja_aceita_escrita(uuid)') is not null as regra_estreita_existe,
       to_regprocedure('private.brizu_remarcar_nucleo(uuid,timestamptz,uuid,uuid,uuid,text)') is not null
         as nucleo_existe,
       -- o trecho de CÓDIGO, não o nome solto (que também aparece em comentário)
       coalesce(position('brizu_loja_aceita_escrita(_shop)' in pg_get_functiondef(
         to_regprocedure('public.reschedule_appointment_authorized(uuid,timestamptz)'))) > 0, false)
         as autorizada_corrigida,
       coalesce(position('brizu_loja_aceita_escrita(_shop)' in pg_get_functiondef(
         to_regprocedure('private.brizu_remarcar_nucleo(uuid,timestamptz,uuid,uuid,uuid,text)'))) > 0, false)
         as nucleo_corrigido;

-- 14) Retenção da cópia dos telefones antigos da F23 (20261124002650, LGPD).
--     SÓ NÚMEROS, nenhum telefone sai daqui. copias = linhas guardadas para o
--     rollback da 2390 (vazio se a tabela ainda não existe, antes da 2390);
--     dias_da_mais_antiga = há quantos dias a mais antiga foi gravada (depois do
--     deploy, nunca passa de 31: a rotina diária apaga as de mais de 30).
--     pg_cron_ativo TEM de ser true (sem ele a 2650 falha). rotina_agendada:
--     false antes da migração, true depois.
select case when to_regclass('private.brizu_f23_telefone_antes') is not null then
         (xpath('/row/n/text()', query_to_xml(
           'select count(*) as n from private.brizu_f23_telefone_antes', false, true, '')))[1]::text::int
       end as copias,
       case when to_regclass('private.brizu_f23_telefone_antes') is not null then
         (xpath('/row/d/text()', query_to_xml(
           'select extract(day from now() - min(gravado_em))::int as d from private.brizu_f23_telefone_antes',
           false, true, '')))[1]::text::int
       end as dias_da_mais_antiga,
       exists (select 1 from pg_extension where extname = 'pg_cron') as pg_cron_ativo,
       case when to_regclass('cron.job') is not null then
         (xpath('/row/n/text()', query_to_xml(
           'select count(*) as n from cron.job where jobname = ''brizu-retencao-telefone-antes'' and active',
           false, true, '')))[1]::text::int > 0
       else false end as rotina_agendada;

-- 15) A gerência lê cinco cadastros em modo de leitura (20261124002690).
--     SOMENTE LEITURA. politicas_de_leitura: 0 antes da migração, 5 depois
--     (4 depois da 20261124002710, que troca "gerencia le lembretes" por
--     "equipe le lembretes"; ver a conferência 16).
--     escrita_ainda_travada tem de ser 5 antes e depois (a migração não mexe
--     nas políticas FOR ALL com dz23_can_write, que seguram a escrita).
select count(*) filter (where policyname in ('gerencia le lembretes', 'gerencia le equipamentos',
                          'gerencia le tipos de servico', 'gerencia le pacotes',
                          'gerencia le promocoes') and cmd = 'SELECT') as politicas_de_leitura,
       count(*) filter (where cmd = 'ALL' and qual like '%dz23_can_write(shop_id)%'
                          and with_check like '%dz23_can_write(shop_id)%') as escrita_ainda_travada
  from pg_policies
 where schemaname = 'public'
   and tablename in ('appointment_reminders', 'equipment', 'service_categories',
                     'service_packages', 'shop_news');

-- 16) Política de cancelamento nasce desligada e a recepção lê os lembretes
--     (20261124002710). SOMENTE LEITURA. padrao_desligado: false antes da
--     migração (o padrão era true), true depois. equipe_le_lembretes: 0 antes,
--     1 depois; gerencia_le_lembretes (da 2690): 1 antes, 0 depois (a nova a
--     contém). escrita_dos_lembretes_travada tem de ser 1 antes e depois;
--     leituras_inesperadas tem de ser 0. politicas_de_cancelamento_ligadas só
--     informa: confira com a dona as que ela não ligou.
select coalesce((select column_default from information_schema.columns
                  where table_schema = 'public' and table_name = 'barber_cancellation_policies'
                    and column_name = 'enabled') ~ '^''?false''?(::boolean)?$', false)
         as padrao_desligado,
       (select count(*) from pg_policies where schemaname = 'public'
           and tablename = 'appointment_reminders' and policyname = 'equipe le lembretes'
           and cmd = 'SELECT' and permissive = 'PERMISSIVE' and roles = '{authenticated}'
           -- a expressão inteira, sem o "public." que aparece com search_path sem public
           and replace(qual, 'public.', '') = 'is_shop_staff(shop_id, auth.uid())')
         as equipe_le_lembretes,
       (select count(*) from pg_policies where schemaname = 'public'
           and tablename = 'appointment_reminders' and policyname = 'gerencia le lembretes')
         as gerencia_le_lembretes,
       (select count(*) from pg_policies where schemaname = 'public'
           and tablename = 'appointment_reminders' and cmd = 'ALL'
           and qual like '%is_shop_manager(shop_id, auth.uid())%dz23_can_write(shop_id)%'
           and with_check like '%dz23_can_write(shop_id)%') as escrita_dos_lembretes_travada,
       -- outras leituras de appointment_reminders além das esperadas: tem de ser 0
       (select count(*) from pg_policies where schemaname = 'public'
           and tablename = 'appointment_reminders' and cmd in ('SELECT', 'ALL')
           and policyname not in ('equipe le lembretes', 'gerencia le lembretes',
                                  'managers manage reminders')) as leituras_inesperadas,
       -- só um número, para o operador decidir: políticas de cancelamento ligadas
       -- (a migração não muda linhas; as criadas pela visita à tela nasciam ligadas)
       (select count(*) from public.barber_cancellation_policies where enabled)
         as politicas_de_cancelamento_ligadas;

-- 17) Código IBGE do município da loja (20261124002730). SOMENTE LEITURA.
--     municipios: 0 antes da migração (a tabela não existe), 5571 depois.
--     lojas_com_codigo / lojas_sem_codigo_com_cidade: só números, depois da
--     migração; as sem código têm cidade sem par exato e a tela pede a escolha.
--     gatilho_ativo: false antes, true depois.
select case when to_regclass('public.brizu_municipios') is not null then
         (xpath('/row/n/text()', query_to_xml(
           'select count(*) as n from public.brizu_municipios', false, true, '')))[1]::text::int
       else 0 end as municipios,
       case when exists (select 1 from information_schema.columns where table_schema = 'public'
                           and table_name = 'shops' and column_name = 'codigo_ibge') then
         (xpath('/row/n/text()', query_to_xml(
           'select count(*) as n from public.shops where codigo_ibge is not null', false, true, '')))[1]::text::int
       end as lojas_com_codigo,
       case when exists (select 1 from information_schema.columns where table_schema = 'public'
                           and table_name = 'shops' and column_name = 'codigo_ibge') then
         (xpath('/row/n/text()', query_to_xml(
           'select count(*) as n from public.shops where codigo_ibge is null and nullif(btrim(city), '''') is not null',
           false, true, '')))[1]::text::int
       end as lojas_sem_codigo_com_cidade,
       exists (select 1 from pg_trigger where tgname = 'trg_shops_codigo_ibge' and not tgisinternal
                 and tgrelid = to_regclass('public.shops') and tgenabled in ('O', 'A', 'R'))
         as gatilho_ativo;

-- 18) Leases da Evolution com geração 0 e 'present' (migração 20261124002760). SOMENTE LEITURA.
--     Leituras antigas do status criavam essas linhas. A 2760 para de criá-las e não as apaga
--     (decisão registrada na mensagem da correção da leitura sem lease, migração 2760). Antes do corte, sem_operacao esperado 0;
--     com_operacao_ativa é operação real em andamento e só é anotado. Ver roteiro, seção 1.10.
select count(*) filter (where not coalesce(l.lease_token is not null and l.lease_expires_at > now(), false))
         as sem_operacao,
       count(*) filter (where coalesce(l.lease_token is not null and l.lease_expires_at > now(), false))
         as com_operacao_ativa
  from public.evolution_instance_operation_leases l
 where l.generation = 0
   and l.desired_state = 'present';

-- 19) Receita de comanda em dobro (migração 20261124002790). SOMENTE LEITURA.
--     Antes da 2790, o gatilho comandas_on_close lançava a comanda de novo, sem sessão e
--     sem forma de pagamento ("Comanda xxxxxxxx • forma", ou só "Comanda xxxxxxxx" quando
--     a comanda não tinha forma), além do lançamento da RPC
--     ("Comanda xxxxxxxx (forma)", o mesmo formato depois da 2790). Com caixa aberto, o do gatilho
--     é duplicata; com caixa fechado, é o único lançamento, com valor errado. A 2790 não corrige os lançamentos antigos. Antes do
--     corte, lancamentos_do_gatilho_antigo esperado 0; se não for, ver o roteiro, seção 1.11.
select count(*) filter (where f.description ~ '^Comanda [0-9a-f]{8}( • .*)?$'
                          and f.cash_session_id is null
                          and f.payment_method is null and f.created_by is null)
         as lancamentos_do_gatilho_antigo,
       count(*) filter (where f.description ~ '^Comanda [0-9a-f]{8} \((cash|pix|credit|debit|other)\)$')
         as lancamentos_da_rpc
  from public.finance_entries f
 where f.kind = 'income';

-- 20) Feriados estaduais e municipais importados (20261124002740). SOMENTE
--     LEITURA. tabelas_existem: false antes da migração, true depois.
--     anos_carregados: lista de "ano:versão" já importados pelo roteiro
--     scripts/feriados/importar-feriados-regionais.mjs (vazia logo depois da
--     migração; a carga é passo do deploy). importacao_trancada: true (só o
--     dono do banco executa a importação).
select to_regclass('public.brizu_feriados_regionais') is not null
         and to_regclass('public.brizu_feriados_regionais_cargas') is not null as tabelas_existem,
       case when to_regclass('public.brizu_feriados_regionais_cargas') is not null then
         coalesce((xpath('/row/l/text()', query_to_xml(
           'select coalesce(string_agg(ano || '':'' || left(versao, 12), '', '' order by ano), '''') as l
              from public.brizu_feriados_regionais_cargas', false, true, '')))[1]::text, '')
       end as anos_carregados,
       case when to_regprocedure('private.brizu_importar_feriados_regionais(integer,text,text,jsonb,jsonb)') is not null then
         not has_function_privilege('authenticated',
               'private.brizu_importar_feriados_regionais(integer,text,text,jsonb,jsonb)', 'EXECUTE')
         and not has_function_privilege('service_role',
               'private.brizu_importar_feriados_regionais(integer,text,text,jsonb,jsonb)', 'EXECUTE')
       end as importacao_trancada;

-- 21) Dias fechados pela gestão: feriado nacional, regional e "Outro dia
--     fechado" (20261124002750). SOMENTE LEITURA. funcao_nova: false antes da
--     migração, true depois. gestao_fecha_nacional: false antes (só a dona),
--     true depois (a função antiga vira embrulho da nova). indices_das_marcas:
--     0 antes, 2 depois. dias_fechados_regionais_ou_proprios: só um número.
select to_regprocedure('public.brizu_definir_dias_fechados(uuid,boolean,jsonb)') is not null
         as funcao_nova,
       coalesce(position('brizu_definir_dias_fechados' in pg_get_functiondef(
         to_regprocedure('public.brizu_definir_feriados_fechados(uuid,boolean,jsonb)'))) > 0, false)
         as gestao_fecha_nacional,
       (select count(*) from pg_indexes where schemaname = 'public'
          and indexname in ('barber_schedule_blocks_feriado_regional_unico',
                            'barber_schedule_blocks_dia_fechado_unico')) as indices_das_marcas,
       (select count(*) from public.barber_schedule_blocks
         where professional_id is null
           and (reason like 'feriado\_regional:%' or reason like 'dia\_fechado:%'))
         as dias_fechados_regionais_ou_proprios;

-- 22) Sai a trava temporária de horário (20261124002810). SOMENTE LEITURA.
--     funcoes_de_trava: 4 antes da migração, 0 depois. travas_validas: depois da
--     migração, as que ainda não venceram; 0 em até 10 minutos.
select (select count(*) from pg_proc p
         where p.pronamespace = 'public'::regnamespace
           and p.proname in ('hold_slot', 'hold_slot_guest', 'release_hold', 'release_hold_guest'))
         as funcoes_de_trava,
       (select count(*) from public.appointment_holds where expires_at > now()) as travas_validas;

-- 23) Retirado: a limpeza só dos contadores de horários saiu na 20261124003322. Ver o passo 102.

-- 24) Sessão revogada barrada (20261124002830). SOMENTE LEITURA. funcoes: 0 antes
--     da migração, 2 depois. gancho_ligado: true depois; false = o banco não
--     aceitou o ALTER ROLE e só o app barra (roteiro, 1.16).
select (select count(*) from pg_proc p
         where p.pronamespace = 'public'::regnamespace
           and p.proname in ('brizu_sessao_viva', 'brizu_barrar_sessao_revogada')) as funcoes,
       exists (select 1 from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
                where r.rolname = 'authenticator' and s.setdatabase = 0
                  and 'pgrst.db_pre_request=public.brizu_barrar_sessao_revogada' = any (s.setconfig))
         as gancho_ligado;

-- 25) O código do WhatsApp prova o telefone (20261124002870). SOMENTE LEITURA.
--     funcoes: 0 antes da migração, 2 depois. instancia_de_loja: a instância do
--     OTP não pode ser de loja (troque '<OTP_WA_INSTANCE>' pelo nome): 0.
--     -1 = o nome não foi preenchido; a conferência não vale.
select (select count(*) from pg_proc p
         where p.proname in ('brizu_confirmar_telefone_whatsapp', 'brizu_ficha_liga_sozinha'))
         as funcoes,
       (select case when nome like '<%>' then -1
                    else (select count(*) from public.shops
                           where nome in (whatsapp_instance_name, whatsapp_instance))
               end
          from (select '<OTP_WA_INSTANCE>'::text as nome) as otp) as instancia_de_loja;

-- 26) Nono dígito (20261124002880, R49). SÓ CONTAGENS, por loja, para rodar ANTES
--     do deploy. fichas_sem_o_9: ganham o 9; em_colisao: fichas da loja que
--     passam a ter o mesmo número de outra (vão para conciliação, sem fusão);
--     prefixo_7: parte das sem_o_9 (o rádio também ganha o 9), só para informar.
with f as (
  select c.shop_id, c.id,
         case when d ~ '^55[0-9]{10,11}$' then substr(d, 3) else d end as n,
         btrim(coalesce(c.phone, '')) like '+%' and d !~ '^55' as estrangeira
    from public.clients c
   cross join lateral (select regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g') as d) x
), r as (
  select shop_id, id,
         not estrangeira and n ~ '^[1-9]{2}[6-9][0-9]{7}$' as sem_o_9,
         not estrangeira and n ~ '^[1-9]{2}7[0-9]{7}$' as sete,
         case when not estrangeira and n ~ '^[1-9]{2}[6-9][0-9]{7}$'
              then substr(n, 1, 2) || '9' || substr(n, 3) else n end as nova
    from f
), g as (
  select r.*, count(*) over (partition by shop_id, nova) as iguais,
         bool_or(sem_o_9) over (partition by shop_id, nova) as grupo_muda
    from r
)
select shop_id,
       count(*) filter (where sem_o_9) as fichas_sem_o_9,
       count(*) filter (where grupo_muda and iguais > 1) as em_colisao,
       count(*) filter (where sete) as prefixo_7
  from g
 group by shop_id
having count(*) filter (where sem_o_9) > 0
 order by 2 desc;

-- 26b) Contas de login cujo telefone está sem o 9 (continuam reconhecidas).
--      Duas contas para o mesmo número pedem atenção: não são ligadas sozinhas.
with c as (
  select case when phone ~ '^55[1-9]{2}[6-9][0-9]{7}$'
              then substr(phone, 1, 4) || '9' || substr(phone, 5) else phone end as nova,
         phone ~ '^55[1-9]{2}[6-9][0-9]{7}$' as sem_o_9
    from auth.users
   where coalesce(phone, '') <> '' and deleted_at is null
)
select count(*) filter (where sem_o_9) as contas_sem_o_9,
       (select count(*) from (select nova from c group by nova having count(*) > 1) d) as numeros_em_duas_contas
  from c;

-- 27) Idade máxima da fila da Sofia e limpeza diária (20261124002960, R50).
--     SOMENTE LEITURA. funcoes: 0 antes da migração, 7 depois (a limpeza, o
--     agendamento, a saúde, o prazo no envio, o registro da ação, a ida à
--     equipe e o gatilho da confirmação não enviada). itens_ligados: 2 (fila_payload e confirmacoes)
--     até a 20261124002990 e 14 depois dela (passo 29). rotina: 1 com pg_cron. velhas_na_fila:
--     respostas na fila recebidas há mais de 15 min que ainda podem sair, fora
--     as que só esperam confirmar uma ação feita (acao_feita_em); 0 depois do
--     primeiro minuto com a rotina brizu-fila-da-sofia rodando.
--     -1 em itens_ligados = a migração ainda não rodou. indices_validos: 4 (os
--     do passo 2.4 do roteiro; menos que 4 = índice inválido ou faltando: DROP
--     INDEX CONCURRENTLY do inválido e o passo 2.4 de novo). fuso_do_cron:
--     GMT ou UTC (o '30 3 * * *' da limpeza é nesse fuso; outro valor muda o
--     horário, não o prazo, e a página de saúde mostra o fuso real).
select (select count(*) from pg_proc p
         where (p.pronamespace = 'public'::regnamespace
                and p.proname in ('brizu_agendar_limpeza_sofia', 'brizu_saude_da_fila_da_sofia',
                                  'brizu_sofia_resposta_no_prazo', 'brizu_sofia_registrar_acao',
                                  'brizu_sofia_confirmacao_para_equipe'))
            or (p.pronamespace = to_regnamespace('private')
                and p.proname in ('brizu_limpar_sofia', 'brizu_sofia_confirmacao_nao_enviada')))
         as funcoes,
       (select count(*) from pg_class c
         where c.relnamespace = to_regnamespace('private') and c.relname = 'brizu_retencao_sofia')
         as tabela_de_prazos,
       (select case when to_regclass('private.brizu_retencao_sofia') is null then -1
                    else (xpath('/row/n/text()',
                            query_to_xml($q$select count(*) as n from private.brizu_retencao_sofia
                                             where ligado$q$, false, true, '')))[1]::text::int end)
         as itens_ligados,
       (select count(*) from pg_index i join pg_class c on c.oid = i.indexrelid
         where c.relname in ('sofia_dispatch_outbox_expirada_por_idade_idx',
                             'sofia_dispatch_outbox_em_processamento_idx',
                             'sofia_dispatch_outbox_payload_a_zerar_idx',
                             'integration_logs_sofia_sem_registro_idx')
           and c.relnamespace = 'public'::regnamespace
           and i.indisvalid) as indices_validos,
       current_setting('cron.timezone', true) as fuso_do_cron,
       -- acao_feita_em só existe depois da migração (antes, a conta é sem ela)
       (xpath('/row/n/text()',
              query_to_xml(format($q$select count(*) as n from public.sofia_dispatch_outbox
                                      where status in ('pending', 'retry')
                                        and created_at < now() - interval '15 minutes' %s$q$,
                                  case when exists (select 1 from pg_attribute
                                                     where attrelid = 'public.sofia_dispatch_outbox'::regclass
                                                       and attname = 'acao_feita_em' and not attisdropped)
                                       then 'and acao_feita_em is null' else '' end),
                           false, true, '')))[1]::text::int
         as velhas_na_fila,
       (select case when to_regclass('cron.job') is null then -1
                    else (xpath('/row/n/text()',
                            query_to_xml($q$select count(*) as n from cron.job
                                             where jobname = 'brizu-limpeza-sofia'$q$,
                                         false, true, '')))[1]::text::int end)
         as rotina;

-- 28) Reserva do envio por item da fila da Sofia (20261124002970, R50 lote 2).
--     SOMENTE LEITURA. funcoes: 0 antes da migração, 5 depois (a reserva, a
--     liberação, a conferência do registro e os dois gatilhos: revisão e reserva
--     sem dono). colunas: 0 antes, 3 depois (enviando_desde, envio_token,
--     envio_mensagem_id). gatilhos: 0 antes, 2 depois. indices_validos: 1 (o do
--     passo 2.5 do roteiro; 0 = inválido ou faltando: DROP INDEX CONCURRENTLY
--     dele e o passo 2.5 de novo). reservas_sem_dono: itens
--     que estavam em processamento na hora da migração (envio do código antigo
--     possivelmente no ar); cai a 0 em poucos minutos (o worker termina, devolve
--     à fila ou a nova tentativa manda para revisão). -1 = a migração ainda não
--     rodou. a_revisar_24h: respostas de envio incerto nas últimas 24 h (não
--     reenviadas; a conversa foi para a equipe conferir).
select (select count(*) from pg_proc p
         where (p.pronamespace = 'public'::regnamespace
                and p.proname in ('brizu_sofia_reservar_envio', 'brizu_sofia_liberar_envio'))
            or (p.pronamespace = to_regnamespace('private')
                and p.proname in ('brizu_sofia_envio_registrado', 'brizu_sofia_envio_a_revisar',
                                  'brizu_sofia_reserva_sem_dono_cai')))
         as funcoes,
       (select count(*) from pg_attribute
         where attrelid = 'public.sofia_dispatch_outbox'::regclass and not attisdropped
           and attname in ('enviando_desde', 'envio_token', 'envio_mensagem_id'))
         as colunas,
       (select count(*) from pg_trigger
         where tgrelid = 'public.sofia_dispatch_outbox'::regclass and not tgisinternal
           and tgname in ('trg_sofia_envio_a_revisar', 'trg_sofia_reserva_sem_dono_cai'))
         as gatilhos,
       (select count(*) from pg_index i join pg_class c on c.oid = i.indexrelid
         where c.relname = 'integration_logs_sofia_a_revisar_idx'
           and c.relnamespace = 'public'::regnamespace
           and i.indisvalid) as indices_validos,
       (select case when not exists (select 1 from pg_attribute
                                      where attrelid = 'public.sofia_dispatch_outbox'::regclass
                                        and attname = 'envio_token' and not attisdropped)
                    then -1
                    else (xpath('/row/n/text()',
                            query_to_xml($q$select count(*) as n from public.sofia_dispatch_outbox
                                             where status = 'processing'
                                               and enviando_desde is not null
                                               and envio_token is null$q$,
                                         false, true, '')))[1]::text::int end)
         as reservas_sem_dono,
       (select count(*) from public.integration_logs l
         where l.provider = 'sofia' and l.event = 'envio_a_revisar'
           and l.created_at >= now() - interval '24 hours')
         as a_revisar_24h;

-- 29) Prazos de retenção da Sofia ligados (20261124002990, R50 lote 4).
--     SOMENTE LEITURA. Rodar ANTES do push: conta, item a item, quantas linhas
--     a primeira execução da limpeza (03:30 no fuso do pg_cron) vai tratar com
--     os prazos novos. Os critérios são os de private.brizu_limpar_sofia() e
--     das cleanup_sofia_* (tests/sql/retencao-da-sofia-ligada.sh confere que
--     batem). threads_equipe soma as conversas e as mensagens delas, que saem
--     junto (CASCADE). A rotina roda os 14 itens numa transação só, e cada
--     item (fora fila_payload, que tem orçamento de 2 min) num DELETE só: se
--     algum item OU o total (última linha) passar de 100000 linhas (coluna
--     acima_de_100_mil), rode ANTES do push da 2990
--     docs/deploy/limpeza-sofia-em-lotes-20261124002990.sql (roteiro 1.22); o
--     passo 29b reprova enquanto isso não for feito.
--     A primeira linha é o pior item; fila_payload conta payloads a zerar.
with c as (
  select 'fila_payload' as item, count(*) as linhas from public.sofia_dispatch_outbox
   where status in ('succeeded', 'dead') and payload <> '{}'::jsonb
     and created_at < now() - interval '7 days'
  union all
  select 'confirmacoes', (select count(*) from private.sofia_confirmacoes_envio
                           where coalesce(consumido_em, vence_em) < now() - interval '30 days')
                       + (select count(*) from private.sofia_confirmacoes_acao
                           where coalesce(consumido_em, vence_em) < now() - interval '30 days')
  union all
  select 'quality_events', count(*) from public.sofia_quality_events
   where created_at < now() - interval '90 days'
  union all
  select 'audit_log', count(*) from public.sofia_audit_log
   where created_at < now() - interval '180 days'
  union all
  select 'action_recommendations', count(*) from public.sofia_action_recommendations
   where created_at < now() - interval '180 days'
  union all
  select 'opportunities', count(*) from public.sofia_opportunities
   where status <> 'converted' and created_at < now() - interval '180 days'
  union all
  select 'relationship_hint_events', count(*) from public.sofia_relationship_hint_events
   where created_at < now() - interval '180 days'
  union all
  select 'customer_profiles', count(*) from public.sofia_customer_profiles
   where updated_at < now() - interval '365 days'
  union all
  select 'manager_snapshots', count(*) from public.sofia_manager_snapshots
   where created_at < now() - interval '365 days'
  union all
  select 'relationship_health', count(*) from public.sofia_relationship_health
   where updated_at < now() - interval '365 days'
  union all
  select 'return_drift_snapshots', count(*) from public.sofia_return_drift_snapshots
   where computed_at < now() - interval '365 days'
  union all
  select 'return_predictions', count(*) from public.sofia_return_predictions
   where created_at < now() - interval '365 days'
  union all
  select 'threads_equipe', count(*) + coalesce(sum((select count(*) from public.sofia_messages m
                                                     where m.thread_id = t.id)), 0)
    from public.sofia_threads t
   where t.created_at < now() - interval '365 days'
     and not exists (select 1 from public.sofia_messages m
                      where m.thread_id = t.id and m.created_at >= now() - interval '365 days')
  union all
  select 'sofia_actions', count(*) from public.sofia_actions a
   where a.status in ('succeeded', 'failed', 'canceled')
     and coalesce(a.executed_at, a.updated_at) < now() - interval '365 days'
)
select item, linhas, acima_de_100_mil
  from (select item, linhas, linhas > 100000 as acima_de_100_mil, 0 as ordem from c
        union all
        select 'total (uma transação)', sum(linhas), sum(linhas) > 100000, 1 from c) r
 order by ordem, linhas desc, item;

-- 29b) Portão da 20261124002990: REPROVA (erro) se o pior item do passo 29 ou o
--     total passar de 100000 linhas. SOMENTE LEITURA. É um bloco DO, não um
--     select: rode logo antes do push da 2990, depois do passo 29 e, se foi
--     preciso, do roteiro em lotes. Tem de terminar SEM ERRO (aviso
--     "APROVADO"); com erro "REPROVADO", rode
--     docs/deploy/limpeza-sofia-em-lotes-20261124002990.sql e repita 29 e 29b.
--     As contagens são as do passo 29, copiadas sem mudança
--     (tests/sql/retencao-da-sofia-ligada.sh confere que são iguais).
DO $portao$
DECLARE
  v_pior text;
  v_linhas bigint;
  v_total bigint;
BEGIN
  WITH c AS (
      select 'fila_payload' as item, count(*) as linhas from public.sofia_dispatch_outbox
       where status in ('succeeded', 'dead') and payload <> '{}'::jsonb
         and created_at < now() - interval '7 days'
      union all
      select 'confirmacoes', (select count(*) from private.sofia_confirmacoes_envio
                               where coalesce(consumido_em, vence_em) < now() - interval '30 days')
                           + (select count(*) from private.sofia_confirmacoes_acao
                               where coalesce(consumido_em, vence_em) < now() - interval '30 days')
      union all
      select 'quality_events', count(*) from public.sofia_quality_events
       where created_at < now() - interval '90 days'
      union all
      select 'audit_log', count(*) from public.sofia_audit_log
       where created_at < now() - interval '180 days'
      union all
      select 'action_recommendations', count(*) from public.sofia_action_recommendations
       where created_at < now() - interval '180 days'
      union all
      select 'opportunities', count(*) from public.sofia_opportunities
       where status <> 'converted' and created_at < now() - interval '180 days'
      union all
      select 'relationship_hint_events', count(*) from public.sofia_relationship_hint_events
       where created_at < now() - interval '180 days'
      union all
      select 'customer_profiles', count(*) from public.sofia_customer_profiles
       where updated_at < now() - interval '365 days'
      union all
      select 'manager_snapshots', count(*) from public.sofia_manager_snapshots
       where created_at < now() - interval '365 days'
      union all
      select 'relationship_health', count(*) from public.sofia_relationship_health
       where updated_at < now() - interval '365 days'
      union all
      select 'return_drift_snapshots', count(*) from public.sofia_return_drift_snapshots
       where computed_at < now() - interval '365 days'
      union all
      select 'return_predictions', count(*) from public.sofia_return_predictions
       where created_at < now() - interval '365 days'
      union all
      select 'threads_equipe', count(*) + coalesce(sum((select count(*) from public.sofia_messages m
                                                         where m.thread_id = t.id)), 0)
        from public.sofia_threads t
       where t.created_at < now() - interval '365 days'
         and not exists (select 1 from public.sofia_messages m
                          where m.thread_id = t.id and m.created_at >= now() - interval '365 days')
      union all
      select 'sofia_actions', count(*) from public.sofia_actions a
       where a.status in ('succeeded', 'failed', 'canceled')
         and coalesce(a.executed_at, a.updated_at) < now() - interval '365 days'
  )
  SELECT (SELECT item FROM c ORDER BY linhas DESC, item LIMIT 1),
         (SELECT max(linhas) FROM c),
         (SELECT sum(linhas) FROM c)
    INTO v_pior, v_linhas, v_total;
  IF v_linhas > 100000 OR v_total > 100000 THEN
    RAISE EXCEPTION 'REPROVADO (passo 29b): pior item % com % linhas, total % (limite 100000). Rode docs/deploy/limpeza-sofia-em-lotes-20261124002990.sql antes do push da 2990 e repita os passos 29 e 29b.',
      v_pior, v_linhas, v_total;
  END IF;
  RAISE NOTICE 'APROVADO (passo 29b): pior item % com % linhas, total %.', v_pior, v_linhas, v_total;
END
$portao$;

-- 30) Exceções de agenda mortas (20261124003010, R52): REPROVA (erro) se
--     public.professional_schedule_exceptions tiver alguma linha. SOMENTE
--     LEITURA. É um bloco DO, não um select: rode logo antes do push da 3010.
--     Tem de terminar SEM ERRO (aviso "APROVADO"). O app nunca leu nem gravou
--     essa tabela; uma linha nela é dado de dona gravado por fora (política ou
--     funções expostas): com erro "REPROVADO", siga o roteiro, item 1.23 (olhar
--     com a dona e exportar antes). A própria migração também para com linhas.
DO $portao30$
DECLARE
  v_linhas bigint;
BEGIN
  IF to_regclass('public.professional_schedule_exceptions') IS NULL THEN
    RAISE NOTICE 'APROVADO (passo 30): a tabela já não existe (3010 aplicada).';
    RETURN;
  END IF;
  EXECUTE 'SELECT count(*) FROM public.professional_schedule_exceptions' INTO v_linhas;
  IF v_linhas > 0 THEN
    RAISE EXCEPTION 'REPROVADO (passo 30): professional_schedule_exceptions tem % linha(s). Olhe com a dona e exporte antes do push da 3010 (roteiro, item 1.23).',
      v_linhas;
  END IF;
  RAISE NOTICE 'APROVADO (passo 30): professional_schedule_exceptions vazia.';
END
$portao30$;

-- 31) Expediente com abertura igual ao fechamento (20261124003030 e 20261124003035, F20). SOMENTE
--     LEITURA. Vazio = nada a corrigir. Cada linha é UMA loja (só o id da loja e
--     contagens: nenhum dado pessoal). A migração NÃO altera nem apaga nenhuma
--     linha; o que fazer com cada loja é decisão da dona (roteiro, item 1.24).
--     Atenção: abertura DEPOIS do fechamento (18:00 às 02:00) é válida e não
--     aparece aqui; 00:00 às 00:00 (24 h) também não.
select bh.shop_id,
       count(*) as dias_com_abertura_igual_ao_fechamento,
       string_agg(bh.weekday::text, ',' order by bh.weekday) as dias_da_semana
  from public.business_hours bh
 where not bh.closed
   and bh.opens_at is not null
   and bh.closes_at is not null
   and floor(extract(epoch from bh.closes_at) / 60) = floor(extract(epoch from bh.opens_at) / 60)
   and floor(extract(epoch from bh.closes_at) / 60) <> 0
 group by bh.shop_id
 order by 2 desc, 1;

-- 31b) Portão da 20261124003035: REPROVA (erro) se existir dia aberto com abertura igual ao fechamento (em
--      minutos, fora 00:00 às 00:00): depois da 3035 o motor trata esse dia como SEM expediente e a loja deixaria de
--      agendar nele, calada. SOMENTE LEITURA. É um bloco DO, não um select: rode logo antes do push da 3035,
--      depois do passo 31. Tem de terminar SEM ERRO (aviso "APROVADO"). Com erro "REPROVADO", a dona corrige o
--      horário de cada loja listada no passo 31 (ou marca o dia como Fechado) e este passo se repete (roteiro, 1.25).
DO $portao31b$
DECLARE
  v_dias bigint;
  v_lojas bigint;
BEGIN
  SELECT count(*), count(DISTINCT bh.shop_id) INTO v_dias, v_lojas
    FROM public.business_hours bh
   WHERE NOT bh.closed
     AND bh.opens_at IS NOT NULL
     AND bh.closes_at IS NOT NULL
     AND floor(extract(epoch FROM bh.closes_at) / 60) = floor(extract(epoch FROM bh.opens_at) / 60)
     AND floor(extract(epoch FROM bh.closes_at) / 60) <> 0;
  IF v_dias > 0 THEN
    RAISE EXCEPTION 'REPROVADO (passo 31b): % dia(s) em % loja(s) com abertura igual ao fechamento. A 003035 tiraria o agendamento desses dias sem aviso: corrija o horário (passo 31 lista as lojas) antes do push.',
      v_dias, v_lojas;
  END IF;
  RAISE NOTICE 'APROVADO (passo 31b): nenhum dia aberto com abertura igual ao fechamento.';
END
$portao31b$;

-- 32) Storage recusa token de sessão apagada (20261124003080, R094). SOMENTE
--     LEITURA. politicas: 0 antes da migração, 2 depois (storage.objects e
--     storage.buckets). 0 depois de aplicar = o banco recusou criar política no
--     Storage (a migração avisou): roteiro, 1.28.
select (select count(*) from pg_policies
         where schemaname = 'storage' and permissive = 'RESTRICTIVE'
           and policyname in ('Sessão encerrada não usa arquivos',
                              'Sessão encerrada não vê os buckets')) as politicas;

-- 33) Realtime para de entregar à sessão apagada (20261124003085, R094). SOMENTE
--     LEITURA. gatilho_logout e gatilho_inscricao: 0 antes da migração, 1
--     depois (ligados). Sem o Realtime no ar (sem realtime.subscription, como
--     no CI), gatilho_inscricao = 0 é o esperado. 0 depois de aplicar, com o
--     Realtime no ar = o banco recusou o gatilho (a migração avisou) ou uma
--     atualização do Supabase recriou realtime.subscription sem ele: roteiro,
--     1.29. dono_apaga_inscricoes: o dono dos gatilhos pode apagar de
--     realtime.subscription, e ler a coluna claims que o DELETE filtra (DELETE
--     e SELECT em claims, passando pela RLS; t esperado; nulo sem a tabela). f = o logout apaga a
--     sessão, mas as inscrições dela ficam até o JWT expirar: religar (1.29).
select (select count(*) from pg_trigger
         where tgrelid = to_regclass('auth.sessions') and not tgisinternal and tgenabled <> 'D'
           and tgname = 'brizu_realtime_tira_sessoes_apagadas') as gatilho_logout,
       (select count(*) from pg_trigger
         where tgrelid = to_regclass('realtime.subscription') and not tgisinternal and tgenabled <> 'D'
           and tgname = 'brizu_realtime_recusa_sessao_apagada') as gatilho_inscricao,
       (select case when to_regclass('realtime.subscription') is null
                      or to_regprocedure('private.brizu_realtime_tira_sessoes_apagadas()') is null
                    then null
                    else (select has_table_privilege(d.dono, 'realtime.subscription', 'DELETE')
                                 and has_column_privilege(d.dono, 'realtime.subscription', 'claims', 'SELECT')
                                 -- e passa pela RLS da tabela, se ela tiver
                                 and (select not c.relrowsecurity or r.rolsuper or r.rolbypassrls
                                             or (c.relowner = r.oid and not c.relforcerowsecurity)
                                        from pg_class c, pg_roles r
                                       where c.oid = to_regclass('realtime.subscription') and r.oid = d.dono)
                            from (select proowner as dono from pg_proc
                                   where oid = to_regprocedure('private.brizu_realtime_tira_sessoes_apagadas()')) d)
               end) as dono_apaga_inscricoes;

-- 34) Portão das limpezas 20261124003050, 20261124003070 e 20261124003090: REPROVA (erro) se um job do pg_cron agendar o nome de uma
--     função que essas migrações apagam (sync_beauty_onboarding_schedule e a _v2, read_beauty_onboarding_schedule e a _v2,
--     read_/sync_beauty_onboarding_services, read_/sync_beauty_onboarding_team). O banco de produção pode ter um job que o
--     repositório não conhece, e um chamador guardado como texto não aparece no catálogo de funções. SOMENTE
--     LEITURA. A busca ignora maiúsculas. Sem o esquema cron, termina com o aviso APROVADO. Tem de terminar SEM ERRO antes do push da
--     3050 (e vale para a 3070 e a 3090). Rode o pré-voo com ON_ERROR_STOP ligado (psql -v ON_ERROR_STOP=1): sem ele o
--     erro REPROVADO só aparece no meio da saída e o script segue. O cron guarda os jobs no banco de metadados:
--     rode este passo nele (roteiro, itens 1.26, 1.27 e 1.30). Não mostra o comando nem o nome do job (podem ter dado): só o jobid; consulte o job pelo id.
DO $portao34$
DECLARE
  v_jobs bigint := 0;
  v_lista text := '';
BEGIN
  IF to_regclass('cron.job') IS NULL THEN
    RAISE NOTICE 'APROVADO (passo 34): o esquema cron não existe; nenhum job a conferir.';
    RETURN;
  END IF;
  EXECUTE $q$SELECT count(*), coalesce(string_agg(jobid::text, ', ' ORDER BY jobid), '')
                FROM cron.job
               WHERE command ~* '(sync_beauty_onboarding_schedule|read_beauty_onboarding_schedule|read_beauty_onboarding_services|read_beauty_onboarding_team|sync_beauty_onboarding_services|sync_beauty_onboarding_team)'$q$
    INTO v_jobs, v_lista;
  IF v_jobs > 0 THEN
    RAISE EXCEPTION 'REPROVADO (passo 34): % job(s) do pg_cron mencionam função que a 003050, a 003070 ou a 003090 apaga (jobid): %. Tire o job (ou troque o comando) antes do push.',
      v_jobs, v_lista;
  END IF;
  RAISE NOTICE 'APROVADO (passo 34): nenhum job do pg_cron menciona as funções removidas.';
END
$portao34$;

-- 35) R56: lojas com os ramos 'aulas' ou 'cursos' (20261124003095). SOMENTE LEITURA. A migração 003095
--     PARA, sem mudar nada, se alguma loja ainda tiver um desses ramos (o produto passa a ser só atendimento
--     individual com hora marcada) ou mais de 15 posições em ramos (a regra nova aceita até 15). Esperado:
--     lojas_com_aulas_ou_cursos = 0 e lojas_com_mais_de_15_ramos = 0. Se der mais que zero, a linha
--     mostra os ids: troque o ramo de cada loja pelo painel (ou com UPDATE, decidindo o ramo certo do negócio)
--     antes do push (roteiro, item 1.31). Não mostra nome nem dado da loja, só o id.
select count(*) filter (where ramos && array['aulas', 'cursos']::text[]) as lojas_com_aulas_ou_cursos,
       count(*) filter (where cardinality(ramos) > 15) as lojas_com_mais_de_15_ramos,
       coalesce(string_agg(id::text, ', ' order by id), '') as ids
  from public.shops
 where ramos && array['aulas', 'cursos']::text[] or cardinality(ramos) > 15;

-- 36) B2: phone_number_id do WhatsApp repetido entre linhas (20261124003122). SOMENTE LEITURA. A migração
--     003122 cria um índice único no phone_number_id e PARA, sem mudar nada, se o mesmo id estiver em mais de
--     uma linha (não se escolhe dona). Esperado: ids_repetidos = 0. Se der mais que zero, a coluna lojas mostra
--     os ids das lojas envolvidas: confirme com elas de quem é o número e limpe o id da linha errada antes do
--     push (roteiro, item 1.36). Não mostra o número nem dado da loja, só a contagem e os ids das lojas.
select count(*) as ids_repetidos,
       coalesce(string_agg(lojas, ' | '), '') as lojas
  from (
    select string_agg(shop_id::text, ', ' order by shop_id) as lojas
      from public.integration_providers
     where kind = 'whatsapp'
       and coalesce(config->>'phone_number_id', '') <> ''
     group by config->>'phone_number_id'
    having count(*) > 1
  ) repetidos;

-- 37) Uma receita por atendimento (20261124003148). SOMENTE LEITURA. A migração 003148 cria dois índices
--     únicos e PARA, sem mudar nada, se algum atendimento já tiver mais de uma receita no livro ou mais de
--     uma comanda viva (não cancelada). Esperado: as duas contagens em 0. Se der mais que zero, a coluna
--     atendimentos mostra os ids: decida com a dona da loja qual lançamento (ou comanda) vale antes do push
--     (roteiro, item 1.46). Não mostra valor nem dado de cliente, só a contagem e os ids.
select 'receitas' as o_que, count(*) as repetidos, coalesce(string_agg(d.id::text, ', '), '') as atendimentos
  from (select appointment_id as id from public.finance_entries
         where kind = 'income' and appointment_id is not null
         group by appointment_id having count(*) > 1) as d
union all
select 'comandas', count(*), coalesce(string_agg(d.id::text, ', '), '')
  from (select appointment_id as id from public.comandas
         where status <> 'canceled' and appointment_id is not null
         group by appointment_id having count(*) > 1) as d;

-- 38) R63: quem tem papel owner sem ser a dona principal (20261124003158). SOMENTE LEITURA, não bloqueia. A
--     migração 003158 tira da equipe a dona anterior a cada troca de dona DAQUI EM DIANTE; trocas antigas ela
--     não desfaz, porque a equipe não distingue sócio de ex-dona. membros_owner conta todos esses casos e lojas
--     mostra os ids: confirme com a dona de cada loja quem é sócio (fica, e vê Financeiro, Comissões e
--     Relatórios) e quem é ex-dona (tire da equipe antes do push). ex_donas_no_registro mostra, como
--     loja/pessoa, quem o registro da plataforma diz que já foi a dona dali: comece por essas. O registro não
--     cobre "Recriar owner" nem convite de posse antigos: lista vazia não prova que não há ex-dona. Só ids.
--     Tirar da equipe também desliga o login de profissional dessa pessoa na loja (professionals.user_id); o
--     histórico e as comissões ficam. Se ela ainda atende lá, troque o papel em vez de apagar a linha.
select count(*) as membros_owner,
       coalesce(string_agg(distinct m.shop_id::text, ', '), '') as lojas,
       coalesce(string_agg(m.shop_id || '/' || m.user_id, ', ') filter (where exists (
         select 1 from public.platform_audit_log a
          where a.action = 'shop.change_owner' and a.target_shop_id = m.shop_id
            and a.metadata->>'from' = m.user_id::text)), '') as ex_donas_no_registro
  from public.shop_members m join public.shops s on s.id = m.shop_id
 where m.role = 'owner' and m.user_id is distinct from s.owner_id;

-- 39) R63: percentual de comissão fora de 0 a 100 (20261124003153). SOMENTE LEITURA, não bloqueia. Esperado:
--     percentuais_invalidos = 0. Se der mais que zero, corrija o percentual no cadastro: o limite novo não mexe
--     no dado antigo, mas recusa a próxima gravação da ficha. NaN e infinito também contam. Só ids, sem nome.
select count(*) as percentuais_invalidos,
       coalesce(string_agg(tabela || '/' || id, ', '), '') as ids
  from (
    select 'professionals' as tabela, id from public.professionals where not (commission_pct between 0 and 100)
    union all
    select 'services', id from public.services where not (commission_pct between 0 and 100)
  ) fora;

-- 40) R64: estabelecimento com plano, teste ou marca da plataforma sem lastro (20261124003330). SOMENTE LEITURA, não
--     bloqueia. Até a 003330, uma conta logada podia criar pela API um estabelecimento com qualquer valor nestas
--     colunas. Cada linha é um candidato, e motivo diz por quê:
--     'plano pago': acesso em dia sem assinatura da Stripe de produção, Pix ou concessão VIGENTES nem ato da plataforma
--     (criação ou troca de plano; reativar não prova plano). Compara sem olhar maiúsculas, como a regra de acesso.
--     'teste longo': termina mais de 15 dias depois da criação (o cadastro dá 7, antes dava 14), com a mesma regra.
--     'marca da plataforma': IA, destaque, cashback ou nota fora do padrão. Nenhuma tela grava os quatro primeiros, e a nota
--     só vem da importação: aqui a assinatura não serve de prova.
--     Esperado: nenhuma linha. Se vier, NÃO apague: confirme com a dona da plataforma de onde veio (pode ser concessão
--     antiga sem registro) e corrija por /platform, que grava auditoria. sem_dona_na_equipe = true é o sinal mais forte: o
--     cadastro de verdade sempre põe a dona em shop_members. Mostra id, plano e datas; nenhum nome.
--     A prova que executa este passo: tests/sql/pre-voo-passo-40.sh.
select c.id, c.plan, c.plan_status, c.plan_expires_at, c.trial_ends_at, c.created_at,
       concat_ws(', ', case when c.plano_pago and not c.com_lastro then 'plano pago' end,
                       case when c.teste_longo and not c.com_lastro then 'teste longo' end,
                       case when c.marcado then 'marca da plataforma' end) as motivo,
       not exists (select 1 from public.shop_members m
                    where m.shop_id = c.id and m.user_id = c.owner_id) as sem_dona_na_equipe
  from (
    select s.id, s.owner_id, s.plan, s.plan_status, s.plan_expires_at, s.trial_ends_at, s.created_at,
           lower(s.plan) <> 'free' and lower(s.plan_status) in ('active', 'trialing', 'past_due')
             and (s.plan_expires_at is null or s.plan_expires_at > now() - interval '3 days') as plano_pago,
           coalesce(s.trial_ends_at > greatest(least(s.created_at, now()) + interval '15 days', now()), false)
             as teste_longo,
           lower(coalesce(s.ai_plan, 'free')) <> 'free' or coalesce(s.ai_monthly_limit, 100) <> 100
             or s.marketplace_premium or s.cashback_pct <> 2 or (s.rating is not null and s.import_id is null)
             as marcado,
           exists (select 1 from public.stripe_subscriptions a
                    where a.shop_id = s.id and a.environment = 'live'
                      and a.status in ('active', 'trialing', 'past_due'))
             or exists (select 1 from public.pix_charges p
                         where p.shop_id = s.id and p.status = 'paid'
                           and coalesce(p.paid_at, p.updated_at) + case
                                 when p.plan_code like '%yearly' then interval '366 days'
                                 when p.plan_code like '%sixMonth' then interval '183 days'
                                 when p.plan_code like '%monthly' then interval '31 days' end > now())
             or exists (select 1 from public.subscription_overrides o
                         where o.shop_id = s.id and o.active and o.action not in ('cancel', 'block')
                           and (o.expires_at is null or o.expires_at > now()))
             or exists (select 1 from public.platform_audit_log l
                         where l.target_shop_id = s.id
                           and l.action in ('shop.create_wizard', 'shop.change_plan')) as com_lastro
      from public.shops s
  ) c
 where ((c.plano_pago or c.teste_longo) and not c.com_lastro) or c.marcado
 order by c.created_at, c.id;

-- 41) R64: conexão de WhatsApp com nome que não é o do próprio estabelecimento (20261124003331). SOMENTE LEITURA, não
--     bloqueia. O servidor passa a tratar esses nomes como "sem conexão". Troque '<OTP_WA_INSTANCE>' pelo nome da
--     conexão da plataforma. motivo:
--     'conexão da plataforma' ou 'conexão de outro estabelecimento' = possível abuso: descubra quem gravou antes do push;
--     'nome antigo' = conexão criada antes do padrão atual: a dona precisa ler o QR de novo em WhatsApp, avise antes;
--     'contato fora do formato' = whatsapp_instance tem um texto que não parece telefone e não é copiado para o
--     contato: fica guardado na coluna, confira à mão. Só ids, sem o texto.
with otp as (select '<OTP_WA_INSTANCE>'::text as nome),
lojas as (
  select s.id, nullif(btrim(s.whatsapp_instance_name), '') as conexao, nullif(btrim(s.whatsapp_instance), '') as contato,
         nullif(btrim(s.whatsapp), '') as whatsapp, 'dz23_' || left(replace(s.id::text, '-', ''), 24) as base
    from public.shops s
)
select l.id,
       case
         when otp.nome in (l.conexao, l.contato) then 'conexão da plataforma'
         when l.conexao !~ ('^' || l.base || '(_r([2-9]|[1-9][0-9]+))?$')
           then case when l.conexao ~ '^dz23_' then 'conexão de outro estabelecimento' else 'nome antigo' end
         else 'contato fora do formato'
       end as motivo,
       otp.nome like '<%>' as falta_o_nome_da_plataforma
  from lojas l cross join otp
 where otp.nome in (l.conexao, l.contato)
    or l.conexao !~ ('^' || l.base || '(_r([2-9]|[1-9][0-9]+))?$')
    or (l.whatsapp is null and l.contato is not null
        and not (l.contato ~ '^[0-9+(). -]+$'
                 and length(regexp_replace(l.contato, '[^0-9]', '', 'g')) between 10 and 15))
 order by motivo, l.id;

-- 42) R64: mensagem posta na fila do WhatsApp por fora do sistema (20261124003332). SOMENTE LEITURA, não bloqueia. Até
--     a 003332, qualquer membro podia pôr uma linha em outbox_events pela API. Cada linha aqui é uma resposta de
--     WhatsApp sem o evento correspondente em domain_events, sem a mensagem gravada, ou com destino, texto ou legenda
--     diferentes dos gravados. Esperado: nenhuma linha. Investigue o estabelecimento antes de apagar: conversa ou mensagem apagada
--     depois do envio também aparece aqui. Só ids, sem telefone nem texto.
select o.tenant_id, o.id, o.status, o.created_at,
       d.id is null as sem_evento, m.id is null as sem_mensagem,
       c.phone is distinct from (o.payload->>'to') as destino_diferente,
       regexp_replace(coalesce(case when o.payload->>'kind' = 'media' then o.payload->>'caption' else o.payload->>'text' end, ''),
                      '(/horario#t=)[A-Za-z0-9_-]+', '\1…', 'g') is distinct from coalesce(m.body, '') as texto_diferente
  from public.outbox_events o
  left join public.domain_events d on d.id = o.event_id and d.tenant_id = o.tenant_id
  left join public.whatsapp_messages m
    on m.id = o.aggregate_id and m.shop_id = o.tenant_id and m.direction = 'outbound'
  left join public.whatsapp_conversations c on c.id = m.conversation_id and c.shop_id = o.tenant_id
 where o.event_type = 'WHATSAPP_REPLY_REQUESTED'
   and (d.id is null or m.id is null or c.phone is distinct from (o.payload->>'to')
        or regexp_replace(coalesce(case when o.payload->>'kind' = 'media' then o.payload->>'caption' else o.payload->>'text' end, ''),
                          '(/horario#t=)[A-Za-z0-9_-]+', '\1…', 'g') is distinct from coalesce(m.body, ''))
 order by o.created_at;

-- 114) R64: arquivo na fila do WhatsApp com nome, tipo ou conversa diferente do pedido gravado (20261124003353). SOMENTE LEITURA,
--      não bloqueia. O app novo recusa estas linhas, sem tentar de novo, e a mensagem aparece como falha no Atendimento.
--      Esperado: nenhuma linha. Investigue o estabelecimento antes de subir. Só ids, sem nome de arquivo nem telefone.
select o.tenant_id, o.id, o.status, o.created_at, p.id is null as sem_pedido
  from public.outbox_events o
  left join public.whatsapp_media_pedidos p on p.id = o.aggregate_id and p.shop_id = o.tenant_id
 where o.event_type = 'WHATSAPP_REPLY_REQUESTED' and o.payload->>'kind' = 'media' and o.payload->>'media_type' is distinct from 'audio'
   and o.status::text not in ('DELIVERED', 'DEAD_LETTER')
   and (p.conversation_id::text is distinct from o.payload->>'conversation_id' or p.file_name is distinct from o.payload->>'file_name' or p.mime_type is distinct from o.payload->>'mime_type')
 order by o.created_at;

-- 95) Portão da retomada da fila de eventos (R64 A3, sem migração; item 1.95 do roteiro): REPROVA (erro) se houver
--     evento PROCESSING, fora das campanhas, sem delivery_started_at. O app novo entende essa linha como "não começou"
--     e a envia de novo: se foi o app antigo que a deixou, o cliente recebe em dobro. SOMENTE LEITURA. Rode com o app
--     antigo PARADO, depois do UPDATE do item 1.95 e antes de subir o app novo; com ele ligado, uma entrega em andamento
--     também reprova. Rode com ON_ERROR_STOP ligado (psql -v ON_ERROR_STOP=1).
DO $portao95$
DECLARE
  v_presos bigint;
BEGIN
  SELECT count(*) INTO v_presos
    FROM public.outbox_events
   WHERE status = 'PROCESSING' AND delivery_started_at IS NULL
     AND event_type <> 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED';
  IF v_presos > 0 THEN
    RAISE EXCEPTION 'REPROVADO (passo 95): % evento(s) reservado(s) sem início de entrega. Rode o UPDATE do item 1.95 do roteiro antes de subir o app novo.',
      v_presos;
  END IF;
  RAISE NOTICE 'APROVADO (passo 95): nenhum evento reservado sem início de entrega.';
END
$portao95$;

-- 80) R64: super_admins que conseguem entrar (20261124003380). SOMENTE LEITURA, não bloqueia. Esperado: 1 ou mais.
--     A migração 003380 passa a recusar tirar o papel do último deles, mas não cria nenhum: com zero, ninguém abre a
--     plataforma, e o papel tem de ser dado antes de abrir a janela. Só contagem.
select count(*) as super_admins_que_entram
  from public.user_roles r join auth.users u on u.id = r.user_id
 where r.role = 'super_admin' and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now())
   and (u.email_confirmed_at is not null or u.phone_confirmed_at is not null);

-- 81) R64: quem a migração 20261124003381 desconecta. SOMENTE LEITURA, não bloqueia. Contas bloqueadas ou excluídas que
--     ainda têm sessão: param de usar o token na hora. Só contagem. A dona da função (postgres, se a função
--     ainda não existir) precisa ler as colunas novas; com "le_auth_users" = false a migração para e nada muda: não abra a janela.
select (select count(distinct u.id) from auth.users u join auth.sessions s on s.user_id = u.id
         where u.banned_until > now() or u.deleted_at is not null) as contas_que_param_de_entrar,
       (select bool_and(has_column_privilege(dona, 'auth.users', coluna, 'SELECT'))
          from coalesce((select p.proowner from pg_proc p where p.oid = to_regprocedure('public.brizu_sessao_viva()')),
                        'postgres'::regrole::oid) dona,
               unnest(array['id', 'banned_until', 'deleted_at']) coluna) as le_auth_users;

-- 87) R64: logo ou capa fora da pasta do próprio estabelecimento (20261124003387). SOMENTE LEITURA, não bloqueia. Esperado:
--     fora_da_pasta = 0. Cada caso é um caminho do balde que não é <id>/..., gallery/<id>/... nem a importação com o
--     slug dele, ou que sai da pasta ("..", barra dupla ou codificada): a migração não mexe no que está gravado, mas o app novo deixa de mostrar essa foto. Antes do push, peça
--     à dona para reenviar a foto (ou copie o arquivo para a pasta dela, se for dela de verdade). de_outro = o caminho
--     aponta para a pasta de outro estabelecimento: trate como uso indevido e confirme. Só ids e a coluna, sem o caminho.
select count(*) as fora_da_pasta,
       count(*) filter (where dono <> id) as de_outro,
       coalesce(string_agg(id || '/' || coluna, ', '), '') as estabelecimentos
  from (
    select s.id, f.coluna, private.storage_shop_id('shop-assets', f.caminho) as dono
      from public.shops s
      cross join lateral (values ('logo_url', s.logo_url), ('cover_url', s.cover_url)) as f(coluna, caminho)
     where f.caminho <> '' and f.caminho !~* '^https?://'
       and not coalesce(f.caminho ~ '^[A-Za-z0-9_-]+(/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$' and f.caminho !~ '[.][.]'
                        and (private.storage_shop_id('shop-assets', f.caminho) = s.id
                             or (s.slug <> '' and starts_with(f.caminho, 'imports/appbarber/' || s.slug || '/'))), false)
  ) fora;

-- 43) R64: quem a 20261124003333 pede que uma pessoa olhe. SOMENTE LEITURA, não bloqueia. Só ids. Motivos:
--     'cancelado sem assinatura cancelada' = até a 003333, suspender só gravava plan_status = 'canceled'. Se foi
--       suspensão, suspenda de novo pela plataforma depois da migração;
--     'plano de concessão revogada' = revogar não mexia no plano: há plano pago sem assinatura nem Pix pago;
--     'concessão vigente volta a liberar' = a cobrança está cancelada, em atraso ou vencida, mas há plano concedido no
--       prazo, que passa a valer. Se não deveria, revogue antes;
--     'bloqueio vigente volta a valer' = bloqueado pela plataforma, mas a cobrança tinha reaberto. Se não deveria, revogue;
--     'concessão vencida será encerrada' = a rotina de cobrança devolve o estabelecimento ao que ele paga.
select s.id, s.plan, s.plan_status, m.motivo
  from public.shops s
 cross join lateral (
   select 'cancelado sem assinatura cancelada' as motivo
    where s.plan_status = 'canceled'
      and not exists (select 1 from public.stripe_subscriptions x where x.shop_id = s.id and x.status = 'canceled')
      and not exists (select 1 from public.subscription_overrides o where o.shop_id = s.id and o.active)
   union all
   select 'plano de concessão revogada'
    where lower(coalesce(s.plan, 'free')) <> 'free' and s.plan_status = 'active'
      and exists (select 1 from public.subscription_overrides o where o.shop_id = s.id and not o.active)
      and not exists (select 1 from public.subscription_overrides o where o.shop_id = s.id and o.active)
      and not exists (select 1 from public.stripe_subscriptions x
                       where x.shop_id = s.id and x.status in ('active', 'trialing', 'past_due'))
      and not exists (select 1 from public.pix_charges c where c.shop_id = s.id and c.status = 'paid')
   union all
   select case when o.expires_at <= now() then 'concessão vencida será encerrada'
               when o.action in ('cancel', 'block') then 'bloqueio vigente volta a valer'
               else 'concessão vigente volta a liberar' end
     from public.subscription_overrides o
    where o.shop_id = s.id and o.active
      and (o.expires_at <= now()
           or (o.action in ('cancel', 'block') and s.plan_status is distinct from 'canceled')
           or (o.action not in ('cancel', 'block', 'trial') and lower(o.new_plan) <> 'free'
               and (s.plan_status is distinct from 'active' or s.plan_expires_at <= now())))
 ) m
 order by m.motivo, s.id;

-- 99) R64: cliente da Stripe ligado a mais de uma pessoa. SOMENTE LEITURA, não bloqueia. Até a R64, o checkout
--     reaproveitava o último cliente da LOJA: depois de uma troca de dona, a nova contratava dentro do cadastro da
--     anterior e abria o cartão, o e-mail e as faturas dela. O app novo não abre esses cadastros para ninguém.
--     Esperado: nenhuma linha. Se vier linha, as pessoas listadas estão no mesmo cadastro: na Stripe, a assinatura
--     de cada uma precisa ir para um cliente próprio (cancelar no fim do período e contratar de novo), e avalie com
--     a dona da plataforma se houve acesso indevido a dado pessoal (LGPD). Só ids e situação.
select a.stripe_customer_id, a.environment,
       count(distinct a.user_id) as pessoas,
       string_agg(distinct a.user_id::text, ', ') as contas,
       string_agg(distinct coalesce(a.shop_id::text, 'sem loja'), ', ') as lojas,
       count(*) filter (where a.status in ('active', 'trialing', 'past_due', 'unpaid', 'paused')) as ainda_cobram
  from public.stripe_subscriptions a
 where a.stripe_customer_id <> ''
 group by a.stripe_customer_id, a.environment
having count(distinct a.user_id) > 1;

-- 120) R64-G: Google conectado em ficha sem acesso ao painel (20261124003390). SOMENTE LEITURA, não bloqueia. Só ids. Pode ser
--      quem saiu da equipe antes da regra, ou quem conectou por convite: a dona decide na tela Profissionais.
select p.shop_id, p.id as professional_id, p.active
  from public.professionals p
  join public.professional_calendar_tokens t on t.professional_id = p.id and t.provider = 'google'
 where p.user_id is null
 order by p.shop_id, p.id;

-- 121) R64-G: fichas anonimizadas ANTES da 20261124003391. SOMENTE LEITURA, não bloqueia. O cadastro na Stripe e o contato no
--      Google delas não entram na fila: a referência já não existe aqui. Esperado: 0. Mais que zero: procure o cadastro na
--      Stripe pelo metadado dz23_client_id e apague à mão. Só ids.
select count(*) as anonimizadas_antes, coalesce(string_agg(c.id::text, ', '), '') as fichas
  from public.clients c where c.anonimizada_em is not null;

-- 105) R64: quem já está acima do limite de profissionais do plano (20261124003335). SOMENTE LEITURA, não bloqueia. Só ids.
--      A migração não desativa ninguém: quem aparece aqui continua com todos e edita como antes, mas não ativa mais
--      ninguém até ficar abaixo do limite. 'sem limite cadastrado' = o plano gravado não está em plan_entitlements; antes
--      isso valia como sem limite, e agora não ativa ninguém. Acerte o plano antes, se for engano.
--      Quem está no teste grátis não aparece: o teste não tem limite.
with planos as (
  select s.id, s.plan as plano_gravado,
         case when s.business_type = 'barbearia' then 'BARBER' else 'BEAUTY' end as ramo,
         lower(coalesce((select o.new_plan from public.subscription_overrides o
                          where o.shop_id = s.id and o.active and o.action <> 'cancel'
                            and (o.expires_at is null or o.expires_at > now())
                          order by o.granted_at desc limit 1), s.plan, 'free')) as plano,
         lower(coalesce(s.plan_status, 'active')) as situacao,
         coalesce(s.trial_ends_at > now(), false) as no_prazo_do_teste,
         (select count(*) from public.professionals p where p.shop_id = s.id and p.active) as ativos
    from public.shops s
)
select p.id, p.plano_gravado, p.plano as plano_que_vale, p.ativos,
       case when e.tier is null then 'sem limite cadastrado'
            when not e.included then 'o plano não inclui profissionais'
            else 'limite ' || e.limit_value end as motivo
  from planos p
  left join public.plan_entitlements e
    on e.vertical = p.ramo and e.tier = p.plano and e.feature = 'profissionais_limite'
 where not (p.no_prazo_do_teste
            and (p.situacao = 'trialing' or (p.plano = 'free' and p.situacao = 'active')))
   and (e.tier is null or p.ativos > case when e.included then e.limit_value else 0 end)
 order by p.ativos desc, p.id;

-- 109) R64: o segredo do teste grátis por responsável (20261124003340). Na primeira aplicação ele ainda não existe e nasce com
--      a migração. Depois, BLOQUEIA se sumiu: sem ele o banco não reconhece quem já usou, e todos ganham teste de novo.
--      Restaurou o banco? Traga o Vault junto (roteiro, item 1.109). O valor nunca aparece aqui.
select case when o.falta is null then 'ok: o segredo existe, ou nasce com a migração na primeira aplicação'
            else ('BLOQUEADOR: ' || o.falta)::int::text end as segredo_do_teste_gratis
  from (select min('falta ' || n.nome || ' no Vault') as falta
          from (values ('BRIZU_TESTE_GRATIS_SEGREDO')) as n(nome)
         where to_regclass('private.brizu_testes_gratis') is not null
           and not exists (select 1 from vault.secrets s where s.name = n.nome)) o;

-- 109b) R64: quem tem mais de um estabelecimento com teste ainda correndo. SOMENTE LEITURA, não bloqueia. Só ids.
--       A migração não tira o teste de ninguém: vale para os criados depois dela.
select s.owner_id as responsavel, count(*) as com_teste, string_agg(s.id::text, ', ' order by s.created_at) as estabelecimentos
  from public.shops s
 where s.owner_id is not null and s.trial_ends_at > now()
 group by s.owner_id
having count(*) > 1;

-- 116) R64: dado pessoal vencido que a 20261124003382 apaga ou troca. SOMENTE LEITURA, não bloqueia. Só contagem.
--      Guarde o resultado: o que sai na migração não volta, nem pelo rollback.
select (select count(*) from public.wa_otp_codes where expires_at < now() - interval '1 hour') as codigos_de_entrada,
       (select count(*) from public.passkey_challenges where expires_at < now() - interval '1 hour') as desafios_de_passkey,
       (select count(*) from public.device_tokens d where not d.is_active
           or not exists (select 1 from auth.users u where u.id = d.user_id)) as aparelhos,
       (select count(*) from public.error_logs where created_at < now() - interval '90 days') as registros_de_erro,
       (select count(*) from public.shop_reviews where user_id is null and author_name <> 'Cliente') as avaliacoes_com_nome;

-- 118) Pedidos de demonstração (20261124003384): REPROVA (erro) se public.demo_requests tiver
--      alguma linha. SOMENTE LEITURA. O app não lê nem grava essa tabela: uma linha é pedido
--      gravado por fora. Com "REPROVADO", siga o roteiro, item 1.118. A migração também para.
DO $portao118$
DECLARE
  v_linhas bigint;
BEGIN
  IF to_regclass('public.demo_requests') IS NULL THEN
    RAISE NOTICE 'APROVADO (passo 118): a tabela já não existe (3384 aplicada).';
    RETURN;
  END IF;
  EXECUTE 'SELECT count(*) FROM public.demo_requests' INTO v_linhas;
  IF v_linhas > 0 THEN
    RAISE EXCEPTION 'REPROVADO (passo 118): demo_requests tem % linha(s). Olhe com a dona antes do push da 3384 (roteiro, item 1.118).',
      v_linhas;
  END IF;
  RAISE NOTICE 'APROVADO (passo 118): demo_requests tem 0 linhas.';
END
$portao118$;

-- 128) R64-C: o que a PRIMEIRA rodada do apagamento por prazo (003367) vai alcançar. SOMENTE LEITURA, não bloqueia; só
-- contagens por estabelecimento. São mensagens com mais de 12 meses: saem, com os arquivos, e não voltam. Antes de aplicar,
-- confira a cópia de segurança (roteiro, item 1.128). Nenhuma linha = nada a apagar.
select shop_id as estabelecimento,
       count(*) as mensagens,
       count(distinct conversation_id) as conversas,
       count(*) filter (where media_url is not null and media_url !~* '^https?://') as arquivos
  from public.whatsapp_messages
 where created_at < now() - interval '12 months'
 group by shop_id
 order by mensagens desc;

-- 185) Os gatilhos em auth.users e auth.identities (20261124003445). SOMENTE LEITURA, não bloqueia. Rode com o MESMO papel que vai aplicar
--      a migração. Sem a permissão, ela segue só com um aviso e a conta em resgate fica sem trava: resolva antes (roteiro, item 1.185).
select case when count(*) filter (where not has_table_privilege(t, 'TRIGGER')) = 0
            then 'ok: ' || current_user || ' pode criar os gatilhos do Auth'
            else 'ATENÇÃO: ' || current_user || ' não pode criar gatilho em ' || string_agg(t, ', ') filter (where not has_table_privilege(t, 'TRIGGER'))
       end as gatilhos_do_auth
  from unnest(array['auth.users', 'auth.identities']) t;

-- 70) Devoluções e sinais retidos de ANTES da 20261124003156. SOMENTE LEITURA, não bloqueia. A migração lança no
--     livro as devoluções e os valores retidos DAQUI EM DIANTE; o passado ela não muda. devolvido_com_receita:
--     atendimentos com receita no livro e pagamento online já devolvido (o Financeiro conta esse dinheiro a mais).
--     retido_sem_receita: cancelados ou faltas com valor pago online que ficou e não aparece no Financeiro. Se der
--     mais que zero, avise a dona de cada loja; a correção, se ela quiser, é um lançamento manual (roteiro, item
--     1.70). Só contagem e ids, sem valor nem dado de cliente.
select 'devolvido_com_receita' as o_que, count(*) as quantos,
       coalesce(string_agg(d.appointment_id::text, ', '), '') as atendimentos
  from (select distinct p.appointment_id from public.customer_payments p
          join public.finance_entries f on f.appointment_id = p.appointment_id and f.kind = 'income'
         where p.provider <> 'LOCAL' and p.refunded_cents > 0) as d
union all
select 'retido_sem_receita', count(*), coalesce(string_agg(d.appointment_id::text, ', '), '')
  from (select distinct p.appointment_id from public.customer_payments p
          join public.appointments a on a.id = p.appointment_id and a.status in ('canceled', 'no_show')
         where p.provider <> 'LOCAL' and p.status in ('PAID', 'PARTIALLY_REFUNDED')
           and p.amount_cents > p.refunded_cents
           -- devolução em andamento não é valor retido
           and not exists (select 1 from public.customer_payment_refunds r
                            where r.payment_id = p.id and r.status in ('RESERVED', 'PENDING'))
           and not exists (select 1 from public.finance_entries f
                            where f.appointment_id = p.appointment_id and f.kind = 'income')) as d;

-- 71) Itens de comanda que a 20261124003372 RECUSA: preço negativo ou total diferente de preço vezes quantidade.
--     BLOQUEIA: com quantos > 0 a migração para na criação do CHECK, sem mudar nada. Veja o roteiro, item 1.71. Só
--     contagem e ids das comandas, sem valor nem dado de cliente.
select count(*) as itens_incoerentes, count(*) filter (where c.status = 'open') as em_comanda_aberta,
       coalesce(string_agg(distinct i.comanda_id::text, ', '), '') as comandas
  from public.comanda_items i join public.comandas c on c.id = i.comanda_id
 where i.unit_price_cents < 0 or i.total_cents <> i.unit_price_cents::bigint * i.quantity;

-- 72) Pagamento LOCAL pago ou devolvido (antes da 20261124003161). SOMENTE LEITURA, não bloqueia. Nenhum caminho do app
--     cria pagamento LOCAL, e o Brizu não devolve esse tipo: o que se paga no balcão volta pela comanda. Se der mais que
--     zero, avise o responsável pelo projeto antes de prometer devolução a alguém (roteiro, item 1.72). Só contagem e
--     ids, sem valor nem dado de cliente.
select count(*) as pagamentos_locais, coalesce(string_agg(p.id::text, ', '), '') as pagamentos
  from public.customer_payments p
 where p.provider = 'LOCAL' and p.status in ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED');
-- 102) R64: contadores de limite guardados sem prazo (20261124003322). SOMENTE LEITURA, não bloqueia. Muitos levam o IP
--      na chave. Antes da migração: quantos há e desde quando está parado o mais antigo; os criados antes dela saem 33
--      dias depois do último uso. Depois da migração, confira pelo passo 102 do pos-voo-migracoes.sql.
select count(*) as contadores, min(updated_at) as parado_desde,
       count(*) filter (where updated_at < now() - interval '33 days') as saem_na_primeira_limpeza
  from public.rate_limit_buckets;

-- 93) R64: assinatura que ainda cobra quem já não é a dona (20261124003327). SOMENTE LEITURA, não bloqueia. A migração
--     só encerra a cobrança das trocas feitas DEPOIS dela. Esperado: nenhuma linha. Se vier linha, NÃO cancele sem
--     conferir: veja com a dona da plataforma se a pessoa ainda deveria pagar; confirmado que não, na Stripe marque a
--     assinatura para não renovar (ou cancele, se houver fatura em aberto, e anule a fatura). Só ids e situação.
select a.stripe_subscription_id, a.environment, a.status, a.cancel_at_period_end, a.current_period_end,
       a.shop_id, a.user_id as contratou, s.owner_id as dona_atual
  from public.stripe_subscriptions a
  join public.shops s on s.id = a.shop_id
 where a.user_id is distinct from s.owner_id
   and a.status not in ('canceled', 'incomplete_expired')
 order by a.environment, a.current_period_end;

-- 100) R63: despesas lançadas à mão numa categoria "Devoluções" (20261124003162). SOMENTE LEITURA, não bloqueia. A
--      tela passa a separar as devoluções, mas só as que o banco lançou: as lançadas à mão continuam em
--      "Despesas". Mais que zero só explica por que a dona pode ver as duas. Só contagem e ids das lojas.
select count(*) as devolucoes_a_mao, coalesce(string_agg(distinct f.shop_id::text, ', '), '') as lojas
  from public.finance_entries f join public.finance_categories c on c.id = f.category_id
 where f.kind = 'expense' and f.external_ref is null and lower(btrim(c.name)) in ('devoluções', 'devolução');

-- 132) TRAVA: conta com papel e sem e-mail verdadeiro e confirmado (20261124003377, item 1.132). Só a contagem. Dá ERRO se houver
--      alguma: depois da migração ela não entra mais pelo código do WhatsApp e ficaria trancada. Antes de seguir, a
--      pessoa precisa de uma conta com e-mail, e o papel precisa passar para ela.
select case when count(*) = 0 then 'ok: toda conta com papel tem e-mail verdadeiro e confirmado'
            else ('BLOQUEADOR papel sem e-mail: ' || count(*) || ' conta(s)')::int::text end as resultado
  from auth.users u
 where u.deleted_at is null
   and (coalesce(btrim(u.email), '') = '' or u.email ~* '@dz23\.local$'
        or not (u.email_confirmed_at is not null
                or (u.invited_at is not null and coalesce(u.encrypted_password, '') = '')))
   and (exists (select 1 from public.shops s where s.owner_id = u.id)
        or exists (select 1 from public.shop_members m where m.user_id = u.id)
        or exists (select 1 from public.professionals p where p.user_id = u.id)
        or exists (select 1 from public.user_roles r where r.user_id = u.id and r.role::text not in ('user', 'customer')));

-- 108) Estabelecimentos que passam da meia-noite (20261124003256, roteiro item 1.108). SOMENTE LEITURA, não bloqueia.
--      Neles a reserva pela página pública passa a aceitar os horários depois das 00:00, que a grade já mostrava.
select h.shop_id, count(*) as dias_que_passam_da_meia_noite
  from public.business_hours h
 where not h.closed and h.opens_at is not null and h.closes_at < h.opens_at and h.closes_at <> time '00:00'
 group by h.shop_id
 order by h.shop_id;

-- 119) Comissão por sessão de pacote (20261124003179). SOMENTE LEITURA, não bloqueia. Uma linha por estabelecimento com
--      pacote em uso. sem_valor = pacotes com preço pago 0: cortesia ou venda antiga sem valor registrado, que não
--      geram comissão. abertos_sem_taxa = horários de pacote em que nem o serviço nem o profissional têm taxa.
select cp.shop_id, count(distinct cp.id) as pacotes_em_uso,
       count(distinct cp.id) filter (where cp.price_paid_cents = 0) as sem_valor,
       count(a.id) as horarios_abertos,
       count(a.id) filter (where coalesce(s.commission_pct, p.commission_pct, 0) = 0) as abertos_sem_taxa
  from public.client_packages cp
  left join public.appointment_status_history h on h.shop_id = cp.shop_id and h.evento = 'pacote'
       and h.detalhes ->> 'client_package_id' = cp.id::text
  left join public.appointments a on a.id = h.appointment_id and a.status::text in ('pending', 'confirmed')
  left join public.services s on s.id = a.service_id
  left join public.professionals p on p.id = a.professional_id
 where cp.status = 'active' or a.id is not null
 group by cp.shop_id
 order by 2 desc;

-- 191) Ramo que ninguém escolheu (20261124003451). SOMENTE LEITURA, não bloqueia. Estabelecimentos que vieram da plataforma,
--      de pré-cadastro ou de importação e estão só como barbearia, o valor que o banco punha sozinho. A migração NÃO muda o
--      ramo: cada dona recebe o aviso para confirmar no Início. Sem e-mail nem telefone; o nome ajuda a conferir.
select s.id, s.name, s.city, s.state, s.claim_status,
       case when c.shop_id is not null then 'plataforma' when s.source = 'pre_registration' then 'pré-cadastro' else 'importação' end as origem
  from public.shops s
  left join (select distinct shop_id from public.platform_shop_creations where shop_id is not null) c on c.shop_id = s.id
 where (c.shop_id is not null or s.source in ('pre_registration', 'csv_import'))
   and s.ramos = array['barbearia']
 order by origem, s.name;

-- 115) Pagamento contestado gravado por fora ANTES da 20261124003310. SOMENTE LEITURA, não bloqueia. Esperado: zero,
--      porque nada no app gravava CHARGEBACK. Se der mais, ele fica sem registro de contestação: confira na Stripe e avise o
--      responsável pelo projeto (roteiro, item 1.115). Só contagem e ids, sem valor nem dado de cliente.
select count(*) as contestados_sem_registro, coalesce(string_agg(p.id::text, ', '), '') as pagamentos
  from public.customer_payments p where p.status = 'CHARGEBACK';

-- 153) Estornos ANTERIORES à 20261124003311 que ela não corrige. SOMENTE LEITURA, não bloqueia. Esperado: zero nos dois.
--      fora_do_livro: feitos no painel da Stripe, que só geraram alerta; o Financeiro ainda conta o valor. falhos: saíram
--      e falharam; o Financeiro os devolveu ao estabelecimento, mas o valor está com a plataforma. Se der mais, avise o
--      responsável pelo projeto (roteiro, item 1.153). Só contagem e ids, sem valor nem dado de cliente.
select (select count(*) from public.payment_provider_events e
         where e.provider = 'stripe_cliente_alerta' and e.processing_error = 'estorno_fora_do_brizu') as fora_do_livro,
       count(*) as falhos, coalesce(string_agg(r.stripe_refund_id, ', '), '') as estornos_falhos
  from public.customer_payment_refunds r
 where r.status in ('FAILED', 'CANCELED') and r.stripe_refund_id is not null;

-- 126) O que a 20261124003396 encontra. SOMENTE LEITURA, não bloqueia. perdidas: contestações já perdidas, que continuam com o
--      Brizu mesmo depois de ligar a regra. a_refazer: devoluções que saíram e falharam; os repasses delas entram na fila quando
--      refazer_ligado for ligado. seguradas: conversas com segurar_ate preenchido por fora; esperado zero, porque a varredura
--      solta as que não têm contestação aberta (roteiro, item 1.126). Só contagem, sem valor nem dado de cliente.
select (select count(*) from public.customer_payment_disputes d where d.situacao = 'perdida') as perdidas,
       (select count(*) from public.customer_payment_refunds r
         where r.status in ('FAILED', 'CANCELED') and r.stripe_refund_id is not null and r.repasse_refeito_em is null) as a_refazer,
       (select count(*) from public.whatsapp_conversations c where c.segurar_ate is not null) as seguradas;

-- 197) O que a 20261124003458 encontra. SOMENTE LEITURA, não bloqueia. comandas: abertas em estabelecimento suspenso ou
--      bloqueado pela plataforma, que deixam de poder ser fechadas até a situação mudar. com_pago_online: as que já têm
--      pagamento online recebido; o valor é recalculado quando fecharem (roteiro, item 1.197). Só contagem.
select count(*) as comandas,
       count(*) filter (where exists (select 1 from public.customer_payments p
                                       where p.appointment_id = c.appointment_id and p.provider <> 'LOCAL'
                                         and p.status in ('PAID', 'PARTIALLY_REFUNDED'))) as com_pago_online
  from public.comandas c
  join public.shops s on s.id = c.shop_id
 where c.status = 'open'
   and (s.suspensa_em is not null
        or exists (select 1 from public.subscription_overrides v
                    where v.shop_id = s.id and v.active and v.action in ('cancel', 'block')
                      and (v.expires_at is null or v.expires_at > now())));

-- 205) O que a 20261124003465 encontra. SOMENTE LEITURA. Ela troca trechos das funções em vigor e muda a assinatura de duas:
--      com outra versão de alguma delas no banco, a chamada da tela ficaria ambígua. Tem de dizer "APROVADO" (roteiro, 1.205).
select case when fechar = 1 and devolver = 1 then 'APROVADO'
            else 'REPROVADO: dz23_close_comanda=' || fechar || ', brizu_devolver_no_balcao=' || devolver || ' (esperado 1 e 1)' end as resultado
  from (select (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'public' and p.proname = 'dz23_close_comanda') as fechar,
               (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'public' and p.proname = 'brizu_devolver_no_balcao') as devolver) passo205;

-- 224) O que a 20261124003483 encontra. SOMENTE LEITURA, não bloqueia. Caixas abertos na hora da subida: a conta deles passa a
--      somar a gorjeta em dinheiro que entrar daí em diante (roteiro, item 1.224). Só contagem.
select count(*) as caixas_abertos from public.cash_register_sessions where status = 'open';

-- 251) R64: contas só de WhatsApp que trocaram de número e ainda abrem com o antigo (20261124003513, item 1.251). SOMENTE LEITURA, não
--      bloqueia, sem mostrar número. "a_consertar" a migração acerta. "sem_porta" também sai do número antigo, mas o endereço do novo já
--      é de outra conta: essas pessoas põem e-mail no Perfil enquanto estão com a sessão aberta.
select count(*) as a_consertar,
       count(*) filter (where exists (select 1 from auth.users o where o.id <> t.id and o.email = t.novo)) as sem_porta
  from (select u.id, u.email, 'wa_' || regexp_replace(u.phone, '[^0-9]', '', 'g') || '@dz23.local' as novo
          from auth.users u
         where u.email ~ '^wa_[0-9]+@dz23\.local$' and coalesce(u.phone, '') <> '' and u.phone_confirmed_at is not null) t
 where t.email <> t.novo;

-- 319) TRAVA: telefone confirmado na conta sem a prova do número (item 1.319). SOMENTE LEITURA, só contagem. A pessoa nesse estado não
--      consegue confirmar o número pelo app. Tem de dizer "APROVADO"; com "REPROVADO", pare (roteiro, 1.319). Antes da 20261124002130
--      a prova ainda não existe: conta quem ela não vai provar sozinha (a regra de brizu_cadastro_provas_retroativas).
--      "fora_do_brasil" é o número sem o 55 ou de outro país: nunca ganha prova e não reprova.
with provas as (
  select x.user_id, x.valor
    from xmltable('/table/row' passing query_to_xml(
           case when to_regclass('private.brizu_cadastro_prova_canal') is null then 'select 1 where false'
                else 'select user_id, valor from private.brizu_cadastro_prova_canal where canal = ''phone''' end, false, false, '')
         columns user_id uuid path 'user_id', valor text path 'valor') as x
), contas as (
  -- "nacional": DDD e número, com o nono dígito no celular antigo, como a prova guarda
  select u.id, d.fone, case when d.fone ~ '^55[1-9]{2}[6-9][0-9]{7}$' then substr(d.fone, 3, 2) || '9' || substr(d.fone, 5)
                            when d.fone ~ '^55[0-9]{10,11}$' then substr(d.fone, 3) end as nacional,
         to_regclass('private.brizu_cadastro_prova_canal') is null and u.is_sso_user is not true and coalesce(u.encrypted_password, '') = ''
           and coalesce(u.email, '') = '' and u.confirmation_sent_at <= u.phone_confirmed_at and coalesce(u.phone_change, '') = ''
           and u.phone_change_sent_at is null as provara,
         exists (select 1 from public.shops s where s.owner_id = u.id)
           or exists (select 1 from public.shop_members m where m.user_id = u.id)
           or exists (select 1 from public.professionals p where p.user_id = u.id)
           or exists (select 1 from public.user_roles r where r.user_id = u.id and r.role::text not in ('user', 'customer')) as com_papel
    from auth.users u
    cross join lateral (select regexp_replace(u.phone, '[^0-9]', '', 'g') as fone) d
   where u.deleted_at is null and u.phone_confirmed_at is not null and d.fone <> ''
), sem_prova as (
  select c.com_papel, coalesce(c.nacional ~ '^[1-9]{2}(9[0-9]{8}|[2-5][0-9]{7})$', false) as do_brasil,
         exists (select 1 from auth.users o where o.id <> c.id and o.deleted_at is null
                    and o.email in ('wa_' || c.fone || '@dz23.local', 'wa_55' || c.nacional || '@dz23.local'))
           or exists (select 1 from provas p where p.user_id <> c.id and p.valor = c.nacional) as outra_conta
    from contas c
   where c.provara is not true
     and not exists (select 1 from provas p where p.user_id = c.id and p.valor = c.nacional)
)
select case when count(*) filter (where do_brasil) = 0 then 'APROVADO' else 'REPROVADO: telefone sem prova' end as resultado,
       count(*) filter (where do_brasil and not com_papel) as clientes,
       count(*) filter (where do_brasil and com_papel) as com_papel,
       count(*) filter (where do_brasil and outra_conta) as com_outra_conta_do_numero,
       count(*) filter (where not do_brasil) as fora_do_brasil
  from sem_prova;

-- 319b) TRAVA: a marca de banco de teste não pode existir em produção (20261124003588). SOMENTE LEITURA. Com ela, o Auth volta a aceitar
--      telefone sem código. Tem de dizer "APROVADO"; com "REPROVADO", pare e tire as duas marcas.
select case when to_regclass('private.ambiente_local') is null
             and not exists (select 1 from pg_db_role_setting s where s.setconfig::text like '%app.ambiente=local%') then 'APROVADO'
            else 'REPROVADO: banco marcado como de teste' end as resultado;

-- 278) R64: segundo fator em conta sem e-mail verdadeiro confirmado (20261124003538, item 1.278). SOMENTE LEITURA, não bloqueia. A migração
--      tira esses fatores: quem os ligou não provou nada, e a pessoa pode estar trancada. Também o que o dono do banco precisa poder fazer:
--      "pode_gatilho" falso é BLOQUEADOR.
select (select count(distinct f.user_id) from auth.mfa_factors f join auth.users u on u.id = f.user_id
         where u.email_confirmed_at is null or coalesce(u.email, '') = '' or u.email ~* '@dz23\.local$') as contas_a_destrancar,
       has_table_privilege('postgres', 'auth.mfa_factors', 'TRIGGER') as pode_gatilho;

-- 165) R64: a sessão de suporte (20261124003453) precisa de gatilho em auth.users e auth.mfa_factors, e do gancho da API.
--      SOMENTE LEITURA. Alguma coluna "false": a migração passa, mas a entrada do suporte fica FECHADA (é o esperado, não
--      contorne). Condição de lançamento no item 1.165 do roteiro.
select has_table_privilege(current_user, 'auth.users', 'TRIGGER') as gatilho_na_conta,
       has_table_privilege(current_user, 'auth.mfa_factors', 'TRIGGER') as gatilho_no_segundo_fator,
       has_table_privilege(current_user, 'auth.sessions', 'DELETE') as encerra_a_sessao,
       exists (select 1 from pg_db_role_setting d join pg_roles r on r.oid = d.setrole
                where r.rolname = 'authenticator'
                  and 'pgrst.db_pre_request=public.brizu_barrar_sessao_revogada' = any (d.setconfig)) as gancho_ligado;

-- 236) O que a 20261124003494 encontra. SOMENTE LEITURA. Ela muda a assinatura de brizu_vender_pacote: com outra versão no banco,
--      a chamada da tela ficaria ambígua. Tem de dizer "APROVADO" (roteiro, 1.236).
select case when count(*) = 1 then 'APROVADO' else 'REPROVADO: brizu_vender_pacote=' || count(*) || ' (esperado 1)' end as resultado
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'brizu_vender_pacote';

-- 202) R64: os gatilhos da 20261124003572 nas tabelas do Auth. SOMENTE LEITURA. Tem de dizer "APROVADO": sem a permissão a migração para
--      no meio do lote e nada dela entra (roteiro, item 1.202).
select case when bool_and(has_table_privilege(current_user, t, 'TRIGGER')) then 'APROVADO'
            else 'REPROVADO: sem permissão de gatilho em ' || string_agg(t, ', ') filter (where not has_table_privilege(current_user, t, 'TRIGGER')) end as resultado
  from unnest(array['auth.users', 'auth.identities', 'auth.mfa_factors']) t;

-- 207) R64: o que a 20261124003577 precisa nas tabelas do Auth: gatilho em auth.users e em auth.sessions, e referência a auth.sessions.
--      SOMENTE LEITURA. Tem de dizer "APROVADO": sem a permissão a migração para e nada dela entra (roteiro, item 1.207).
select case when has_table_privilege(current_user, 'auth.users', 'TRIGGER') and has_table_privilege(current_user, 'auth.sessions', 'TRIGGER')
                 and has_table_privilege(current_user, 'auth.sessions', 'REFERENCES') then 'APROVADO'
            else 'REPROVADO: falta permissão de gatilho em auth.users ou auth.sessions, ou de referência a auth.sessions' end as resultado;

-- 227) Clube de assinatura do cliente (20261124003486). SOMENTE LEITURA, não bloqueia. Planos do clube que já existem e
--      assinaturas antigas. Plano com benefício em outro formato não aceita cliente até a gestão escolher os serviços de novo;
--      assinatura antiga não tem período pago, então não aparece na tela nem dá desconto.
select (select count(*) from public.subscription_plans) as planos,
       (select count(*) from public.subscription_plans p
         where exists (select 1 from jsonb_array_elements(p.benefits) b
                        where jsonb_typeof(b) <> 'object' or b ->> 'service_id' is null or b ->> 'quantidade' is null)) as planos_de_outro_formato,
       (select count(*) from public.subscriptions) as assinaturas_antigas;

-- 133) R64-C: o que a limpeza única da 20261124003369 vai tirar das filas de envio. SOMENTE LEITURA, não bloqueia; só
-- contagem. Telefone e texto saem e não voltam; as linhas e as chaves ficam.
select count(*) filter (where o.status = 'DELIVERED') as envios_concluidos,
       count(*) filter (where o.status in ('FAILED', 'DEAD_LETTER')) as falhas_ha_mais_de_7_dias,
       count(*) filter (where o.status in ('PENDING', 'PROCESSING')) as de_mensagem_que_ja_nao_existe
  from public.outbox_events o
 where o.payload ?| array['to', 'text']
   and (o.status = 'DELIVERED'
        or (o.status in ('FAILED', 'DEAD_LETTER') and coalesce(o.processed_at, o.created_at) < now() - interval '7 days')
        or (o.event_type = 'WHATSAPP_REPLY_REQUESTED'
            and not exists (select 1 from public.whatsapp_messages m where m.id = o.aggregate_id)));

-- 307) R64: o que a 20261124003579 encontra. SOMENTE LEITURA. Tem de dizer "APROVADO": sem a permissão a migração para e nada dela entra
--      (roteiro, item 1.307). Ela regrava uma coluna de todas as contas e acaba com os pedidos de troca de e-mail feitos direto ao Auth.
select case when has_table_privilege(current_user, 'auth.users', 'TRIGGER') and has_table_privilege(current_user, 'auth.one_time_tokens', 'TRIGGER')
            then 'APROVADO: ' else 'REPROVADO: sem permissão de gatilho em auth.users ou auth.one_time_tokens; ' end
       || count(*) || ' contas, ' || count(*) filter (where coalesce(email_change_token_new, '') <> '' or coalesce(email_change_token_current, '') <> '')
       || ' com pedido de troca que vai acabar' as resultado
  from auth.users;

-- 318) Blog (20261124003586, roteiro item 1.318). SOMENTE LEITURA, não bloqueia. Artigos que apontam para imagem de outro
--      endereço: para quem visita ela já aparece quebrada, e o app novo não deixa acrescentar outra. Envie a imagem de novo
--      pela tela do blog. A conta é pelo caminho do Storage: imagem do próprio site com endereço completo também entra.
select count(*) as artigos_com_imagem_de_fora
  from public.blog_posts
 where coalesce(cover_url, '') ~ '^(https?:)?//(?!.*/storage/v1/)'
    or coalesce(og_image_url, '') ~ '^(https?:)?//(?!.*/storage/v1/)'
    or content_md ~ '!\[[^]]*\]\(\s*<?(https?:)?//(?![^) ]*/storage/v1/)';

-- 196) R66: estabelecimento com CNPJ que não passa na conferência (20261124003602). SOMENTE LEITURA, não bloqueia. A
--      migração não mexe neles: outra edição continua passando, e o CNPJ só é conferido quando alguém o troca. Se vier
--      mais que zero, avise a dona de cada um: esse CNPJ não sai no comprovante e não serve para a nota. Só ids.
with c as (
  select s.id, s.cnpj, regexp_replace(upper(s.cnpj collate "C"), '[^0-9A-Z]', '', 'g') as d
    from public.shops s where s.cnpj collate "C" ~ '[^ \t\n\v\f\r\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'
), v as (
  select c.id,
         c.cnpj collate "C" ~ '^[0-9A-Za-z./ \t\n\v\f\r\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff-]*$' and c.d ~ '^[0-9A-Z]{12}[0-9]{2}$' and c.d !~ '^(.)\1*$'
         and not exists (
           select 1 from generate_series(12, 13) as base
            cross join lateral (
              select sum((ascii(substr(c.d, i, 1)) - 48) * (2 + (base - i) % 8)) % 11 as resto
                from generate_series(1, base) as i) as r
            where substr(c.d, base + 1, 1) <> (case when r.resto < 2 then 0 else 11 - r.resto end)::text) as valido
    from c
)
select count(*) filter (where not valido) as cnpj_invalidos, count(*) as com_cnpj,
       coalesce(string_agg(id::text, ', ') filter (where not valido), '') as estabelecimentos
  from v;

-- 645) INFORMATIVO: regras de resposta automática ligadas que vão começar a responder (20261124003645, roteiro item 1.645)
select count(*) as regras_ligadas, count(distinct shop_id) as estabelecimentos from public.whatsapp_auto_replies where active and trigger_keywords <> '{}';

-- 700) Linhas antigas de horário por profissional (20261124003700, roteiro item 1.700). SOMENTE LEITURA, não bloqueia.
--      Nenhuma tela as gravava. Depois da migração continuam sem efeito, e saem quando alguém salvar o horário da pessoa.
select s.shop_id, count(*) as linhas_antigas, count(distinct s.professional_id) as profissionais
  from public.professional_regular_schedule s
 group by s.shop_id
 order by 2 desc;

-- 288) O que a 20261124003732 encontra. SOMENTE LEITURA. Ela tira a coluna business_segments e não apaga dado: com alguma área
--      gravada, ela para sem mudar nada, depois de a 003731 já ter entrado. Tem de dizer "APROVADO" (roteiro, 1.288).
select case when count(*) = 0 then 'APROVADO'
            else 'REPROVADO: ' || count(*) || ' estabelecimento(s) com área gravada em shop_onboarding_state.business_segments' end as resultado
  from public.shop_onboarding_state o
 where coalesce(to_jsonb(o) -> 'business_segments', '[]'::jsonb) not in ('null'::jsonb, '[]'::jsonb);

-- 288b) Quem ainda usa o que a 20261124003731 e a 20261124003732 retiram. SOMENTE LEITURA. Rodar com todas as
--       anteriores já aplicadas, logo antes da 003731. Tem de dizer "APROVADO" (roteiro, 1.288). Qualquer nome citado:
--       PARE. O banco deixa apagar uma função que outra chama pelo nome dentro do corpo, e o erro só apareceria no uso.
with procurado(padrao) as (values ('\m(beauty_onboarding_readiness|complete_beauty_onboarding|beauty_team_has_dependencies|create_beauty_shop_with_owner|dz23_save_beauty_professional_profile|dz23_replace_professional_schedule|dz23_can_manage_beauty_schedule|guard_beauty_schedule_write|lock_beauty_services_write|lock_beauty_team_write|mark_beauty_services_write|mark_beauty_team_write|validate_beauty_schedule_snapshot|validate_beauty_services_snapshot|validate_beauty_team_snapshot|protect_beauty_onboarding_completion|validate_beauty_business_segments|latest_beauty_schedule_writer|latest_beauty_services_writer|latest_beauty_team_writer|beauty_marketplace_shop_stats|beauty_marketplace_shops|beauty_public_professionals|beauty_public_services|beauty_schedule_write_guard|beauty_services_write_guard|beauty_team_write_guard|business_segments)\M')),
retiradas(oid) as (
  select to_regprocedure(v.assinatura)::oid from (values
    ('public.beauty_onboarding_readiness(uuid)'), ('public.complete_beauty_onboarding(uuid)'),
    ('public.beauty_team_has_dependencies(uuid, uuid[])'), ('public.create_beauty_shop_with_owner(text, text, text)'),
    ('private.create_beauty_shop_with_owner(text, text, text)'), ('public.dz23_save_beauty_professional_profile(uuid, uuid, boolean, text, boolean, text, boolean, text, boolean, boolean, uuid[])'),
    ('public.dz23_replace_professional_schedule(uuid, uuid, jsonb)'), ('public.dz23_can_manage_beauty_schedule(uuid)'),
    ('public.guard_beauty_schedule_write()'), ('public.lock_beauty_services_write()'),
    ('public.lock_beauty_team_write()'), ('public.mark_beauty_services_write()'),
    ('public.mark_beauty_team_write()'), ('public.validate_beauty_schedule_snapshot()'),
    ('public.validate_beauty_services_snapshot()'), ('public.validate_beauty_team_snapshot()'),
    ('private.protect_beauty_onboarding_completion()'), ('public.validate_beauty_business_segments()'),
    ('public.latest_beauty_schedule_writer(uuid)'), ('public.latest_beauty_services_writer(uuid)'),
    ('public.latest_beauty_team_writer(uuid)')
  ) as v(assinatura)
),
guardas(oid) as (
  select to_regclass(v.tabela)::oid from (values
    ('public.beauty_schedule_write_guard'), ('public.beauty_services_write_guard'),
    ('public.beauty_team_write_guard')
  ) as v(tabela)
),
gatilhos_retirados(tabela, nome) as (values
    ('public.business_hours', 'beauty_schedule_10_lock'), ('public.shops', 'beauty_schedule_10_lock'),
    ('public.business_hours', 'beauty_schedule_20_snapshot'), ('public.shops', 'beauty_schedule_20_snapshot'),
    ('public.business_hours', 'beauty_schedule_30_mark'), ('public.shops', 'beauty_schedule_30_mark'),
    ('public.services', 'beauty_services_10_lock'), ('public.services', 'beauty_services_20_snapshot'),
    ('public.services', 'beauty_services_30_mark'), ('public.professional_services', 'beauty_team_10_lock'),
    ('public.professionals', 'beauty_team_10_lock'), ('public.professional_services', 'beauty_team_20_snapshot'),
    ('public.professionals', 'beauty_team_20_snapshot'), ('public.professional_services', 'beauty_team_30_mark'),
    ('public.professionals', 'beauty_team_30_mark'), ('public.shops', 'protect_beauty_onboarding_completion'),
    ('public.shop_onboarding_state', 'validate_beauty_business_segments')
),
achados(onde) as (
  select 'função ' || p.oid::regprocedure::text
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    cross join procurado x
   where n.nspname not in ('pg_catalog', 'information_schema')
     and not exists (select 1 from retiradas r where r.oid = p.oid)
     -- só sai o comentário de linha inteira: cortar no meio da linha esconderia uma chamada depois de um '--' em texto
     and regexp_replace(p.prosrc, '(^|\n)[ \t]*--[^\n]*', '\1', 'g') ~ x.padrao
  union all
  select 'política ' || pol.policyname || ' em ' || pol.schemaname || '.' || pol.tablename
    from pg_policies pol
    cross join procurado x
   where coalesce(pol.qual, '') || ' ' || coalesce(pol.with_check, '') ~ x.padrao
     and not exists (select 1 from guardas g
                      where g.oid = to_regclass(format('%I.%I', pol.schemaname, pol.tablename))::oid)
  union all
  select 'gatilho ' || t.tgname || ' em ' || t.tgrelid::regclass::text
    from pg_trigger t
    cross join procurado x
   where not t.tgisinternal
     and not exists (select 1 from gatilhos_retirados r
                      where to_regclass(r.tabela) = t.tgrelid and r.nome = t.tgname)
     and not exists (select 1 from guardas g where g.oid = t.tgrelid)
     and (exists (select 1 from retiradas r where r.oid = t.tgfoid) or pg_get_triggerdef(t.oid) ~ x.padrao)
)
select case when count(*) = 0 then 'APROVADO'
            else 'REPROVADO: ainda usa o que sai: ' || string_agg(onde, ', ' order by onde) end as resultado
  from achados;

-- 1192) Lista de clientes com teto (20261124003661, roteiro item 1.192). SOMENTE LEITURA, não bloqueia.
--      Informa o tamanho do que passa a vir só por função: depois do deploy o contato (telefone, e-mail, aniversário)
--      só sai por brizu_lista_de_clientes / brizu_contatos_das_fichas / brizu_meu_contato / brizu_contas_de_fidelidade,
--      com teto e registro. A lista, a busca, a agenda, a ficha e o resgate seguem pela função; o nome segue direto.
select count(*) as fichas, count(distinct shop_id) as estabelecimentos,
       count(*) filter (where phone is not null and phone <> '') as com_telefone,
       count(*) filter (where email is not null and email <> '') as com_email
  from public.clients;
