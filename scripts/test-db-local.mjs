#!/usr/bin/env node
/**
 * Roda no Supabase LOCAL (contêiner brizu-supabase-db) as verificações de banco
 * que nada mais executava: supabase/verificacoes/*.sql e os tests/sql que não
 * estão em scripts/test-booking-readiness.mjs.
 *
 *   npm run test:db-local                       (contêiner padrão)
 *   BRIZU_DB_CONTAINER=outro npm run test:db-local
 *
 * Garantias:
 *  - Só roda em banco marcado como local (tabela private.ambiente_local E a
 *    marca app.ambiente=local gravada por ALTER DATABASE). Produção não tem as
 *    marcas: o script recusa antes de tocar em qualquer dado.
 *  - Cada .sql roda com ON_ERROR_STOP dentro da sua própria transação, que o
 *    roteiro desfaz (ROLLBACK). Os roteiros .sh gravam de verdade (precisam de
 *    duas conexões) e apagam o que criaram no fim.
 *  - Não deixa dado: conta as linhas de todas as tabelas antes e depois de cada
 *    arquivo e falha se alguma contagem mudou (fora as tabelas que o próprio
 *    app local muda sozinho, listadas em VOLATEIS). O banco local é
 *    compartilhado (outras sessões, o app, o pg_cron): uma diferença é
 *    reconferida 3 vezes, com 10 s entre elas, e só falha se continuar — um
 *    roteiro alheio que cria e apaga os seus dados não acusa sobra falsa.
 *  - Uma execução por vez: o script segura uma trava de sessão no banco
 *    (pg_advisory_lock) do começo ao fim; uma segunda cópia espera. No CI o job
 *    também tem grupo de concorrência único.
 *  - Falha (saída 1) se qualquer verificação falhar.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { alvoDoBanco, semMarcaDoCi } from "./db/alvo-do-banco.mjs";
import { SH_PERMITIDOS, temLinhaFinal } from "./db/roteiros-sh.mjs";

// UMA variável (BRIZU_DB_CONTAINER); SUPABASE_DB_CONTAINER para outro contêiner é recusada
const CONTAINER = alvoDoBanco();
/** BRIZU_SEM_SH=1: só os .sql. Saída de EMERGÊNCIA; o ensaio descartável roda os .sh. */
const SEM_SH = process.env.BRIZU_SEM_SH === "1";
/**
 * Os .sh criam e apagam dados e matam sessões: só rodam onde o alvo é DESCARTÁVEL.
 * Autorização explícita: CI numa máquina do GitHub (GITHUB_ACTIONS=true E RUNNER_ENVIRONMENT=github-hosted, definidos
 * pelo runner; contêiner criado na hora; o runner self-hosted do PC usa o banco compartilhado e não conta), com a
 * marca desta execução no próprio banco (semMarcaDoCi, de scripts/db/alvo-do-banco.mjs), ou o roteiro
 * scripts/db/ensaio-descartavel.sh (BRIZU_ALVO_DESCARTAVEL=1 E contêiner com o nome sorteado
 * brizu-ensaio-[<sessão>-]<12 hex> E rótulo brizu.ensaio igual ao token BRIZU_ENSAIO_TOKEN, que só o
 * roteiro cria e confere por docker inspect). No banco local do PC
 * (brizu-supabase-db, compartilhado) os .sh são pulados.
 */
const NOME_SORTEADO = /^brizu-ensaio-([a-z0-9]{1,16}-)?[0-9a-f]{12}$/;
const rotuloDoEnsaio = () => {
  const r = spawnSync(
    "docker",
    ["inspect", "--format", '{{index .Config.Labels "brizu.ensaio"}}', CONTAINER],
    { encoding: "utf8" },
  );
  return r.status === 0 ? r.stdout.trim() : "";
};
const NO_CI_DO_GITHUB =
  process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted";
// no CI, sem a marca desta execução no banco o executor REPROVA: pular os .sh em
// silêncio deixaria o job verde sem as provas
if (NO_CI_DO_GITHUB) {
  const falta = semMarcaDoCi(CONTAINER);
  if (falta) {
    console.error(
      `RECUSADO: ${CONTAINER} não é banco descartável (${falta}). No CI o test-db-local não pula as provas em silêncio.`,
    );
    process.exit(2);
  }
}
const ALVO_DESCARTAVEL =
  NO_CI_DO_GITHUB ||
  (process.env.BRIZU_ALVO_DESCARTAVEL === "1" &&
    NOME_SORTEADO.test(CONTAINER) &&
    /^[0-9a-f]{24}$/.test(process.env.BRIZU_ENSAIO_TOKEN ?? "") &&
    rotuloDoEnsaio() === process.env.BRIZU_ENSAIO_TOKEN);

/** Verificação de DEPLOY em produção (exige Vault e cron agendados): não é teste local. */
const FORA = new Set(["supabase/verificacoes/deploy-rotinas-agendadas.sql"]);

/** Já rodam em banco descartável pelo scripts/test-booking-readiness.mjs (CI). */
const JA_NO_CI = new Set([
  "tests/sql/booking-readiness-assignment-fixture.sql",
  "tests/sql/booking-readiness-assignment-assertions.sql",
  "tests/sql/booking-duration-fixture.sql",
  "tests/sql/booking-duration-assertions.sql",
  "tests/sql/evolution-operation-fixture.sql",
  "tests/sql/evolution-operation-assertions.sql",
]);

/**
 * Tabelas que o app local e o pg_cron mudam sozinhos enquanto o script roda, e
 * por isso ficam fora da prova de "não deixou dado":
 *  - auth.audit_log_entries, refresh_tokens, sessions, flow_state,
 *    mfa_amr_claims: login e
 *    renovação de sessão de quem usa o app local;
 *  - cron.job_run_details, net._http_response, net.http_request_queue: cada
 *    rotina agendada do pg_cron e cada chamada HTTP do pg_net;
 *  - rate_limit_buckets, idempotency_keys: contadores e chaves que toda
 *    requisição do app grava;
 *  - domain_events, outbox_events: eventos que o app emite e o consumidor apaga;
 *  - marketplace_events, blog_post_views: telemetria de navegação.
 */
const VOLATEIS = new Set([
  "auth.audit_log_entries",
  "auth.refresh_tokens",
  "auth.sessions",
  "auth.flow_state",
  "auth.mfa_amr_claims",
  "cron.job_run_details",
  "net._http_response",
  "net.http_request_queue",
  "public.rate_limit_buckets",
  "public.idempotency_keys",
  "public.domain_events",
  "public.outbox_events",
  // o despachante da fila (outbox) move para cá o que falha sem parar: muda
  // sozinho, por atividade alheia ao roteiro
  "public.dead_letter_events",
  "public.marketplace_events",
  "public.blog_post_views",
  // só a limpeza diária da Sofia grava aqui (pg_cron, 03:30 UTC): no banco novo do
  // CI a primeira passagem cria 14 linhas e reprovava o roteiro que estivesse rodando
  "private.brizu_limpeza_sofia_resultado",
  // registros permanentes gravados como efeito correto dos fluxos exercitados,
  // nunca apagados em produção, então uma linha a mais não é sobra de limpeza:
  //  - platform_audit_log: rastro do suporte (gatilho que só dispara dentro de
  //    uma sessão de suporte, 20261124003596) + ações da plataforma; INSERT/
  //    UPDATE/DELETE/TRUNCATE revogados, logo é impossível limpar por roteiro.
  //  - lgpd_gestao_mudou: registro LGPD de troca de gestão (20261124003480), mantido.
  //  - brizu_conta_mudou_de_maos: marca de que a conta trocou de mãos
  //    (20261124003593, janela de segurança do login), nunca apagada.
  "public.platform_audit_log",
  "private.lgpd_gestao_mudou",
  "private.brizu_conta_mudou_de_maos",
]);

/**
 * Roteiros que precisam de superusuário. estado-assinatura-atomico faz
 * SET SESSION AUTHORIZATION authenticator para provar a guarda como a API a vê
 * (os gatilhos de shops liberam session_user = postgres; via PostgREST a sessão
 * é authenticator). No Supabase o postgres não é superusuário; supabase_admin é.
 */
