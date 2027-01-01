import { lerAmbiente } from "@/lib/config/ambiente.server";
import { EM_ABERTO } from "@/lib/estados-agendamento";
import { fusoValido } from "@/lib/comum/datetime";
import { logger } from "@/lib/infra/logger";
import { OPERACIONAL } from "@/lib/atendimento/finalidade-do-envio";
import { confirmacaoDeHorario, confirmacaoDeSerie } from "@/lib/atendimento/mensagens-whatsapp";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  deliverAppointmentMessage,
  deliverSeriesConfirmation,
} from "@/lib/appointment-delivery.server";
import { entregarLembrete, lerAviso } from "@/lib/avisos/cascata-do-lembrete.server";
import { percorrerAgendamentos, type ConsultaPaginavel } from "@/lib/appointment-pages.server";
import { createFileRoute } from "@tanstack/react-router";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { textoDoLembrete, type LojaDoLembrete } from "@/lib/lembrete-texto";
import { atendidoNoAviso } from "@/lib/atendimento/atendido-no-aviso";
import { avisoDoFuso, outroRelogio } from "@/lib/loja/fuso-da-loja";
import { linhaDeNovoParaMensagem } from "@/lib/link-de-agendamento.server";
import { criarLinkDoHorario } from "@/lib/link-do-horario.server";
import { horariosAConferir } from "@/lib/horario/horario-a-conferir.server";
import { horarioDeAusente } from "@/lib/horario/horario-de-ausente.server";
import { origemDoSite } from "@/lib/config/publico";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

/**
 * Fim de cada etapa, contado do início da execução (o cron roda a cada 15 min):
 * configurados até 1 min, 2h até 2 min, 24h até 3 min, confirmações até 4 min.
 * Cada etapa tem a sua fatia garantida — uma etapa lenta não come o tempo da
 * seguinte — e a que termina cedo deixa a sobra para as próximas.
 */
/** Tempo mínimo de cada etapa, a partir do próprio início. */
const FATIA_MINIMA_MS = 30_000;
const FIM_DAS_ETAPAS_MS = {
  configurados: 60_000,
  h2: 120_000,
  h24: 180_000,
  confirmacoes: 240_000,
};

/** Lembretes da troca de fuso por consulta: 100 ids dão 4 KB de endereço. */
const LOTE_DA_TROCA = 100;
/** Quem está na lista não depende da janela: só do começo, que é agora. */
const SEM_FIM = "9999-12-31T00:00:00.000Z";

const ROTINA = {
  nome: "brizu-lembretes",
  falhou: (c: Record<string, unknown>) => Number(c.falhas) > 0 && !c.enviados,
  falhas: (c: Record<string, unknown>) => Number(c.falhas),
};