// Rodando como postgres, esse roteiro dá FALSO POSITIVO: "a dona não pode
// alterar plan_origem" falha porque guard_shop_privileged_columns libera
// session_user = postgres (a sessão direta do servidor), e o UPDATE passa. Pela
// API (authenticator) o gatilho barra. Por isso ele roda como supabase_admin.
// fila-espera-equipe faz o mesmo pela mesma razão: is_shop_staff libera session_user
// = postgres, então a prova por papel só vale numa sessão authenticator.
const USUARIO = new Map([
  // vigia-das-rotinas: grava em cron.job_run_details para simular a execução de uma rotina só SQL (20261124003660)
  ["tests/sql/vigia-das-rotinas.sql", "supabase_admin"],
  // poda-do-historico-do-cron: grava e apaga em cron.job_run_details (20261124003665)
  ["tests/sql/poda-do-historico-do-cron.sql", "supabase_admin"],
  // faltas-e-cancelar-do-numero: por papel e com o plano em somente leitura (20261124003591), via authenticator
  ["tests/sql/faltas-e-cancelar-do-numero.sql", "supabase_admin"],
  // caminho-ate-assinar: a prova entra como authenticator, como a API (20261124003775)
  ["tests/sql/caminho-ate-assinar.sql", "supabase_admin"],
  // indicacao-entre-estabelecimentos: a prova entra como authenticator, como a API (20261124003760)
  ["tests/sql/indicacao-entre-estabelecimentos.sql", "supabase_admin"],
  // primeiras-respostas: a prova entra como authenticator, como a API (20261124003770)
  ["tests/sql/primeiras-respostas.sql", "supabase_admin"],
  // reivindicacao-aprovada-pela-plataforma: recusas por has_role fora da sessão postgres (20261124003632)
  ["tests/sql/reivindicacao-aprovada-pela-plataforma.sql", "supabase_admin"],
  // unidades-somadas: a regra de dona e o teste grátis só valem fora da sessão postgres (20261124003750)
  ["tests/sql/unidades-somadas.sql", "supabase_admin"],
  // dominio-proprio: recusas por papel fora da sessão postgres (20261124003755)
  ["tests/sql/dominio-proprio.sql", "supabase_admin"],
  ["supabase/verificacoes/estado-assinatura-atomico.sql", "supabase_admin"],
  ["supabase/verificacoes/fila-espera-equipe.sql", "supabase_admin"],
  // vitrine-publica-da-loja: prova como anon e como logado sem vínculo, via authenticator
  ["supabase/verificacoes/vitrine-publica-da-loja.sql", "supabase_admin"],
  // cartao-do-cliente-gerencia: prova por papel (recepção x gerente x dona), via authenticator
  ["supabase/verificacoes/cartao-do-cliente-gerencia.sql", "supabase_admin"],
  // posse-do-numero-whatsapp: a dona logada (authenticator) não grava o número nem a posse (20261124003122)
  ["supabase/verificacoes/posse-do-numero-whatsapp.sql", "supabase_admin"],
  // referencia-externa-so-servidor: a dona logada (authenticator) não forja external_ref
  ["supabase/verificacoes/referencia-externa-so-servidor.sql", "supabase_admin"],
  // gerencia-sem-super-admin: matriz por papel das 23 superfícies de is_shop_manager, via authenticator
  ["supabase/verificacoes/gerencia-sem-super-admin.sql", "supabase_admin"],
  // clientes-com-clube: prova por papel (recepção x outra loja x sem vínculo), via authenticator
  ["supabase/verificacoes/clientes-com-clube.sql", "supabase_admin"],
  // pagar-comissoes-so-dona: dona x outra dona x gerente x super_admin x anon, via authenticator
  ["supabase/verificacoes/pagar-comissoes-so-dona.sql", "supabase_admin"],
  // comissoes-somadas-no-banco: resumo, lista e "pagar todas" por papel (20261124003146), via authenticator
  ["tests/sql/comissoes-somadas-no-banco.sql", "supabase_admin"],
  // comissao-por-sessao-de-pacote: a chave e a lista por papel (20261124003179), via authenticator
  ["tests/sql/comissao-por-sessao-de-pacote.sql", "supabase_admin"],
  // usar-sessao-com-quem-atendeu: baixa sem agendamento por papel e reserva da Sofia (20261124003183), via authenticator
  ["tests/sql/usar-sessao-com-quem-atendeu.sql", "supabase_admin"],
  // metas-por-profissional: metas por papel, mês encerrado e plano gratuito (20261124003441), via authenticator
  ["tests/sql/metas-por-profissional.sql", "supabase_admin"],
  // checkin-janela-e-desfazer-chegada: desfazer chegada por papel e loja em modo
  // leitura (dz23_can_write libera session_user postgres), via authenticator
  ["tests/sql/checkin-janela-e-desfazer-chegada.sql", "supabase_admin"],
  // escopo-do-ator-na-agenda: o wrapper do servidor para a regra da escrita (20261124002985)
  ["tests/sql/escopo-do-ator-na-agenda.sql", "supabase_admin"],
  // conta-do-profissional-so-pelo-servidor: a dona logada (authenticator) não liga nem solta a conta da ficha;
  // o papel authenticated não troca de papel (SET SESSION AUTHORIZATION) (20261124003145)
  ["tests/sql/conta-do-profissional-so-pelo-servidor.sql", "supabase_admin"],
  // profissional-marca-falta: o profissional marca falta só no próprio atendimento
  // (20261124002980), por papel e loja, via authenticator
  ["tests/sql/profissional-marca-falta.sql", "supabase_admin"],
  // historico-do-atendimento: a RPC do histórico e a leitura direta só dos operadores (20261124003005)
  ["tests/sql/historico-do-atendimento.sql", "supabase_admin"],
  // ficha-do-cliente: ler e gravar a ficha de saúde por papel, alertas e registro de acesso (20261124003176)
  ["tests/sql/ficha-do-cliente.sql", "supabase_admin"],
  // registro-do-atendimento: gravar, corrigir e ler o registro técnico por papel (20261124003176)
  ["tests/sql/registro-do-atendimento.sql", "supabase_admin"],
  // trocar-profissional: o destino atende o serviço e o histórico diz de quem para quem (20261124003025)
  ["tests/sql/trocar-profissional.sql", "supabase_admin"],
  // as comissões e a venda de pacote pela recepção: por papel e com o plano bloqueado, como a API (20261124003474 a 3559)
  ["tests/sql/questionar-comissao.sql", "supabase_admin"],
  ["tests/sql/recepcao-vende-pacote.sql", "supabase_admin"],
  ["tests/sql/atendimento-sem-comissao.sql", "supabase_admin"],
  ["tests/sql/adiantamento.sql", "supabase_admin"],
  ["tests/sql/comissao-de-servico-devolvido.sql", "supabase_admin"],
  ["tests/sql/pagar-comissao-vira-despesa.sql", "supabase_admin"],
  // trocar-servico: comanda, clube, dinheiro, papéis e um aviso por troca (20261124003549)
  ["tests/sql/trocar-servico.sql", "supabase_admin"],
  // preco-por-profissional: autoridade por vínculo e valor a confirmar (20261124003200)
  ["tests/sql/preco-por-profissional.sql", "supabase_admin"],
  // horario-do-dia: a regra única do expediente no banco (CHECK da duração e salvar_expediente_cas, 20261124003030)
  ["tests/sql/horario-do-dia.sql", "supabase_admin"],
  // horario-duracao-zero-no-motor: private.brizu_no_expediente trata abertura igual ao fechamento como sem expediente (20261124003035)
  ["tests/sql/horario-duracao-zero-no-motor.sql", "supabase_admin"],
  // expediente-uma-regua: os oito caminhos que gravam horário respondem como a régua única, nos dois lados da meia-noite (20261124003256)
  ["tests/sql/expediente-uma-regua.sql", "supabase_admin"],
  // horario-do-profissional: o horário próprio em sete caminhos de reserva, e quem lê e salva (20261124003700)
  ["tests/sql/horario-do-profissional.sql", "supabase_admin"],
  // horario-especial: o horário de uma data por papel, sem motivo para o visitante, e valendo na régua (20261124003701)
  ["tests/sql/horario-especial.sql", "supabase_admin"],
  // intervalo-entre-sessoes: marcar, mover, remarcar e a Sofia com o pacote, em cada papel (20261124003702)
  ["tests/sql/intervalo-entre-sessoes.sql", "supabase_admin"],
  // remove-sync-beauty-onboarding-schedule: saem as funções de onboarding de horário sem chamador (20261124003050)
  ["tests/sql/remove-sync-beauty-onboarding-schedule.sql", "supabase_admin"],
  // remove-onboarding-sem-chamador: saem read_..._schedule_v2 e sync_..._services/team, sem chamador (20261124003070)
  ["tests/sql/remove-onboarding-sem-chamador.sql", "supabase_admin"],
  // remove-leituras-onboarding-sem-chamador: saem as três leituras do onboarding sem chamador (20261124003090)
  ["tests/sql/remove-leituras-onboarding-sem-chamador.sql", "supabase_admin"],
  ["tests/sql/fila-worker-prioridade.sql", "supabase_admin"],
  // gerencia-ativa-profissional: desativar e reativar por papel, plano vencido e limite
  // do plano (20261124003388), via authenticator
  ["tests/sql/gerencia-ativa-profissional.sql", "supabase_admin"],
  // cliente-remarca-loja-ativa: o cliente remarca na loja ativa e a loja sem
  // plano o barra (dz23_can_write libera session_user postgres; 20261124002570),
  // via authenticator
  ["tests/sql/cliente-remarca-loja-ativa.sql", "supabase_admin"],
  // gerencia-le-em-modo-leitura: a gerência lê cinco cadastros com a loja em modo
  // de leitura e a escrita segue barrada (20261124002690), via authenticator
  ["tests/sql/gerencia-le-em-modo-leitura.sql", "supabase_admin"],
  // politica-desligada-e-recepcao-le-lembretes: a recepção lê e não edita os lembretes
  // e a política de cancelamento nasce desligada (20261124002710), via authenticator
  ["tests/sql/politica-desligada-e-recepcao-le-lembretes.sql", "supabase_admin"],
  // codigo-ibge-da-loja: a lista do IBGE só se lê e o código da loja vem do único
  // município com o mesmo nome, nunca adivinhado (20261124002730), via authenticator
  ["tests/sql/codigo-ibge-da-loja.sql", "supabase_admin"],
  // fuso confirmado pela loja: a API como authenticator (20261124003260)
  ["tests/sql/fuso-sugerido-e-confirmado.sql", "supabase_admin"],
  // lgpd-descarte-apos-prazo: a porta da guarda dos registros imutáveis só abre
  // para postgres; o teste precisa de OUTRO papel que ignora RLS para provar que
  // o GUC forjado não basta (20261124002780)
  ["tests/sql/lgpd-descarte-apos-prazo.sql", "supabase_admin"],
  // feriados-regionais-importacao: authenticated lê os feriados e não importa nem grava
  // (20261124002740), via authenticator
  ["tests/sql/feriados-regionais-importacao.sql", "supabase_admin"],
  // dias-fechados-regionais-e-proprios: dona e gerente fecham feriado nacional,
  // regional e "Outro dia fechado"; a recepção e o cliente não (20261124002750)
  ["tests/sql/dias-fechados-regionais-e-proprios.sql", "supabase_admin"],
  // rpcs-da-sessao: baixa de pacote, horário, conflito e trava por papel e loja em
  // modo leitura, via authenticator
  ["tests/sql/rpcs-da-sessao.sql", "supabase_admin"],
  // cadastro-carimbo-reconfirmacao: a entrada por código só vale vinda da conexão
  // do GoTrue (SET SESSION AUTHORIZATION supabase_auth_admin; 20261124002150)
  ["tests/sql/cadastro-carimbo-reconfirmacao.sql", "supabase_admin"],
  // convite-pre-cadastro-atomico: emissão do convite como a API (service_role via
  // authenticator), quem não é super_admin e falha forçada na gravação
  ["tests/sql/convite-pre-cadastro-atomico.sql", "supabase_admin"],
  // convite-reemissao-forcada: status esperado conferido com a linha travada e
  // reemissão forçada com motivo e auditoria (20261124002080), via authenticator
  ["tests/sql/convite-reemissao-forcada.sql", "supabase_admin"],
  // registrar-token-aparelho: troca atômica de dono do token de push
  // (20261124002110), via authenticator
  ["tests/sql/registrar-token-aparelho.sql", "supabase_admin"],
  // token-aparelho-vinculo: logout pela RPC, escrita direta recusada e token que
  // cai com o vínculo (20261124002120), via authenticator
  ["tests/sql/token-aparelho-vinculo.sql", "supabase_admin"],
  // super-admin-exige-aal2: o papel super_admin só com o segundo fator, por papel e
  // JWT (aal1, sem aal, aal2, dona, service_role), via authenticator
  ["tests/sql/super-admin-exige-aal2.sql", "supabase_admin"],
  // plataforma-cria-loja-atomica: criação de loja como a API (service_role via
  // authenticator), falha forçada no meio e repetição com a mesma chave
  ["tests/sql/plataforma-cria-loja-atomica.sql", "supabase_admin"],
  // financeiro-da-dona: Pagamentos e indicadores só para a dona, por papel e
  // loja (20261124002160), e fechamento real por dz23_close_comanda, via authenticator
  ["tests/sql/financeiro-da-dona.sql", "supabase_admin"],
  // financeiro-somado-no-banco: o mês e os lançamentos por papel (20261124003153), via authenticator
  ["tests/sql/financeiro-somado-no-banco.sql", "supabase_admin"],
  // relatorio-da-loja: as contas de Relatórios por papel (20261124003154), via authenticator
  ["tests/sql/relatorio-da-loja.sql", "supabase_admin"],
  // devolucoes-separadas: a parte das despesas que é devolução, nas duas telas (20261124003162)
  ["tests/sql/devolucoes-separadas.sql", "supabase_admin"],
  // numeros-da-plataforma: contagens e somas das telas da plataforma, só para o servidor (20261124003592)
  ["tests/sql/numeros-da-plataforma.sql", "supabase_admin"],
  // receita-da-comanda: uma comanda fechada gera uma receita, com caixa aberto e
  // fechado, e comanda fechada imutável (20261124002790), via authenticator
  ["tests/sql/receita-da-comanda.sql", "supabase_admin"],
  // receita-do-atendimento: concluir e cobrar geram uma receita, no dia da loja
  // (20261124003148), abrindo e fechando a comanda como authenticated
  ["tests/sql/receita-do-atendimento.sql", "supabase_admin"],
  // pago-online-na-comanda: o sinal desconta na comanda e fica fora do caixa (20261124003149)
  ["tests/sql/pago-online-na-comanda.sql", "supabase_admin"],
  // devolucao-e-valor-retido: a devolução é despesa ligada à receita, e o que fica na falta ou no
  // cancelamento vira receita (20261124003156)
  ["tests/sql/devolucao-e-valor-retido.sql", "supabase_admin"],
  // livro-bate-com-o-dinheiro: sequências sorteadas (semente fixa) de pagar, cobrar, cancelar, faltar,
  // devolver e ficar com o valor; receitas menos devoluções = online que ficou + balcão (20261124003156)
  ["tests/sql/livro-bate-com-o-dinheiro.sql", "supabase_admin"],
  // devolver-no-balcao: a dona e a sócia devolvem o que entrou no balcão e desfazem, com rastro
  // (20261124003161)
  ["tests/sql/devolver-no-balcao.sql", "supabase_admin"],
  // quem-grava-no-livro: a lista comentada das funções que gravam em finance_entries. As guardas do
  // livro confiam em função do banco (20261124003156), então função nova tem de passar por ali
  ["tests/sql/quem-grava-no-livro.sql", "supabase_admin"],
  // caixa-e-item-conferidos: caixa só pelas funções, item com conta que fecha e preço mudado no
  // balcão registrado para a gestão (20261124003372)
  ["tests/sql/caixa-e-item-conferidos.sql", "supabase_admin"],
  // concluir-sem-cobranca: a comanda que o clube ou o pacote cobre fecha com zero, por papel (20261124003560), via authenticator
  ["tests/sql/concluir-sem-cobranca.sql", "supabase_admin"],
  // passar-o-turno: conta, passa e confere o caixa como cada papel, com session_user authenticator (20261124003539)
  ["tests/sql/passar-o-turno.sql", "supabase_admin"],
  // lancar-com-data-e-caixa: lançar, corrigir e cancelar à mão, por papel (20261124003556), via authenticator
  ["tests/sql/lancar-com-data-e-caixa.sql", "supabase_admin"],
  // livro-so-pelas-rotinas: nenhum papel grava direto em finance_entries (20261124003562), via authenticator
  ["tests/sql/livro-so-pelas-rotinas.sql", "supabase_admin"],
  // excluir-cadastro-usado-em-comanda: serviço e produto vendidos saem do cadastro sem mudar a venda
  // (20261124003374)
  ["tests/sql/excluir-cadastro-usado-em-comanda.sql", "supabase_admin"],
  // limpeza-dos-baldes-vencidos: todo contador vencido sai, e esperar a limpeza não dá cota nova (20261124003322)
  ["tests/sql/limpeza-dos-baldes-vencidos.sql", "supabase_admin"],
  // descarte-do-que-venceu: dado pessoal vencido sai sozinho, e a conta excluída leva o resto (20261124003382)
  ["tests/sql/descarte-do-que-venceu.sql", "supabase_admin"],
  // filas-prazo-de-guarda: eventos e envios saem depois do prazo, e a trilha de campanha fica (20261124003535)
  ["tests/sql/filas-prazo-de-guarda.sql", "supabase_admin"],
  // contestacao-de-pagamento: uma linha por contestação, o status do pagamento acompanha, o livro não
  // muda, e Estornar e "Ficar com o valor" travam enquanto o banco decide (20261124003310)
  ["tests/sql/contestacao-de-pagamento.sql", "supabase_admin"],
  // contestacao-perdida: com a regra ligada e os termos aceitos, a perdida sai do repasse uma vez e volta uma vez; a venda
  // antiga nunca; a conversa fica guardada; quem vê; e "baixar meus dados" (20261124003396)
  ["tests/sql/contestacao-perdida.sql", "supabase_admin"],
  // estorno-feito-no-painel: o que o cliente recebeu e o que saiu do estabelecimento são duas contas, e devolução que
  // falhou fica com a plataforma até o repasse ser refeito (20261124003311)
  ["tests/sql/estorno-feito-no-painel.sql", "supabase_admin"],
  // sessao-revogada: token de sessão apagada barrado, viva e servidor passam (2830)
  ["tests/sql/sessao-revogada.sql", "supabase_admin"],
  // sessao-revogada-storage: o Storage recusa token de sessão apagada (3080)
  ["tests/sql/sessao-revogada-storage.sql", "supabase_admin"],
  // sessao-revogada-realtime: o Realtime corta a sessão apagada; logout sem Realtime passa (3085)
  ["tests/sql/sessao-revogada-realtime.sql", "supabase_admin"],
  // sessao-de-conta-bloqueada: bloqueada ou excluída não usa o token que já tinha, nos quatro caminhos (3381)
  ["tests/sql/sessao-de-conta-bloqueada.sql", "supabase_admin"],
  // sessao-de-suporte: a equipe do Brizu na conta de outra pessoa só alcança o que foi liberado (3453)
  ["tests/sql/sessao-de-suporte.sql", "supabase_admin"],
  // rastro-do-suporte: cada mudança do suporte deixa uma linha na auditoria, e sem ela não há mudança (3596)
  ["tests/sql/rastro-do-suporte.sql", "supabase_admin"],
  // ficha-do-suporte: só com abertura registrada, só os campos combinados, e a pessoa responsável vê (3401)
  ["tests/sql/ficha-do-suporte.sql", "supabase_admin"],
  // whatsapp-prova-telefone: o código do WhatsApp prova o número; ficha parada não liga (2870)
  ["tests/sql/whatsapp-prova-telefone.sql", "supabase_admin"],
  // idade-e-limpeza-da-sofia: idade máxima da fila, reentrega sem resposta dupla e
  // limpeza só do que está ligado (R50, 2960)
  ["tests/sql/idade-e-limpeza-da-sofia.sql", "supabase_admin"],
  // sofia-reserva-do-envio: a mesma resposta não sai duas vezes (R50, 2970)
  ["tests/sql/sofia-reserva-do-envio.sql", "supabase_admin"],
  // pacotes-do-cliente: /app/pacotes pela API como cliente (20261124002720)
  ["tests/sql/pacotes-do-cliente.sql", "supabase_admin"],
  // comandas-leitura-por-papel: RLS de comandas e comanda_items por papel e
  // pelo dia da loja (20261124002210), via authenticator
  ["tests/sql/comandas-leitura-por-papel.sql", "supabase_admin"],
  // agenda-leitura-do-profissional: RLS de appointments, o profissional lê só
  // os da própria ficha, via authenticator
  ["tests/sql/agenda-leitura-do-profissional.sql", "supabase_admin"],
  // comandas-acoes-por-papel: abrir, cancelar e remover item só pela equipe
  // (20261124002240), via authenticator
  ["tests/sql/comandas-acoes-por-papel.sql", "supabase_admin"],
  // troca-de-dona: a anterior sai da equipe e a nova entra (20261124003158), portas de dinheiro via authenticator
  ["tests/sql/troca-de-dona.sql", "supabase_admin"],
  // cobranca-da-dona-anterior: semente sem os gatilhos (session_replication_role), 20261124003327
  ["tests/sql/cobranca-da-dona-anterior.sql", "supabase_admin"],
  // estabelecimento-so-pelo-servidor: a API não cria nem apaga estabelecimento, nem com plano pago
  // (20261124003330, R64), via authenticator
  ["tests/sql/estabelecimento-so-pelo-servidor.sql", "supabase_admin"],
  // colunas-do-estabelecimento-pela-api: a API só altera em shops o que uma tela grava, nunca a conexão do
  // WhatsApp nem a cobrança (20261124003331, R64), via authenticator
  ["tests/sql/colunas-do-estabelecimento-pela-api.sql", "supabase_admin"],
  // fila-de-eventos-so-pelo-servidor: ninguém da equipe lê nem escreve em outbox_events, domain_events e
  // dead_letter_events pela API (20261124003332, R64), via authenticator
  ["tests/sql/fila-de-eventos-so-pelo-servidor.sql", "supabase_admin"],
  // papeis-pela-plataforma: corrigir, conceder e retirar papéis numa transação (20261124003380), via authenticator
  ["tests/sql/papeis-pela-plataforma.sql", "supabase_admin"],
  // suspensao-e-concessao-da-plataforma: a API não alcança a suspensão, a ocultação nem as concessões, e a dona não
  // desfaz a medida salvando Configurações (20261124003333, R64), via authenticator
  ["tests/sql/suspensao-e-concessao-da-plataforma.sql", "supabase_admin"],
  // teto-de-profissionais: o limite do plano vale na reativação, em lote, na troca de estabelecimento e pelas funções
  // (20261124003335, R64); o gatilho libera session_user = postgres, então a prova vai via authenticator
  ["tests/sql/teto-de-profissionais.sql", "supabase_admin"],
  // teste-gratis-por-responsavel: um teste só por conta, e-mail e documento, e reivindicação sem equipe ativa
  // (20261124003340, R64); os gatilhos liberam session_user = postgres, então a prova vai via authenticator
  ["tests/sql/teste-gratis-por-responsavel.sql", "supabase_admin"],
  // gorjeta: registrada no fechamento, fora da receita, entregue uma vez, vista só por quem deve (20261124003483)
  ["tests/sql/gorjeta.sql", "supabase_admin"],
  // venda-de-produto: baixa ao fechar, para em zero, a diferença vai para a gestão conferir (20261124003485)
  ["tests/sql/venda-de-produto.sql", "supabase_admin"],
  // quem-fez-o-servico-da-comanda: comissão do serviço incluído na comanda, todos os papéis e profissional de fora (20261124003558)
  ["tests/sql/quem-fez-o-servico-da-comanda.sql", "supabase_admin"],
  // cupom-e-promocao-no-agendamento: RLS da promoção, desconto no agendamento (cliente e staff), não-empilhamento e guarda no fechamento (20261124003625/003626)
  ["tests/sql/cupom-e-promocao-no-agendamento.sql", "supabase_admin"],
  // comissao-sobre-o-recebido: base da comissão sobre o valor recebido (rateio do desconto), produto fora e exceção do serviço do agendamento (20261124003627)
  ["tests/sql/comissao-sobre-o-recebido.sql", "supabase_admin"],
  // comissao-arredondamento: 33% de R$99,99 — a soma das bases bate com o líquido cobrado, centavo por centavo (fixa o sub-centavo)
  ["tests/sql/comissao-arredondamento.sql", "supabase_admin"],
  // vitrine-mostra-promocoes: a vitrine pública exibe promoções ativas (só dado público); expira/desliga some (20261124003650)
  ["tests/sql/vitrine-mostra-promocoes.sql", "supabase_admin"],
  // cupom-impresso-com-desconto: cruzamento 003609 x 003627 x fechamento — o desconto aparece igual no cupom impresso, no líquido e na base da comissão
  ["tests/sql/cupom-impresso-com-desconto.sql", "supabase_admin"],
  // cupom-agendamento-e-fechamento: o mesmo cupom no agendamento e no fechamento não aborta a venda (índice parcial); comissão do agendamento reduz, a do fechamento não
  ["tests/sql/cupom-agendamento-e-fechamento.sql", "supabase_admin"],
  // formas-da-comanda: várias formas na mesma comanda, corrigir a forma e devolver por forma (20261124003465)
  ["tests/sql/formas-da-comanda.sql", "supabase_admin"],
  // suspenso-nao-fecha-comanda: suspenso e bloqueado não fecham comanda, vencido fecha, e o caixa fecha sempre (20261124003458)
  ["tests/sql/suspenso-nao-fecha-comanda.sql", "supabase_admin"],
  // plano-vencido-encerra-o-que-existe: vencido encerra o que já existe, suspenso não (20261124003389, R64)
  ["tests/sql/plano-vencido-encerra-o-que-existe.sql", "supabase_admin"],
  // plano-na-gravacao: vencido não começa nada pelas portas que ficavam fora da trava, e encerrar passa
  // (20261124003409, R64); os gatilhos liberam session_user = postgres, então a prova vai via authenticator
  ["tests/sql/plano-na-gravacao.sql", "supabase_admin"],
  // plano-toda-porta-tem-decisao: confere, com a sessão da API, que ela não vira a do banco (20261124003409)
  ["tests/sql/plano-toda-porta-tem-decisao.sql", "supabase_admin"],
  // emissor-de-nota: cada papel, outro estabelecimento e a API diante da chave do emissor (20261124003600, R66)
  ["tests/sql/emissor-de-nota.sql", "supabase_admin"],
  // nota-da-comanda: uma nota viva por comanda, resposta perdida em conferência e o valor só do serviço (20261124003601, R66)
  ["tests/sql/nota-da-comanda.sql", "supabase_admin"],
  // entrega-da-nota: quem baixa e quem não vê a nota, o registro obrigatório e o suporte recusado (20261124003603, R66)
  ["tests/sql/entrega-da-nota.sql", "supabase_admin"],
  // cancelar-nota: só dona e sócia, só o emissor confirma, a consulta tem fim e a cancelada libera outra (20261124003604, R66)
  ["tests/sql/cancelar-nota.sql", "supabase_admin"],
  // preciso-emitir-nota: com profissional parceiro a comanda não emite, nem liga a emissão de verdade (20261124003605, R66)
  ["tests/sql/preciso-emitir-nota.sql", "supabase_admin"],
  // notas-do-mes: os grupos somam as comandas do mês, a marca impede nota em dobro e o arquivo do contador não muda de total (20261124003606, R66)
  ["tests/sql/notas-do-mes.sql", "supabase_admin"],
  // chave-na-nota: trocar de CNPJ ou remover a chave não deixa nota em aberto para trás nem prende a comanda (20261124003607, R66)
  ["tests/sql/chave-na-nota.sql", "supabase_admin"],
  // cnpj-valido-no-banco: CNPJ torto não entra nem direto pela API, e o antigo não trava outra edição (20261124003602, R66)
  ["tests/sql/cnpj-valido-no-banco.sql", "supabase_admin"],
  // convite-de-posse: conta sem e-mail provado e loja já reivindicada não resgatam, e revogar não a reabre
  // (20261124003321, R64-A)
  ["tests/sql/convite-de-posse.sql", "supabase_admin"],
  // plano-vencido-nao-comeca-nada: o vencido não cria nem envia; excesso de profissionais tem prazo (20261124003395, R64)
  ["tests/sql/plano-vencido-nao-comeca-nada.sql", "supabase_admin"],
  // plano-vencido-devolve-ao-cliente: vencido devolve e abre o caixa, suspenso não (20261124003397, R64)
  ["tests/sql/plano-vencido-devolve-ao-cliente.sql", "supabase_admin"],
  // servicos-padrao-nao-voltam: ninguém chama a função que criava serviço de graça (20261124003398), via authenticator
  ["tests/sql/servicos-padrao-nao-voltam.sql", "supabase_admin"],
  // papel-so-com-email-verdadeiro: número herdado não abre conta de quem administra (20261124003377); grava em auth
  ["tests/sql/papel-so-com-email-verdadeiro.sql", "supabase_admin"],
  // conta-parada-e-email-na-conta: número parado não abre conta, e o e-mail entra sem perder nada (20261124003378); grava em auth
  ["tests/sql/conta-parada-e-email-na-conta.sql", "supabase_admin"],
  // exportar-clientes: a lista inteira só para dona e sócia, com registro e teto por hora (20261124003324), via authenticator
  ["tests/sql/exportar-clientes.sql", "supabase_admin"],
  // exportar-para-o-contador: linhas iguais aos totais do Financeiro, só dona e sócia (20261124003598), via authenticator
  ["tests/sql/exportar-para-o-contador.sql", "supabase_admin"],
  // ajustes-de-periodos-enviados: o envelope grava e lê o retrato, e os ajustes só para dona e sócia (20261124003690), via authenticator
  ["tests/sql/ajustes-de-periodos-enviados.sql", "supabase_admin"],
  // importar-clientes: prévia, gravação de uma vez e desfazer, só para a gestão (20261124003597), via authenticator
  ["tests/sql/importar-clientes.sql", "supabase_admin"],
  // ramo-por-papel: quem muda e quem confirma o ramo, nos nove papéis (20261124003451), via authenticator
  ["tests/sql/ramo-por-papel.sql", "supabase_admin"],
  // textos-fora-do-suporte: o texto livre não chega à sessão de suporte, e ninguém mais perde leitura (20261124003578); grava em auth
  ["tests/sql/textos-fora-do-suporte.sql", "supabase_admin"],
  // suporte-texto-livre-tem-decisao: coluna de texto que o suporte lê precisa de motivo escrito (20261124003578)
  ["tests/sql/suporte-texto-livre-tem-decisao.sql", "supabase_admin"],
  // codigo-do-checkin: o código do QR só para a equipe; suporte, cliente e quem é de fora não recebem (20261124003580)
  ["tests/sql/codigo-do-checkin.sql", "supabase_admin"],
  // cartao-do-cliente-fora-da-api: identificadores da Stripe da ficha e quem a arquivou só pelo servidor (20261124003582); grava em auth
  ["tests/sql/cartao-do-cliente-fora-da-api.sql", "supabase_admin"],
  // lista-de-clientes-com-teto: contato (telefone/e-mail/aniversário) fora da leitura direta; só por função, com teto e registro (20261124003661); grava em auth/private
  ["tests/sql/lista-de-clientes-com-teto.sql", "supabase_admin"],
  // contato-so-com-teto: toda função que devolve contato de mais de uma pessoa passa pelo teto ou tem motivo (20261124003662); função nova sem decisão reprova
  ["tests/sql/contato-so-com-teto.sql", "supabase_admin"],
  // rollback-3661-barra-com-3662: a guarda do rollback da 003661 barra enquanto a 003662 estiver aplicada (clientes_que_sumiram usa o teto)
  ["tests/sql/rollback-3661-barra-com-3662.sql", "supabase_admin"],
  // cobranca-do-plano-so-da-dona: o Pix do plano só para dona e sócia, sem os códigos (20261124003584); grava em auth
  ["tests/sql/cobranca-do-plano-so-da-dona.sql", "supabase_admin"],
  // dados-internos-do-estabelecimento: CNPJ e controle interno de shops fora da API (20261124003595); grava em auth
  ["tests/sql/dados-internos-do-estabelecimento.sql", "supabase_admin"],
  // socia-le-o-dado-fiscal: a sócia lê CNPJ e razão social, só a dona principal grava (20261124003585); grava em auth
  ["tests/sql/socia-le-o-dado-fiscal.sql", "supabase_admin"],

  // blog-so-pelo-servidor: ninguém cria nem edita artigo pela API; publicar só pela função (20261124003586); grava em auth
  ["tests/sql/blog-so-pelo-servidor.sql", "supabase_admin"],
  // telefone-so-com-prova: o Auth recusa telefone sem código, e o WhatsApp desfaz tudo se o desarme falha (20261124003588)
  ["tests/sql/telefone-so-com-prova.sql", "supabase_admin"],
  // anotacao-do-horario: a anotação interna fora da API e do tempo real (20261124003460)
  ["tests/sql/anotacao-do-horario.sql", "supabase_admin"],
  // aviso-de-exportacao: login recente no banco e a fila dos avisos de segurança (20261124003433); grava em auth
  ["tests/sql/aviso-de-exportacao.sql", "supabase_admin"],
  // aviso-de-entrada-nova: aparelho desconhecido gera e-mail, e só o aparelho conhecido o cancela (20261124003434); grava em auth
  ["tests/sql/aviso-de-entrada-nova.sql", "supabase_admin"],
  // segundo-fator-no-login: sessão sem o segundo fator não vale no banco (20261124003414); grava em auth
  ["tests/sql/segundo-fator-no-login.sql", "supabase_admin"],
  // codigos-de-recuperacao: uso único, e perder o aparelho derruba as outras sessões (20261124003415); grava em auth
  ["tests/sql/codigos-de-recuperacao.sql", "supabase_admin"],
  // resgate-de-conta: ninguém pula a espera nem troca o recebimento durante ela (20261124003445); grava em auth
  ["tests/sql/resgate-de-conta.sql", "supabase_admin"],
  // segunda-barreira-do-numero: quem herda o número não leva a conta (20261124003447); grava em auth e troca de sessão
  ["tests/sql/segunda-barreira-do-numero.sql", "supabase_admin"],
  // aparelho-a-confirmar: conta só de WhatsApp em aparelho que ela não conhece (20261124003479); grava em auth e troca de sessão
  ["tests/sql/aparelho-a-confirmar.sql", "supabase_admin"],
  // leituras-do-aparelho-a-confirmar: o que a pessoa que herdou o número ainda poderia ler (20261124003496)
  ["tests/sql/leituras-do-aparelho-a-confirmar.sql", "supabase_admin"],
  // confirmar-o-aparelho: como o aparelho novo é liberado, e o que ele não faz antes disso (20261124003497)
  ["tests/sql/confirmar-o-aparelho.sql", "supabase_admin"],
  // endereco-segue-o-numero: quem recebe um número trocado não abre a conta de antes (20261124003513)
  ["tests/sql/endereco-segue-o-numero.sql", "supabase_admin"],
  // fator-so-de-quem-provou: quem herdou o número não põe segundo fator nem chave, e quem ficou trancado sai (20261124003538)
  ["tests/sql/fator-so-de-quem-provou.sql", "supabase_admin"],
  // comecar-conta-nova: quem herdou o número começa uma conta vazia, leva só o que fez e marca no mesmo estabelecimento (20261124003565)
  ["tests/sql/comecar-conta-nova.sql", "supabase_admin"],
  // aceite-dos-termos: versões, quem aceita e pelo quê (20261124003449); troca de sessão e desliga gatilhos para o preparo
  ["tests/sql/aceite-dos-termos.sql", "supabase_admin"],
  // prazo-dos-termos: 30 dias sem o aceite param só a venda online; estorno, contestação, falta e comanda seguem (20261124003533)
  ["tests/sql/prazo-dos-termos.sql", "supabase_admin"],
  // prontidao-para-a-gestao: o que falta só para a gestão do estabelecimento (20261124003546)
  ["tests/sql/prontidao-para-a-gestao.sql", "supabase_admin"],
  // vitrine-segue-a-regra-do-plano: atraso no período pago atende online; carência e vencido, só a página (20261124003410, R64)
  ["tests/sql/vitrine-segue-a-regra-do-plano.sql", "supabase_admin"],
  // contestacao-perdida-e-documento: documento informado depois do teste conta; assinatura nova de quem perdeu contestação
  // aparece para a plataforma (20261124003446, R64)
  ["tests/sql/contestacao-perdida-e-documento.sql", "supabase_admin"],
  // devolucao-de-mensalidade: só o servidor reserva, uma por pagamento, nunca acima do pago (20261124003470, item 1.210)
  ["tests/sql/devolucao-de-mensalidade.sql", "supabase_admin"],
  // busca-por-texto-gravado: texto igual ao da visão, uma gravação por comando, suspenso some na hora (20261124003512, item 1.250)
  ["tests/sql/busca-por-texto-gravado.sql", "supabase_admin"],
  // segundo-fator-na-credencial: grava como o Auth (supabase_auth_admin) e como a API (20261124003572)
  ["tests/sql/segundo-fator-na-credencial.sql", "supabase_admin"],
  // sessao-nascida-do-email: grava como o Auth (supabase_auth_admin) (20261124003577)
  ["tests/sql/sessao-nascida-do-email.sql", "supabase_admin"],
  // conta-mudou-de-maos: a saída do segundo fator e o desarme fecham a conta por 30 s (20261124003593); grava como o Auth
  ["tests/sql/conta-mudou-de-maos.sql", "supabase_admin"],

  // clube-com-beneficios: incluir, receber, usar e encerrar o clube, por papel (20261124003486), via authenticator
  ["tests/sql/clube-com-beneficios.sql", "supabase_admin"],
  // quadro-com-pacote-e-clube: o quadro de formas soma pacote e clube e bate com o livro, por papel (20261124003520), via authenticator
  ["tests/sql/quadro-com-pacote-e-clube.sql", "supabase_admin"],

  ["tests/sql/chave-de-acesso-pede-fator.sql", "supabase_admin"],

  // concluir-no-dia: o profissional só conclui no dia ou depois; quem concluiu aparece (20261124003482), via authenticator
  ["tests/sql/concluir-no-dia.sql", "supabase_admin"],
  // ganhei-hoje: a comissão do dia no relógio do estabelecimento, por papel (20261124003464), via authenticator
  ["tests/sql/ganhei-hoje.sql", "supabase_admin"],
  // profissional-no-celular: chaves da dona, pausa e folga, atender agora e a porta geral (20261124003464)
  ["tests/sql/profissional-no-celular.sql", "supabase_admin"],
  // ausencia-do-profissional: quem avisa, pede, aprova e desfaz, e o cliente sem falta (20261124003473), via authenticator
  ["tests/sql/ausencia-do-profissional.sql", "supabase_admin"],

  // estou-atrasado: quem empurra, o que impede, um aviso por cliente e o cliente que não paga (20261124003527 e 20261124003528)
  ["tests/sql/estou-atrasado.sql", "supabase_admin"],
  // hora-nova-ao-remarcar: a equipe muda a hora, e o cliente recebe um aviso com a hora certa (20261124003529)
  ["tests/sql/hora-nova-ao-remarcar.sql", "supabase_admin"],
  // horarios-para-resolver: a lista, o sinal da dona, o aviso único e a ausência sem taxa (20261124003563 e 20261124003564)
  ["tests/sql/horarios-para-resolver.sql", "supabase_admin"],
  // custo-de-ia: soma do uso por estabelecimento e mês, e só pelo servidor (20261124003468), via authenticator
  ["tests/sql/custo-de-ia.sql", "supabase_admin"],

  // troca-de-email-so-pelo-servidor: grava como o Auth (supabase_auth_admin) (20261124003579)
  ["tests/sql/troca-de-email-so-pelo-servidor.sql", "supabase_admin"],
  // matriz-de-papeis: cada ação x papel da loja pela API (R59 itens 11 a 15,
  // R24), a matriz em tests/fixtures/matriz-de-papeis.json, via authenticator
  ["tests/sql/matriz-de-papeis.sql", "supabase_admin"],
  // conversas-por-papel: quem lê as conversas do WhatsApp (20261124003360), via authenticator
  ["tests/sql/conversas-por-papel.sql", "supabase_admin"],
  // ficha-telefone-e-conta: cliente salva o nome, não troca telefone nem conta
  // (20261124002250, R4), via authenticator
  ["tests/sql/ficha-telefone-e-conta.sql", "supabase_admin"],
  // ficha-nao-revela-telefone: criar ou mudar ficha não diz se o telefone é cliente da loja
  // (20261124003404, R64), via authenticator
  ["tests/sql/ficha-nao-revela-telefone.sql", "supabase_admin"],
  // observacao-da-equipe: observação só da equipe; e-mail da equipe não liga a ficha
  // a conta (20261124003143, R62), via authenticator
  ["tests/sql/observacao-da-equipe.sql", "supabase_admin"],
  // bloqueio-semanal: folga que repete toda semana e bloqueio pela gerência
  // (20261124003180, R62), via authenticator
  ["tests/sql/bloqueio-semanal.sql", "supabase_admin"],
  // profissional-bloqueia-a-propria-agenda: só a dele, sem mexer em quem está marcado, e a gestão
  // fica sabendo (20261124003416, R62), via authenticator
  ["tests/sql/profissional-bloqueia-a-propria-agenda.sql", "supabase_admin"],
  // fila-de-espera-continua: quem é avisado de uma vaga, uma vez, e continua na lista (20261124003417, R62)
  ["tests/sql/fila-de-espera-continua.sql", "supabase_admin"],
  // cliente-na-fila: a pessoa logada entra, vê e sai (20261124003590); grava em auth.users
  ["tests/sql/cliente-na-fila.sql", "supabase_admin"],
  // convite-de-equipe: ninguém entra na equipe sem aceitar, e o papel global sai com o
  // último vínculo (20261124003370); grava em auth.users
  ["tests/sql/convite-de-equipe.sql", "supabase_admin"],
  // cupom-da-comanda: um corpo de dados, porta da equipe (recepção só no dia) e do cliente (20261124003609)
  ["tests/sql/cupom-da-comanda.sql", "supabase_admin"],
  // pacote-e-cupom-do-catalogo: cupom não aceita uso escolhido por quem grava, e pacote
  // não se vende por INSERT direto (20261124003371), via authenticator
  ["tests/sql/pacote-e-cupom-do-catalogo.sql", "supabase_admin"],
  // comissao-e-cancelamento-do-proprio: o profissional vê só a própria comissão e cancela só
  // o próprio atendimento (20261124003373), via authenticator
  ["tests/sql/comissao-e-cancelamento-do-proprio.sql", "supabase_admin"],
  // telefone-canonico: forma canônica do telefone da ficha, migração que
  // normaliza sem fundir e agendamento em qualquer formato (20261124002390)
  ["tests/sql/telefone-canonico.sql", "supabase_admin"],
  // troca-de-telefone-nas-fichas: a troca de telefone da conta provada pelo
  // código leva o número a todas as fichas; conflito vai para a conciliação
  // (20261124002420)
  ["tests/sql/troca-de-telefone-nas-fichas.sql", "supabase_admin"],
  // prova-do-telefone-da-conta: conta de fora do Brasil não prova nem liga
  // pelo telefone; a troca com código só vale vinda do Auth (20261124002440, R43)
  ["tests/sql/prova-do-telefone-da-conta.sql", "supabase_admin"],
  // cadastro-prova-de-envio: a troca de telefone com código é simulada pela
  // conexão do Auth (SET SESSION AUTHORIZATION pede superusuário;
  // 20261124002440, R43)
  ["tests/sql/cadastro-prova-de-envio.sql", "supabase_admin"],
  // conciliacao-das-fichas: a correção do telefone e a leitura da conciliação
  // por papel (dona x gerente x recepção x outra loja), via authenticator
  // (20261124002840, R40)
  ["tests/sql/conciliacao-das-fichas.sql", "supabase_admin"],
  // cadastro-gatilhos-auth: trabalha como postgres (SET LOCAL ROLE), e a
  // confirmação do cadastro por telefone vem da conexão do Auth (SET SESSION
  // AUTHORIZATION pede superusuário; 20261124002930, R43)
  ["tests/sql/cadastro-gatilhos-auth.sql", "supabase_admin"],
  // f23-pendencias: a confirmação do cadastro por telefone vem da conexão do
  // Auth (SET SESSION AUTHORIZATION pede superusuário; 20261124002930)
  ["tests/sql/f23-pendencias.sql", "supabase_admin"],
  // agendado-por: quem agenda logado em ficha que não é da conta vê, cancela
  // e remarca sem ver a ficha (20261124002330), via authenticator
  ["tests/sql/agendado-por.sql", "supabase_admin"],
  // consentimento-do-cliente: por papel, equipe sem escrita direta (20261124002800)
  ["supabase/verificacoes/consentimento-do-cliente.sql", "supabase_admin"],
  // sair-no-whatsapp: troca de papel e verificação só do servidor (20261124002860)
  ["supabase/verificacoes/sair-no-whatsapp.sql", "supabase_admin"],
  // nono-dígito: a canônica insere o 9, conciliação sem fusão, prova e conta (20261124002880)
  ["supabase/verificacoes/nono-digito.sql", "supabase_admin"],
  // portao-do-envio: oferta só com aceite vigente; avaliação sem quem saiu (20261124002920)
  ["supabase/verificacoes/portao-do-envio.sql", "supabase_admin"],
]);

function psql(args, input, usuario = "postgres") {
  return spawnSync(
    "docker",
    [
      "exec",
      "-i",
      // marca que alguns roteiros exigem; sozinha não faz nada (a guarda abaixo
      // confere as marcas do banco antes de rodar qualquer roteiro)
      "-e",
      "PGOPTIONS=-c brizu.verificacao_local=sim",
      CONTAINER,
      "psql",
      "-X",
      "-U",
      usuario,
      "-d",
      "postgres",
      ...args,
    ],
    { input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
}

function consulta(sql) {
  const r = psql(["-At", "-v", "ON_ERROR_STOP=1", "-c", sql]);
  if (r.status !== 0) throw new Error(`consulta falhou: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

// ── guarda: só banco local ────────────────────────────────────────────────────
const SQL_GUARDA = `
  select (to_regclass('private.ambiente_local') is not null)::text || '|' ||
         exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
                 where d.datname = current_database()
                   and 'app.ambiente=local' = any(s.setconfig))::text`;
const guarda = consulta(SQL_GUARDA);
if (guarda !== "true|true") {
  console.error(
    `RECUSADO: ${CONTAINER} não tem as duas marcas de banco local ` +
      "(private.ambiente_local e app.ambiente=local). Este script nunca roda fora do PC.",
  );
  process.exit(2);
}

// ── contagem de linhas de todas as tabelas (para provar que nada ficou) ───────
const SQL_CONTAGEM = `
  select coalesce(string_agg(n.nspname || '.' || c.relname || '=' ||
    (xpath('/row/c/text()', query_to_xml(
       format('select count(*) as c from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text,
    E'\\n' order by n.nspname, c.relname), '')
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where c.relkind = 'r'
     and n.nspname in ('public', 'private', 'auth', 'storage', 'vault', 'cron')`;
/**
 * Além da contagem, o CONTEÚDO das tabelas que decidem acesso (um UPDATE
 * comitado em shops, por exemplo, não muda a contagem). Hash de todas as linhas.
 * Ficam de fora as que o uso normal do app local muda (auth.users a cada login,
 * agendamentos e clientes de outras sessões testando a tela): nelas vale a
 * contagem.
 */
const CRITICAS = ["public.shops", "public.shop_members", "public.user_roles", "storage.buckets"];
const SQL_CONTEUDO = `
  select coalesce(string_agg(t || '#' ||
    (xpath('/row/h/text()', query_to_xml(
       format('select md5(coalesce(string_agg(x::text, %L order by x::text), %L)) as h from %s x',
              '|', '', t), false, true, '')))[1]::text, E'\\n' order by t), '')
    from unnest(array[${CRITICAS.map((t) => `'${t}'`).join(",")}]) t
   where to_regclass(t) is not null`;
const SQL_ESTRUTURA = `
  select (select count(*) from pg_trigger where not tgisinternal) || ' gatilhos, ' ||
         (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname in ('public', 'private')) || ' funções, ' ||
         (select count(*) from cron.job) || ' rotinas'`;

function retrato() {
  const linhas = new Map();
  for (const l of consulta(SQL_CONTAGEM).split("\n").filter(Boolean)) {
    const i = l.lastIndexOf("=");
    linhas.set(l.slice(0, i), l.slice(i + 1));
  }
  for (const l of consulta(SQL_CONTEUDO).split("\n").filter(Boolean)) {
    const i = l.lastIndexOf("#");
    linhas.set(`conteúdo de ${l.slice(0, i)}`, l.slice(i + 1));
  }
  return { linhas, estrutura: consulta(SQL_ESTRUTURA) };
}

function diferencas(antes, depois) {
  const out = [];
  const nomes = new Set([...antes.linhas.keys(), ...depois.linhas.keys()]);
  for (const t of nomes) {
    if (VOLATEIS.has(t)) continue;
    const a = antes.linhas.get(t) ?? "(ausente)";
    const d = depois.linhas.get(t) ?? "(ausente)";
    if (a !== d) out.push(`${t}: ${a} -> ${d}`);
  }
  if (antes.estrutura !== depois.estrutura) {
    out.push(`estrutura: ${antes.estrutura} -> ${depois.estrutura}`);
  }
  return out;
}

// ── lista do que roda ─────────────────────────────────────────────────────────
const lista = (pasta, ext) =>
  readdirSync(pasta)
    .filter((f) => f.endsWith(ext))
    .sort()
    .map((f) => join(pasta, f).replaceAll("\\", "/"));

const sqls = [...lista("supabase/verificacoes", ".sql"), ...lista("tests/sql", ".sql")].filter(
  (f) => !FORA.has(f) && !JA_NO_CI.has(f),
);
/**
 * Roteiros .sh: rodam no host (precisam de duas conexões ao banco) e falam com o
 * contêiner por `docker exec`; o nome vem de BRIZU_DB_CONTAINER (padrão
 * brizu-supabase-db), e este script o passa a eles: o alvo que a guarda conferiu é
 * o MESMO em que os .sh gravam. Só os da lista fechada de scripts/db/roteiros-sh.mjs
 * (um .sh novo em tests/sql não roda sozinho: falha até entrar lá, revisado), com a
 * guarda reconferida antes de cada um e sem variáveis PG* herdadas. Um .sh só passa
 * com saída 0 E com a linha final de sucesso dele na saída (um sh que morre no meio
 * por falha fatal do cygwin pode sair 0).
 */
// prazo de cada roteiro .sh, em segundos (padrão 60 min). BRIZU_PRAZO_SH só
// para provar a interrupção com um prazo curto (R15).
// (teto de 24 h: o prazo do spawnSync em ms não pode passar do limite do Node)
const PRAZO_SH =
  Number(process.env.BRIZU_PRAZO_SH) > 0
    ? Math.min(Number(process.env.BRIZU_PRAZO_SH), 86400)
    : 3600;
// o prazo dos .sh exige o `timeout` do GNU coreutils (--verbose, --kill-after):
// no Git Bash e no Linux ele vem junto; sem ele (macOS sem coreutils, PATH que
// cai no timeout.exe do Windows) nenhum roteiro .sh roda, com motivo explícito
let timeoutGnu = null;
const exigirTimeoutGnu = () => {
  if (timeoutGnu === null) {
    // a invocação real (coreutils antigo não tem --verbose)
    const v = spawnSync(
      "sh",
      ["-c", "timeout --foreground --verbose --signal=TERM --kill-after=1 5 true"],
      { encoding: "utf8", env: process.env },
    );
    timeoutGnu = !v.error && v.status === 0;
  }
  return timeoutGnu
    ? null
    : "o prazo dos roteiros .sh exige o `timeout` do GNU coreutils (com --foreground, --verbose e --kill-after) no PATH do sh";
};
const scriptsSh = lista("tests/sql", ".sh");
// o contêiner vai explícito: roteiro que o exige (sem padrão) falha fechado
// quando rodado à mão sem ele, em vez de cair no banco compartilhado
const ambienteSh = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^PG|^DATABASE_URL$/i.test(k)),
  ),
  // os .sh (e a trava do banco) falam com o contêiner JÁ guardado por este script
  BRIZU_DB_CONTAINER: CONTAINER,
};

// ── uma execução por vez (trava de sessão no banco) ─────────────────────────────
// psql aberto segurando pg_advisory_lock até o fim do script; a 2ª cópia espera.
const trava = spawn(
  "docker",
  [
    "exec",
    "-i",
    CONTAINER,
    "psql",
    "-X",
    "-q",
    "-v",
    "ON_ERROR_STOP=1",
    "-U",
    "postgres",
    "-d",
    "postgres",
    "-At",
  ],
  { stdio: ["pipe", "pipe", "inherit"] },
);
trava.stdin.write("select pg_advisory_lock(hashtext('brizu-test-db-local'));\nselect 'travado';\n");
await new Promise((ok, falha) => {
  let saida = "";
  // outra cópia pode segurar a trava por uma rodada inteira (~10 min)
  const prazo = setTimeout(
    () => falha(new Error("trava do test-db-local: 20 min sem conseguir")),
    20 * 60_000,
  );
  trava.stdout.on("data", (b) => {
    saida += b;
    if (saida.includes("travado")) {
      clearTimeout(prazo);
      ok();
    }
  });
  trava.on("error", (e) => falha(e));
  trava.on("exit", (c) =>
    falha(new Error(`não consegui a trava do test-db-local (psql saiu com ${c})`)),
  );
});
process.on("exit", () => trava.kill());

const esperar = (ms) => new Promise((ok) => setTimeout(ok, ms));

// ── execução ──────────────────────────────────────────────────────────────────
const filtro = process.argv[2];
const resultados = [];
for (const arquivo of [...sqls, ...scriptsSh]) {
  if (filtro && !arquivo.includes(filtro)) continue;
  if (arquivo.endsWith(".sh") && SEM_SH) {
    // saída de emergência (ex.: máquina sem o timeout do GNU coreutils): só os .sql
    console.log(`PULA ${arquivo}\n      BRIZU_SEM_SH=1 (saída de emergência)`);
    continue;
  }
  if (arquivo.endsWith(".sh") && !ALVO_DESCARTAVEL) {
    console.log(
      `PULA ${arquivo}\n      alvo não autorizado como descartável (CI numa máquina do GitHub ou BRIZU_ALVO_DESCARTAVEL=1)`,
    );
    continue;
  }
  if (arquivo.endsWith(".sh")) {
    let motivo = null;
    if (!SH_PERMITIDOS.has(arquivo)) motivo = "roteiro .sh fora da lista fechada (SH_PERMITIDOS)";
    else if (consulta(SQL_GUARDA) !== "true|true") motivo = "guarda de banco local falhou";
    else motivo = exigirTimeoutGnu();
    if (motivo) {
      console.log(`FALHA ${arquivo}\n      ${motivo}`);
      resultados.push({ arquivo, ok: false });
      continue;
    }
  }
  if (arquivo.endsWith(".sql")) {
    // o .sql tem de se desfazer sozinho: ROLLBACK no fim e nenhum COMMIT (um
    // UPDATE comitado em tabela fora das críticas não mudaria a contagem)
    const texto = readFileSync(arquivo, "utf8").replace(/--[^\n]*/g, "");
    if (!/^\s*ROLLBACK\s*;/im.test(texto) || /^\s*COMMIT\s*;/im.test(texto)) {
      console.log(
        `FALHA ${arquivo}\n      o roteiro precisa de BEGIN ... ROLLBACK e não pode ter COMMIT`,
      );
      resultados.push({ arquivo, ok: false });
      continue;
    }
  }
  // R15: todo roteiro .sh da lista fechada tem o modo --limpar (limpeza por
  // marcador da própria prova). Ele roda ANTES do retrato (sobra de execução
  // morta sai antes da foto e não vira "diferença") e DEPOIS do roteiro (passou,
  // falhou ou estourou o tempo: o trap pode não ter rodado). Sem o modo, rodar o
  // roteiro com o argumento repetiria a prova inteira: é falha.
  const comLimpar = arquivo.endsWith(".sh")
    ? readFileSync(arquivo, "utf8").includes('"${1:-}" = "--limpar"')
    : null;
  // prazo de 30 min: o pior caso do auxiliar é 5 x (120 s + 120 s + 5 s), mais
  // até 3 min nas sessões
  const limparSh = () =>
    comLimpar
      ? spawnSync("sh", [arquivo, "--limpar"], {
          encoding: "utf8",
          maxBuffer: 16 * 1024 * 1024,
          env: ambienteSh,
          timeout: 30 * 60_000,
        })
      : { status: 1, stdout: "roteiro .sh sem o modo --limpar (R15)", stderr: "" };
  const limpezaOk = (l) => !l || (l.status === 0 && !l.error);
  const motivoLimpeza = (l) =>
    `${l.stdout || ""}${l.stderr || ""}`.trim().slice(-600) ||
    (l.error ? `${l.error.code || l.error.message}` : `${l.status}`);
  const preLimpeza = arquivo.endsWith(".sh") ? limparSh() : null;
  if (!limpezaOk(preLimpeza)) {
    console.log(
      `FALHA ${arquivo}\n      LIMPEZA PRÉVIA POR MARCADOR FALHOU (sh ${arquivo} --limpar): ${motivoLimpeza(preLimpeza)}`,
    );
    resultados.push({ arquivo, ok: false });
    continue;
  }
  const antes = retrato();
  // instante do banco no início do roteiro: depois de um prazo estourado, as
  // sessões locais abertas desde então que continuem vivas são órfãs dele
  let desde = null;
  if (arquivo.endsWith(".sh")) {
    try {
      desde = consulta("select clock_timestamp()");
    } catch (e) {
      console.log(
        `      aviso: sem o instante de início (${e.message.slice(0, 120)}); sessões órfãs não serão conferidas`,
      );
    }
  }
  const inicio = Date.now();
  // prazo do roteiro .sh (60 min), R15: o `timeout` do coreutils manda SIGTERM
  // de verdade (o trap de saída do roteiro limpa) e, se ele não sair em 5 min,
  // SIGKILL; aí a limpeza por marcador (--limpar) recupera. O prazo do próprio
  // spawnSync (que no Windows encerra sem sinal, sem trap) é só a última rede.
  // --foreground: o roteiro fica no grupo do terminal, e o Ctrl+C chega a ele
  // (o trap de INT limpa); o sinal do prazo vai só ao roteiro, cujo trap
  // derruba os processos e sessões dele.
  // a saída do roteiro vai para ARQUIVO, não para o cano do spawnSync: um neto
  // que sobreviva ao KILL (docker exec psql) com o cano herdado deixaria o
  // spawnSync esperando o EOF para sempre
  const saidaDir = arquivo.endsWith(".sh") ? mkdtempSync(join(tmpdir(), "brizu-sh-")) : null;
  const r = arquivo.endsWith(".sh")
    ? (() => {
        const x = spawnSync(
          "sh",
          [
            "-c",
            'exec timeout --foreground --verbose --signal=TERM --kill-after=300 "$2" sh "$1" > "$3" 2> "$4" < /dev/null',
            "roteiro-com-prazo",
            arquivo,
            String(PRAZO_SH),
            join(saidaDir, "out"),
            join(saidaDir, "err"),
          ],
          { encoding: "utf8", stdio: "ignore", env: ambienteSh, timeout: (PRAZO_SH + 600) * 1000 },
        );
        const ler = (f) => {
          try {
            return readFileSync(join(saidaDir, f), "utf8");
          } catch {
            return "";
          }
        };
        const res = { status: x.status, error: x.error, stdout: ler("out"), stderr: ler("err") };
        try {
          rmSync(saidaDir, { recursive: true, force: true });
        } catch {
          // um neto vivo segura o arquivo (Windows): a pasta temporária fica
        }
        return res;
      })()
    : psql(
        ["-q", "-v", "ON_ERROR_STOP=1", "-v", "prova_local=1"],
        readFileSync(arquivo, "utf8"),
        USUARIO.get(arquivo),
      );
  const duracaoMs = Date.now() - inicio;
  // R15: prazo estourado é FALHA mesmo que o roteiro tenha saído 0 (o sinal
  // pode ter caído na limpeza do trap, que o ignora e termina). Dois canais:
  // o aviso do `timeout --verbose` (em inglês; traduzido, não casa) e a
  // duração, que não depende de texto nem de locale: do prazo em diante foi
  // TERM; do prazo + 5 min em diante, KILL. 124/137 sozinhos não provam nada.
  const sinais = arquivo.endsWith(".sh")
    ? [...(r.stderr || "").matchAll(/^timeout: sending signal (TERM|KILL) to command/gm)].map(
        (m) => m[1],
      )
    : [];
  // (folga de 1 s: o timeout começa a contar uns ms depois do início)
  if (arquivo.endsWith(".sh") && duracaoMs >= PRAZO_SH * 1000 + 1000) {
    if (!sinais.includes("TERM")) sinais.push("TERM");
    if (duracaoMs >= (PRAZO_SH + 301) * 1000 && !sinais.includes("KILL")) sinais.push("KILL");
  }
  // a foto sai ANTES do --limpar, senão a limpeza por marcador apagaria uma
  // sobra que a própria prova deixou sem acusar; sempre, inclusive quando o
  // roteiro falhou ou expirou, para o que ele deixou ficar registrado
  let sobrasDoRoteiro = diferencas(antes, retrato());
  for (let i = 0; i < 3 && sobrasDoRoteiro.length; i++) {
    await esperar(10_000);
    sobrasDoRoteiro = diferencas(antes, retrato());
  }
  const limpeza = arquivo.endsWith(".sh") ? limparSh() : null;
  let sobras = diferencas(antes, retrato());
  // banco compartilhado: reconfere antes de acusar (ver cabeçalho)
  for (let i = 0; i < 3 && sobras.length; i++) {
    await esperar(10_000);
    sobras = diferencas(antes, retrato());
  }
  const limpou = limpezaOk(limpeza);
  // Prazo estourado: com --foreground o KILL só alcança o sh do roteiro, e um
  // filho (docker exec psql) pode seguir vivo. Depois do --limpar (que derruba
  // as sessões de execuções mortas), espera até 2 min as sessões locais
  // abertas desde o início do roteiro sumirem; as que ficarem são listadas
  // para inspeção (a rodada já é FALHA pelo prazo). O banco é compartilhado:
  // a lista é por intervalo de tempo, não prova que a sessão é do roteiro, e
  // nada é derrubado às cegas.
  let orfas = "";
  if (sinais.length && desde) {
    const SQL_ORFAS = `select coalesce(string_agg(application_name || ' (pid ' || pid || ')', '; '), '')
        from pg_stat_activity where backend_type = 'client backend' and client_addr is null
         and pid <> pg_backend_pid() and backend_start >= '${desde}'::timestamptz`;
    for (let i = 0; i < 12; i++) {
      try {
        orfas = consulta(SQL_ORFAS);
      } catch (e) {
        orfas = `? (consulta falhou: ${e.message.slice(0, 120)})`;
      }
      if (!orfas) break;
      await esperar(10_000);
    }
  }
  // a linha final de sucesso: sem ela, saída 0 não prova que o roteiro terminou
  const semLinhaFinal =
    arquivo.endsWith(".sh") &&
    r.status === 0 &&
    !r.error &&
    !temLinhaFinal(arquivo, `${r.stdout || ""}\n${r.stderr || ""}`);
  const ok =
    r.status === 0 &&
    !r.error &&
    !semLinhaFinal &&
    sinais.length === 0 &&
    !orfas &&
    sobras.length === 0 &&
    sobrasDoRoteiro.length === 0 &&
    limpou;
  const seg = ((Date.now() - inicio) / 1000).toFixed(1);
  console.log(`${ok ? "OK   " : "FALHA"} ${arquivo} (${seg}s)`);
  if (r.error) {
    // ex.: `sh` fora do PATH (rodar pelo Git Bash no Windows)
    console.log(`      não executou: ${r.error.code || r.error.message}`);
  } else if (r.status !== 0 || sinais.length) {
    const erro = `${r.stderr || ""}\n${r.stdout || ""}`
      .split("\n")
      .filter((l) => /ERRO|ERROR|FALHOU|FATAL|exception/i.test(l))
      .slice(0, 6)
      .join("\n");
    console.log(`      saída ${r.status}: ${erro || (r.stderr || r.stdout).slice(-600)}`);
    // a prova do trap sob sinal é scripts/provas/prova-r15-interrupcao.sh
    if (sinais.length) {
      console.log(
        `      prazo de ${PRAZO_SH} s estourado (${sinais.includes("KILL") ? "SIGTERM e, 5 min sem sair, SIGKILL" : "SIGTERM ao roteiro: o trap de saída dele limpa"}); sobras conferidas: ${sobrasDoRoteiro.length + sobras.length ? "listadas abaixo" : "nenhuma"}`,
      );
    }
  }
  if (semLinhaFinal)
    console.log(
      `      saída 0 SEM a linha final de sucesso ("${SH_PERMITIDOS.get(arquivo)}"): o roteiro não chegou ao fim (sh morto no meio?); fim da saída: ${`${r.stdout || ""}${r.stderr || ""}`.trim().slice(-400)}`,
    );
  if (orfas)
    console.log(
      `      SESSÕES LOCAIS ABERTAS DURANTE O ROTEIRO, VIVAS 2 MIN DEPOIS DO --limpar (confira se são dele): ${orfas}`,
    );
  if (!limpou) {
    console.log(
      `      LIMPEZA POR MARCADOR FALHOU (sh ${arquivo} --limpar): ${motivoLimpeza(limpeza)}`,
    );
  }
  for (const s of sobrasDoRoteiro)
    console.log(`      DADO DEIXADO PELO ROTEIRO (antes do --limpar): ${s}`);
  for (const s of sobras) console.log(`      DADO DEIXADO: ${s}`);
  resultados.push({ arquivo, ok });
}

// ── paridade: o que os testes de contrato leem = o que o banco tem ───────────
// tests/support/schema-brizu.ts monta a definição vigente de cada função a
// partir das migrações (os testes de texto do banco leem dela). Aqui cada função
// de public/private no banco aplicado é comparada, corpo a corpo, com o que
// funcao() devolve: nenhuma pode faltar nem sobrar (sobrecarga apagada).
if (!filtro || "paridade".includes(filtro)) {
  const { funcao, blocosDaFuncao, atributosDaFuncao, normalizarSearchPath, compacto, assinatura } =
    await import(pathToFileURL(resolve("tests/support/schema-brizu.ts")).href);
  const bruto = consulta(`
    select coalesce(json_agg(json_build_object('n', n.nspname || '.' || p.proname, 'src', p.prosrc, 'definer', p.prosecdef, 'config', p.proconfig, 'args', pg_get_function_identity_arguments(p.oid))), '[]')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'private') and p.prokind in ('f', 'p')
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')`);
  const doBanco = new Map();
  for (const f of JSON.parse(bruto)) {
    if (!doBanco.has(f.n)) doBanco.set(f.n, []);
    doBanco.get(f.n).push({
      corpo: compacto(f.src),
      // identidade da sobrecarga, na mesma forma normalizada do bloco da migração
      assinatura: assinatura(`x(${f.args})`),
      definer: f.definer,
      // proconfig: ["search_path=public, pg_temp", ...]
      searchPath:
        (f.config ?? [])
          .filter((c) => c.toLowerCase().startsWith("search_path="))
          .map((c) => normalizarSearchPath(c.slice("search_path=".length)))[0] ?? null,
    });
  }
  const corpoDe = (bloco) => {
    const m = bloco.match(/\bAS\s+(\$[A-Za-z0-9_]*\$)([\s\S]*?)\1/i);
    return m ? compacto(m[2]) : "";
  };
  const erros = [];
  for (const [nome, banco] of doBanco) {
    let blocos;
    try {
      blocos = blocosDaFuncao(nome).map((b) => ({
        corpo: corpoDe(b),
        assinatura: assinatura(b),
        ...atributosDaFuncao(b),
      }));
    } catch (e) {
      erros.push(`${nome}: ${e.message}`);
      continue;
    }
    for (const v of banco) {
      // por sobrecarga: mesma assinatura E mesmo corpo
      const par = blocos.find((b) => b.assinatura === v.assinatura);
      if (!par) {
        erros.push(`${nome}(${v.assinatura}): sobrecarga do banco sem bloco vigente nas migrações`);
        continue;
      }
      if (par.corpo !== v.corpo) {
        erros.push(`${nome}(${v.assinatura}): corpo vigente no banco difere`);
        continue;
      }
      // atributos que decidem segurança: tem de bater com a migração vigente
      if (par.definer !== v.definer)
        erros.push(
          `${nome}: SECURITY ${v.definer ? "DEFINER" : "INVOKER"} no banco, a migração diz o contrário`,
        );
      if (par.searchPath !== v.searchPath)
        erros.push(
          `${nome}: search_path no banco "${v.searchPath}" x migração "${par.searchPath}"`,
        );
    }
    for (const b of blocos)
      if (!banco.some((v) => v.assinatura === b.assinatura))
        erros.push(`${nome}(${b.assinatura}): sobrecarga nas migrações que o banco não tem`);
  }
  // o outro sentido: função que as migrações criam (e não apagam) e que não
  // existe no banco = migração não aplicada
  const criadas = new Set();
  for (const f of readdirSync("supabase/migrations").filter((x) => x.endsWith(".sql"))) {
    const texto = readFileSync(join("supabase/migrations", f), "utf8").replace(/--[^\n]*/g, "");
    for (const m of texto.matchAll(
      /\bcreate\s+(?:or\s+replace\s+)?(?:function|procedure)\s+((?:public|private)\.)?"?([\w$]+)"?\s*\(/gi,
    )) {
      criadas.add(`${(m[1] ?? "public.").toLowerCase()}${m[2].toLowerCase()}`);
    }
  }
  for (const nome of criadas) {
    if (doBanco.has(nome)) continue;
    try {
      funcao(nome);
      erros.push(`${nome}: as migrações criam e o banco não tem (migração não aplicada?)`);
    } catch {
      // apagada por uma migração posterior: certo não existir
    }
  }
  const ok = erros.length === 0;
  console.log(
    `${ok ? "OK   " : "FALHA"} paridade de ${doBanco.size} funções (schema-brizu.ts x banco)`,
  );
  for (const e of erros.slice(0, 20)) console.log(`      ${e}`);
  resultados.push({ arquivo: "paridade", ok });
}

// ── paridade de políticas (RLS) e tabelas: migrações x banco aplicado ─────────
// O banco local não é recriado a cada rodada: aqui se prova que ele é o que as
// migrações produzem, no que decide acesso. As políticas finais (CREATE/DROP/
// ALTER ... RENAME de todas as migrações, na ordem) e as tabelas de public e
// private têm de bater com o banco. private.ambiente_local é a marca do PC.
if (!filtro || "paridade".includes(filtro)) {
  const MIGS = readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const textos = MIGS.map((f) =>
    readFileSync(join("supabase/migrations", f), "utf8")
      .replace(/--[^\n]*/g, "")
      // ALTER PUBLICATION ... DROP TABLE tira a tabela do realtime, não do banco
      .replace(/\balter\s+publication\b[^;]*;/gi, ""),
  );
  const nomeRe = String.raw`("(?:[^"]|"")+"|[\w$]+)`;
  const idRe = String.raw`(?:"?[\w$]+"?\.)?"?[\w$]+"?`;
  const limpaNome = (s) =>
    s.startsWith('"') ? s.slice(1, -1).replaceAll('""', '"') : s.toLowerCase();
  const qualifica = (t) => {
    const partes = t.replaceAll('"', "").toLowerCase().split(".");
    return partes.length === 1 ? `public.${partes[0]}` : partes.join(".");
  };

  const pol = new RegExp(
    String.raw`\b(create|drop)\s+policy\s+(?:if\s+exists\s+)?${nomeRe}\s+on\s+(${idRe})|\balter\s+policy\s+${nomeRe}\s+on\s+(${idRe})\s+rename\s+to\s+${nomeRe}`,
    "gi",
  );
  const politicas = new Set();
  for (const texto of textos) {
    for (const m of texto.matchAll(pol)) {
      if (m[1]) {
        const k = `${qualifica(m[3])}|${limpaNome(m[2])}`;
        if (m[1].toLowerCase() === "create") politicas.add(k);
        else politicas.delete(k);
      } else {
        politicas.delete(`${qualifica(m[5])}|${limpaNome(m[4])}`);
        politicas.add(`${qualifica(m[5])}|${limpaNome(m[6])}`);
      }
    }
  }
  const polBanco = new Set(
    consulta(`select schemaname || '.' || tablename || '|' || policyname from pg_policies
               where schemaname in ('public', 'private', 'storage')`)
      .split("\n")
      .filter(Boolean),
  );
  // brizu_no_suporte nasce por private.brizu_suporte_fechar_tabelas(), em toda tabela que tem política: quem confere a
  // lista é tests/sql/sessao-de-suporte.sql
  for (const lista of [politicas, polBanco])
    for (const k of lista) if (k.endsWith("|brizu_no_suporte")) lista.delete(k);

  const cria = new RegExp(
    String.raw`\bcreate\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?(${idRe})`,
    "gi",
  );
  const apaga = new RegExp(
    String.raw`\bdrop\s+table\s+(?:if\s+exists\s+)?((?:${idRe})(?:\s*,\s*${idRe})*)`,
    "gi",
  );
  const renomeia = new RegExp(
    String.raw`\balter\s+table\s+(?:if\s+exists\s+)?(${idRe})\s+rename\s+to\s+("?[\w$]+"?)`,
    "gi",
  );
  const tabelas = new Set();
  for (const texto of textos) {
    const ev = [];
    for (const m of texto.matchAll(cria)) ev.push([m.index, () => tabelas.add(qualifica(m[1]))]);
    for (const m of texto.matchAll(apaga))
      ev.push([m.index, () => m[1].split(",").forEach((t) => tabelas.delete(qualifica(t.trim())))]);
    for (const m of texto.matchAll(renomeia))
      ev.push([
        m.index,
        () => {
          const de = qualifica(m[1]);
          tabelas.delete(de);
          tabelas.add(`${de.split(".")[0]}.${m[2].replaceAll('"', "").toLowerCase()}`);
        },
      ]);
    for (const [, aplica] of ev.sort((a, b) => a[0] - b[0])) aplica();
  }
  const tabMig = new Set([...tabelas].filter((t) => /^(public|private)\./.test(t)));
  const tabBanco = new Set(
    consulta(`select n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
               where c.relkind in ('r', 'p') and n.nspname in ('public', 'private')
                 and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')`)
      .split("\n")
      .filter(Boolean),
  );
  tabBanco.delete("private.ambiente_local");

  const erros = [
    ...[...politicas]
      .filter((k) => /^(public|private|storage)\./.test(k) && !polBanco.has(k))
      .map((k) => `política só nas migrações: ${k}`),
    ...[...polBanco].filter((k) => !politicas.has(k)).map((k) => `política só no banco: ${k}`),
    ...[...tabMig].filter((t) => !tabBanco.has(t)).map((t) => `tabela só nas migrações: ${t}`),
    ...[...tabBanco].filter((t) => !tabMig.has(t)).map((t) => `tabela só no banco: ${t}`),
  ];
  const ok = erros.length === 0;
  console.log(
    `${ok ? "OK   " : "FALHA"} paridade de ${polBanco.size} políticas e ${tabBanco.size} tabelas (migrações x banco)`,
  );
  for (const e of erros.slice(0, 20)) console.log(`      ${e}`);
  resultados.push({ arquivo: "paridade-politicas-tabelas", ok });
}

if (resultados.length === 0) {
  // filtro que não casa nada, ou BRIZU_SEM_SH com filtro só de .sh: verde sem prova
  console.log("FALHA nenhuma verificação rodou (filtro vazio ou só .sh pulados)");
  process.exit(1);
}
const falhas = resultados.filter((r) => !r.ok);
console.log(
  `\n${resultados.length - falhas.length}/${resultados.length} verificações ok` +
    (FORA.size ? ` (fora, por ser checagem de deploy em produção: ${[...FORA].join(", ")})` : ""),
);
trava.stdin.end();
process.exit(falhas.length ? 1 : 0);