// Cron: roda a cada 15 min e envia lembretes 24h/2h antes + confirmação.
// Usa Evolution API por shop (whatsapp_instance_name + status='connected').
// /api/public/* já bypassa auth na borda; rate-limit por IP previne abuso.
export const Route = createFileRoute("/api/public/hooks/barber-reminders")({
  server: {
    handlers: {
      POST: vigiada(ROTINA, async ({ request }) => {
        if (
          conferirSegredoDoPedido(request, "x-cron-secret", lerAmbiente("CRON_SECRET")) !== "ok"
        ) {
          return new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }

        const ip = getClientIp(request);
        const rl = await checkRateLimit(`barber-reminders:${ip}`, 12, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const now = Date.now();
        // Prazo da etapa em andamento (ver FIM_DAS_ETAPAS_MS): nenhuma mensagem
        // começa depois dele; o que sobrar fica para a próxima execução.
        let ate = now;
        let pendentes = false;
        // o que não saiu por falha nossa: terminar com algumas é falha parcial; sem nada enviado, não terminou bem
        let falhas = 0;
        const win = (offsetH: number) => ({
          start: new Date(now + (offsetH - 0.5) * 3600 * 1000).toISOString(),
          end: new Date(now + (offsetH + 0.5) * 3600 * 1000).toISOString(),
        });

        const normalize = (raw: string): string | null => {
          const d = raw.replace(/\D/g, "");
          if (d.length < 10) return null;
          return d.length <= 11 ? `55${d}` : d;
        };
        const fmtDate = (iso: string, fuso: string) =>
          new Date(iso).toLocaleDateString("pt-BR", {
            timeZone: fuso,
            day: "2-digit",
            month: "2-digit",
          });
        const fmtTime = (iso: string, fuso: string) =>
          new Date(iso).toLocaleTimeString("pt-BR", {
            timeZone: fuso,
            hour: "2-digit",
            minute: "2-digit",
          });
        const fmt = (iso: string, fuso: string) => `${fmtDate(iso, fuso)} às ${fmtTime(iso, fuso)}`;
        /**
         * O relógio da loja, ou null. Sem ele a mensagem não sai (a rotina acusa e tenta de novo): hora de
         * outro lugar faria o cliente chegar na hora errada.
         */
        const fusoDaLinha = (row: {
          id: string;
          shops: { timezone: string | null } | null;
        }): string | null => {
          const fuso = row.shops?.timezone;
          if (fuso && fusoValido(fuso) === fuso) return fuso;
          logger.error("[barber-reminders] fuso da loja ausente ou inválido", {
            appointment_id: row.id,
          });
          return null;
        };

        type Row = {
          id: string;
          shop_id: string;
          starts_at: string;
          created_at?: string;
          service_id?: string | null;
          professional_id?: string | null;
          /** R61: quem vai ser atendido, quando não é o dono da ficha */
          atendido_nome?: string | null;
          clients: { name: string; phone: string; telefone_em_conciliacao: boolean } | null;
          shops: { name: string; timezone: string | null } | null;
        };

        /** a confirmação também sabe se o atendimento é de uma série (tela "Repetir") */
        type RowConfirmacao = Row & {
          recurrence_parent_id?: string | null;
          recurrence_rule?: string | null;
        };

        type ReminderConfig = {
          id: string;
          shop_id: string;
          offset_minutes: number;
          template: string;
        };

        // R61: o horário de outra pessoa ganha uma linha dizendo de quem é. Sem nome nenhum quando
        // o número pode ser de outra pessoa (3411) ou de quem o usava antes (3278)
        const renderTemplate = (template: string, row: Row, fuso: string, aConferir: boolean) => {
          const semNome = aConferir || row.clients?.telefone_em_conciliacao === true;
          const atendido = atendidoNoAviso({
            atendido: row.atendido_nome,
            dono: row.clients?.name,
            aConferir: semNome,
          });
          const texto = template
            .replaceAll("{cliente}", (semNome ? "" : row.clients?.name?.trim()) || "cliente")
            .replaceAll(
              "{hora}",
              `${fmtTime(row.starts_at, fuso)}${avisoDoFuso(row.starts_at, fuso)}`,
            )
            .replaceAll("{data}", fmtDate(row.starts_at, fuso))
            .replaceAll("{barbearia}", row.shops?.name?.trim() || "empresa")
            .replaceAll("{empresa}", row.shops?.name?.trim() || "empresa");
          return atendido ? `${texto}\nEste horário é de ${atendido}.` : texto;
        };

        // 24 h e 2 h: além do horário, o link do mapa da loja e como remarcar
        // (G6, item 10; ver textoDoLembrete)
        type RowLembrete = {
          id: string;
          shop_id: string;
          starts_at: string;
          service_id: string | null;
          professional_id: string | null;
          client_confirmed_at: string | null;
          atendido_nome?: string | null;
          clients: {
            name: string;
            phone: string;
            user_id: string | null;
            auth_user_id: string | null;
          } | null;
          services: { name: string | null } | null;
          professionals: { name: string | null } | null;
          shops: (LojaDoLembrete & { phone?: string | null; timezone: string | null }) | null;
        };
        // a origem só entra no link de remarcar; mal configurada, o lembrete
        // ainda sai (com "responda esta mensagem") em vez de travar o job
        const slugs = new Map<string, Promise<string | null>>();
        let origem: string | null = null;
        try {
          origem = origemDoSite();
        } catch (e) {
          logger.warn("barber-reminders: origem do site inválida; lembrete sem link de remarcar", {
            erro: e instanceof Error ? e.message : String(e),
          });
        }

        async function processWindow(
          offsetH: number,
          field: "reminder_24h_sent_at" | "reminder_2h_sent_at",
          label: string,
          /** só estes horários, e não a janela (ver lembretesDaTroca) */
          ids?: string[],
        ) {
          const { start, end } = ids
            ? { start: new Date(now).toISOString(), end: SEM_FIM }
            : win(offsetH);
          let sent = 0;
          let skipped = 0;
          let replayed = 0;
          let recoveryRequired = 0;
          const pagina = await percorrerAgendamentos<RowLembrete>(
            () => {
              const consulta = supabaseAdmin
                .from("appointments")
                .select(
                  "id, shop_id, starts_at, service_id, professional_id, client_confirmed_at, atendido_nome, clients(name, phone, user_id, auth_user_id), services(name), professionals(name), shops(name, address, neighborhood, city, state, latitude, longitude, phone, timezone)",
                )
                .gte("starts_at", start)
                .lt("starts_at", end)
                .in("status", [...EM_ABERTO])
                .is(field, null);
              return (ids
                ? consulta.in("id", ids)
                : consulta) as unknown as ConsultaPaginavel<RowLembrete>;
            },
            async (raw) => {
              const fuso = fusoDaLinha(raw);
              if (!fuso) {
                recoveryRequired++;
                return;
              }
              // quem não vem não é lembrado; nada é marcado como enviado, e desfeita a ausência o lembrete sai
              if (await horarioDeAusente(raw.id)) {
                skipped++;
                return;
              }
              const phone = raw.clients?.phone ? normalize(raw.clients.phone) : null;
              const kind = field === "reminder_24h_sent_at" ? "reminder_24h" : "reminder_2h";
              // quem herdou o número não vê o nome da ficha nem ganha o link (3278); o
              // horário de outra pessoa diz de quem é (R61), em todos os canais
              const aConferir = (await horariosAConferir([raw.id])).has(raw.id);
              const atendido = atendidoNoAviso({
                atendido: raw.atendido_nome,
                dono: raw.clients?.name,
                aConferir,
              });
              // o texto (e os links) só são montados se o WhatsApp for mesmo enviar
              const whatsapp = phone
                ? async (podeEnviar: () => Promise<boolean>) => {
                    const text = textoDoLembrete({
                      cliente: raw.clients?.name,
                      aConferir,
                      atendido,
                      loja: raw.shops,
                      quando: label,
                      // a frase já põe isto entre parênteses: o relógio entra depois de uma vírgula
                      dataHora: [fmt(raw.starts_at, fuso), outroRelogio(raw.starts_at, fuso)]
                        .filter(Boolean)
                        .join(", "),
                      temConta: !!(raw.clients?.user_id || raw.clients?.auth_user_id),
                      origem,
                      pedirConfirmacao: !raw.client_confirmed_at,
                      linkDoHorario: await criarLinkDoHorario(raw.id, origem),
                      deNovo: await linhaDeNovoParaMensagem({
                        origem,
                        shopId: raw.shop_id,
                        servicoId: raw.service_id,
                        profissionalId: raw.professional_id,
                        slugs,
                      }),
                    });
                    if (!(await podeEnviar())) return "skipped" as const;
                    return deliverAppointmentMessage({
                      appointmentId: raw.id,
                      shopId: raw.shop_id,
                      kind,
                      phone,
                      text,
                      finalidade: OPERACIONAL,
                    });
                  }
                : null;
              const loja = raw.shops;
              // um atendimento com problema não pode deixar os outros sem lembrete
              const result = await entregarLembrete({
                appointmentId: raw.id,
                shopId: raw.shop_id,
                kind,
                inicio: raw.starts_at,
                agora: new Date(),
                whatsapp,
                dados: {
                  estabelecimento: loja?.name?.trim() || "estabelecimento",
                  servico: raw.services?.name?.trim() || "atendimento",
                  profissional: raw.professionals?.name ?? null,
                  fuso,
                  endereco:
                    [loja?.address, loja?.neighborhood, loja?.city].filter(Boolean).join(", ") ||
                    null,
                  telefone: loja?.phone ?? null,
                  atendido,
                },
              }).catch((erro: unknown) => {
                logger.error("[barber-reminders] lembrete de um atendimento falhou", {
                  appointment_id: raw.id,
                  erro: erro instanceof Error ? erro.message : "erro",
                });
                return "recovery_required" as const;
              });
              if (result === "sent") sent++;
              else if (result === "skipped") skipped++;
              else if (result === "replayed") replayed++;
              else if (result === "nao_saiu") falhas++;
              else recoveryRequired++;
            },
            { ate },
          );
          // parou no teto ou no prazo: o restante fica para a próxima execução
          if (pagina.truncado) pendentes = true;
          if (pagina.incerto) recoveryRequired++;
          return { sent, skipped, replayed, recoveryRequired };
        }

        async function processConfirmations() {
          let sent = 0;
          let skipped = 0;
          let replayed = 0;
          let recoveryRequired = 0;
          // séries (tela "Repetir"): uma mensagem por série com todas as datas,
          // nunca uma por repetição; cada série é tratada uma vez por execução
          const seriesVistas = new Set<string>();
          // um link só, do primeiro horário da série (cada lembrete traz o seu)
          const textoDaSerie =
            (raw: RowConfirmacao, fuso: string) => async (datas: string[], primeiroId: string) => {
              const ultima = datas.at(-1);
              // quem herdou o número não vê o nome da ficha nem ganha o link (3278), e o número
              // em conciliação (3411) também não leva nome nenhum
              const conferir = await horariosAConferir([raw.id, primeiroId]);
              const aConferir =
                conferir.has(raw.id) ||
                conferir.has(primeiroId) ||
                raw.clients?.telefone_em_conciliacao === true;
              return confirmacaoDeSerie({
                nome: aConferir ? null : raw.clients?.name,
                // R61: a série de outra pessoa diz de quem é; a conferir, nome nenhum
                atendido: atendidoNoAviso({
                  atendido: raw.atendido_nome,
                  dono: raw.clients?.name,
                  aConferir,
                }),
                loja: raw.shops?.name,
                // o aviso do relógio vale para todas as datas: uma vez só, na última
                datas: datas.map(
                  (d) => `${fmt(d, fuso)}${d === ultima ? avisoDoFuso(d, fuso) : ""}`,
                ),
                linkDoPrimeiro: aConferir ? null : await criarLinkDoHorario(primeiroId, origem),
              });
            };
          // Mais recém-criados primeiro: o que acabou de ser agendado é
          // confirmado logo; agendamentos que nunca recebem a mensagem (sem
          // telefone, loja sem WhatsApp, entrega incerta) ficam no fim da fila e
          // não seguram os novos, mesmo acima do teto.
          const pagina = await percorrerAgendamentos<RowConfirmacao>(
            () =>
              supabaseAdmin
                .from("appointments")
                .select(
                  "id, shop_id, starts_at, created_at, recurrence_parent_id, recurrence_rule, service_id, professional_id, atendido_nome, clients(name, phone, telefone_em_conciliacao), shops(name, timezone)",
                )
                .gt("starts_at", new Date(now).toISOString())
                .in("status", [...EM_ABERTO])
                .is("confirmation_sent_at", null)
                // aguardando pagamento online (B11.3): só confirma depois do pago
                .is("payment_hold_until", null) as unknown as ConsultaPaginavel<RowConfirmacao>,
            async (raw) => {
              const phone = raw.clients?.phone ? normalize(raw.clients.phone) : null;
              if (!phone) {
                skipped++;
                return;
              }
              const fuso = fusoDaLinha(raw);
              if (!fuso) {
                recoveryRequired++;
                return;
              }
              // repetição (ou o atendimento de origem de uma série): pela série
              const serie = raw.recurrence_parent_id ?? (raw.recurrence_rule ? raw.id : null);
              if (serie) {
                if (seriesVistas.has(serie)) return;
                seriesVistas.add(serie);
                const { result } = await deliverSeriesConfirmation({
                  shopId: raw.shop_id,
                  serieId: serie,
                  appointmentId: raw.id,
                  phone,
                  texto: textoDaSerie(raw, fuso),
                });
                if (result === "sent") sent++;
                else if (result === "skipped") skipped++;
                else if (result === "replayed") replayed++;
                else if (result === "nao_saiu") falhas++;
                else recoveryRequired++;
                return;
              }
              const deNovo = await linhaDeNovoParaMensagem({
                origem,
                shopId: raw.shop_id,
                servicoId: raw.service_id,
                profissionalId: raw.professional_id,
                slugs,
              });
              // R61: o horário de outra pessoa diz de quem é; o que pode ser de quem
              // usava o número antes (3278) não leva nome nenhum
              const aConferir = (await horariosAConferir([raw.id])).has(raw.id);
              // o mesmo link seguro do lembrete: ver, remarcar ou cancelar sem conta
              const text = confirmacaoDeHorario({
                nome: aConferir ? null : raw.clients?.name,
                aConferir: raw.clients?.telefone_em_conciliacao,
                atendido: atendidoNoAviso({
                  atendido: raw.atendido_nome,
                  dono: raw.clients?.name,
                  aConferir: aConferir || raw.clients?.telefone_em_conciliacao === true,
                }),
                loja: raw.shops?.name,
                quando: `${fmt(raw.starts_at, fuso)}${avisoDoFuso(raw.starts_at, fuso)}`,
                deNovo,
                // quem herdou o número não ganha o link de ver, remarcar ou cancelar (3278)
                linkDoHorario: aConferir ? null : await criarLinkDoHorario(raw.id, origem),
              });
              const result = await deliverAppointmentMessage({
                appointmentId: raw.id,
                shopId: raw.shop_id,
                kind: "confirmation",
                phone,
                text,
                finalidade: OPERACIONAL,
              });
              if (result === "sent") sent++;
              else if (result === "skipped") skipped++;
              else if (result === "replayed") replayed++;
              else if (result === "nao_saiu") falhas++;
              else recoveryRequired++;
            },
            { ate, ordem: { coluna: "created_at", ascendente: false } },
          );
          if (pagina.truncado) pendentes = true;
          if (pagina.incerto) recoveryRequired++;
          return { sent, skipped, replayed, recoveryRequired };
        }

        /** `daTroca`: só estes lembretes, para estes horários, e não a janela (ver lembretesDaTroca) */
        async function processConfiguredReminders(daTroca?: Map<string, string[]>) {
          let sent = 0;
          let skipped = 0;
          let replayed = 0;
          let recoveryRequired = 0;
          let configurations = 0;

          // As configurações também vão em páginas, com cursor por id e o mesmo
          // prazo: antes era limit(100) sem ordem, e a 101ª em diante nunca rodava.
          // Rodízio: cada execução começa num ponto sorteado do espaço de ids,
          // vai até o fim e volta do começo até esse ponto. Se o prazo ou o teto
          // cortarem a execução, as próximas começam em outros pontos — nenhuma
          // configuração fica sempre no fim da fila.
          const inicioDoRodizio = globalThis.crypto.randomUUID();
          const umaConfiguracao = async (reminder: ReminderConfig) => {
            configurations++;
            // O cron roda a cada 15 minutos. Uma janela de 16 minutos cobre
            // pequenos atrasos sem duplicar envio: a chave durável por
            // appointment+template absorve qualquer sobreposição.
            const target = now + reminder.offset_minutes * 60_000;
            const ids = daTroca?.get(reminder.id);
            const start = new Date(ids ? now : target - 8 * 60_000).toISOString();
            const end = ids ? SEM_FIM : new Date(target + 8 * 60_000).toISOString();
            const pagina = await percorrerAgendamentos<Row>(
              () => {
                const consulta = supabaseAdmin
                  .from("appointments")
                  .select(
                    "id, shop_id, starts_at, atendido_nome, clients(name, phone, telefone_em_conciliacao), shops(name, timezone)",
                  )
                  .eq("shop_id", reminder.shop_id)
                  .gte("starts_at", start)
                  .lt("starts_at", end)
                  .in("status", [...EM_ABERTO]);
                return (ids
                  ? consulta.in("id", ids)
                  : consulta) as unknown as ConsultaPaginavel<Row>;
              },
              async (raw) => {
                const phone = raw.clients?.phone ? normalize(raw.clients.phone) : null;
                if (!phone) {
                  skipped++;
                  return;
                }
                const fuso = fusoDaLinha(raw);
                if (!fuso) {
                  recoveryRequired++;
                  return;
                }
                // quem escolheu não receber lembrete por WhatsApp não recebe o personalizado
                const aviso = await lerAviso(raw.id).catch((erro: unknown) => {
                  logger.error("[barber-reminders] escolha do cliente não lida", {
                    appointment_id: raw.id,
                    erro: erro instanceof Error ? erro.message : "erro",
                  });
                  return undefined;
                });
                if (aviso === undefined) {
                  recoveryRequired++;
                  return;
                }
                if (!aviso || aviso.modos.whatsapp === "nunca") {
                  skipped++;
                  return;
                }
                const result = await deliverAppointmentMessage({
                  appointmentId: raw.id,
                  shopId: raw.shop_id,
                  kind: "custom_reminder",
                  reminderId: reminder.id,
                  phone,
                  text: renderTemplate(
                    reminder.template,
                    raw,
                    fuso,
                    (await horariosAConferir([raw.id])).has(raw.id),
                  ),
                  // lembrete personalizado é operacional por declaração: oferta vai por Campanhas
                  finalidade: OPERACIONAL,
                });
                if (result === "sent") sent++;
                else if (result === "skipped") skipped++;
                else if (result === "replayed") replayed++;
                else if (result === "nao_saiu") falhas++;
                else recoveryRequired++;
              },
              { ate },
            );
            if (pagina.truncado) pendentes = true;
            if (pagina.incerto) recoveryRequired++;
          };
          const configuracoes = () => {
            const ativas = supabaseAdmin
              .from("appointment_reminders")
              .select("id,shop_id,offset_minutes,template")
              .eq("active", true)
              .eq("channel", "whatsapp")
              .gt("offset_minutes", 0);
            return daTroca ? ativas.in("id", [...daTroca.keys()]) : ativas;
          };
          for (const metade of [
            () => configuracoes().gte("id", inicioDoRodizio),
            () => configuracoes().lt("id", inicioDoRodizio),
          ]) {
            const paginaConfig = await percorrerAgendamentos<ReminderConfig>(
              () => metade() as unknown as ConsultaPaginavel<ReminderConfig>,
              umaConfiguracao,
              { ate, ordem: { coluna: "id", ascendente: true } },
            );
            if (paginaConfig.truncado) pendentes = true;
            if (paginaConfig.incerto) recoveryRequired++;
          }

          return { configurations, sent, skipped, replayed, recoveryRequired };
        }

        /**
         * Trocar o fuso do estabelecimento pode aproximar os horários em até 3 h, e alguns passam por cima da
         * janela do lembrete sem entrar nela (20261124003548). O banco diz quais; o envio é o de sempre, com a
         * mesma marca e a mesma chave, então ninguém recebe dois. Já não falta 24 h nem 2 h: diz "em breve".
         */
        async function lembretesDaTroca() {
          const total = { sent: 0, skipped: 0, replayed: 0, recoveryRequired: 0 };
          const { data, error } = await supabaseAdmin.rpc("brizu_lembretes_da_troca");
          if (error) throw new Error(`lembretes da troca de fuso: ${error.code}`);
          // em lotes: os ids vão no endereço da consulta
          for (let i = 0; i < data.length; i += LOTE_DA_TROCA) {
            const lote = data.slice(i, i + LOTE_DA_TROCA);
            const doTipo = (tipo: string) =>
              lote.filter((l) => l.tipo === tipo).map((l) => l.appointment_id);
            const configurados = new Map<string, string[]>();
            for (const l of lote) {
              if (!l.lembrete_id) continue;
              configurados.set(l.lembrete_id, [
                ...(configurados.get(l.lembrete_id) ?? []),
                l.appointment_id,
              ]);
            }
            const h2 = doTipo("2h");
            const h24 = doTipo("24h");
            const partes = [
              h2.length && (await processWindow(2, "reminder_2h_sent_at", "em breve", h2)),
              h24.length && (await processWindow(24, "reminder_24h_sent_at", "em breve", h24)),
              configurados.size && (await processConfiguredReminders(configurados)),
            ];
            for (const p of partes) {
              if (!p) continue;
              total.sent += p.sent;
              total.skipped += p.skipped;
              total.replayed += p.replayed;
              total.recoveryRequired += p.recoveryRequired;
            }
          }
          return total;
        }

        try {
          // Janela mais estreita primeiro. Lembretes configurados olham ±8 min e
          // o cron roda a cada 15: se perdessem a vez, a janela passaria e o
          // lembrete nunca sairia. 2h e 24h olham ±30 min. As confirmações vão
          // por último porque valem para qualquer agendamento futuro.
          //
          // Cada etapa roda isolada: se uma falhar (banco fora, consulta que
          // estourou o tempo), ela conta como "precisa de recuperação" e as
          // seguintes rodam mesmo assim. E cada uma tem no mínimo
          // FATIA_MINIMA_MS a partir do próprio início, mesmo que a anterior
          // tenha atrasado (uma entrega lenta não zera a etapa seguinte).
          const etapa = async <R extends { recoveryRequired: number }>(
            nome: string,
            fim: number,
            vazio: R,
            rodar: () => Promise<R>,
          ): Promise<R & { falhou?: true }> => {
            ate = Math.max(now + fim, Date.now() + FATIA_MINIMA_MS);
            try {
              return await rodar();
            } catch (erro) {
              logger.error(`[barber-reminders] etapa ${nome} falhou; as demais seguem`, erro);
              return { ...vazio, recoveryRequired: vazio.recoveryRequired + 1, falhou: true };
            }
          };
          const zerado = { sent: 0, skipped: 0, replayed: 0, recoveryRequired: 0 };
          const configured = await etapa(
            "configurados",
            FIM_DAS_ETAPAS_MS.configurados,
            { configurations: 0, ...zerado },
            processConfiguredReminders,
          );
          const r2 = await etapa("2h", FIM_DAS_ETAPAS_MS.h2, zerado, () =>
            processWindow(2, "reminder_2h_sent_at", "em ~2h"),
          );
          const r24 = await etapa("24h", FIM_DAS_ETAPAS_MS.h24, zerado, () =>
            processWindow(24, "reminder_24h_sent_at", "amanhã"),
          );
          const daTroca = await etapa(
            "troca de fuso",
            FIM_DAS_ETAPAS_MS.h24,
            zerado,
            lembretesDaTroca,
          );
          const rConf = await etapa(
            "confirmacoes",
            FIM_DAS_ETAPAS_MS.confirmacoes,
            zerado,
            processConfirmations,
          );
          if (pendentes) {
            // não é falha de entrega, mas precisa aparecer no monitoramento
            logger.warn("[barber-reminders] trabalho ficou para a próxima execução");
          }
          const recoveryRequired =
            rConf.recoveryRequired +
            r24.recoveryRequired +
            r2.recoveryRequired +
            daTroca.recoveryRequired +
            configured.recoveryRequired;
          return new Response(
            JSON.stringify({
              ok: recoveryRequired === 0,
              confirmation: rConf,
              r24,
              r2,
              daTroca,
              configured,
              falhas,
              enviados: rConf.sent + r24.sent + r2.sent + daTroca.sent + configured.sent,
              // sobrou trabalho para a próxima execução (não é falha de entrega)
              pendentes,
            }),
            {
              status: recoveryRequired ? 503 : 200,
              headers: { "Content-Type": "application/json" },
            },
          );
        } catch {
          logger.error("[barber-reminders] query or delivery persistence failed");
          return new Response(JSON.stringify({ ok: false, error: "appointment_delivery_failed" }), {
            status: 503,
            headers: { "Content-Type": "application/json" },
          });
        }
      }),
    },
  },
});
