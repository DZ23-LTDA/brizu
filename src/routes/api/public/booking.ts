/**
 * Public booking (guest, sem login) — Missão DZ23 §13-16.
 *
 * Segurança:
 * - PII NUNCA em URL ou log (só corpo JSON; logger recebe apenas códigos).
 * - Rate limit por IP, ou por conta para quem entrou, via rate_limit_check (fail-closed).
 * - Idempotency-Key obrigatório (replay devolve a mesma resposta, 24h).
 * - Preço/duração com autoridade do servidor (RPC lê de services).
 * - Erro tipado BOOKING_CONFLICT para concorrência de slot.
 * - Execução via service_role; RPC restrita (sem grant para anon/authenticated).
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { conteudoDoToken } from "@/lib/conta/login-recente";
import { logger } from "@/lib/infra/logger";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { belongsToVertical } from "@/lib/marketplace/verticals";
import { origemDoSite } from "@/lib/config/publico";
import { DECLARACAO_DO_RESPONSAVEL } from "@/lib/atendimento/declaracao-do-responsavel";
import { CABECALHO_DA_PROVA, provaDoCabecalho } from "@/lib/atendimento/prova-do-numero";
import {
  recusaDoSegundoFator,
  recusaDoSuporte,
  sessaoDoBearer,
} from "@/lib/conta/sessao-do-bearer.server";

const Body = z.object({
  shop_id: z.string().uuid(),
  professional_id: z.string().uuid(),
  service_id: z.string().uuid(),
  starts_at: z.string().datetime(),
  ends_at: z.string().datetime(),
  guest: z.object({
    name: z.string().min(2).max(120),
    phone: z.string().min(8).max(32),
    email: z.string().email().max(254).optional(),
  }),
  notes: z.string().max(500).optional(),
  // o que o cliente escreveu para a equipe (003405): vale só para este horário
  observacao: z.string().trim().max(280).optional(),
  // R61: nome ou apelido de quem será atendido (o banco normaliza e confere a regra)
  atendido_nome: z.string().max(120).optional(),
  // R61, fatia 2: a versão do texto que a pessoa confirmou (o banco recusa sem ela
  // quando há atendido, e recusa versão que não é a vigente)
  declaracao_versao: z.string().max(40).optional(),
});

const IDEM_KEY = /^[A-Za-z0-9_-]{8,128}$/;
/** Quanto a resposta do agendamento espera a abertura do pagamento online (B11.4). */
export const PRAZO_DA_COBRANCA_MS = 15_000;

/**
 * Sem conta, por endereço e por hora. No 4G e no Wi-Fi do estabelecimento muita gente divide o mesmo endereço: quem segura
 * o abuso é o "não sou robô" e o freio por número (3436). As tentativas são mais que as reservas, senão pegariam antes.
 */
const RESERVAS_POR_ENDERECO = 60;
const TENTATIVAS_POR_ENDERECO = 180;

/** Mapeia erros da RPC para o modelo de erro tipado (§49). */
function mapError(error: string): { status: number; code: string } {
  switch (error) {
    case "slot_taken":
    case "professional_busy_google_calendar":
      return { status: 409, code: "BOOKING_CONFLICT" };
    case "shop_not_found":
    case "shop_not_ready_for_booking":
    case "service_not_found":
      return { status: 404, code: "NOT_FOUND" };
    case "invalid_window":
    case "booking_too_far_ahead":
    case "guest_name_invalid":
    case "guest_phone_invalid":
    case "atendido_nome_invalid":
    case "professional_required":
    case "outside_business_hours":
    case "shop_timezone_invalid":
      return { status: 400, code: "VALIDATION_ERROR" };
    // a loja mudou a duração ou quem faz o serviço com a página do cliente aberta: repetir não resolve
    case "duration_mismatch":
    case "professional_service_mismatch":
      return { status: 400, code: "OFFER_CHANGED" };
    case "idempotency_key_reused":
      return { status: 409, code: "IDEMPOTENCY_CONFLICT" };
    // freios da reserva sem login (3436): o código não diz se é teto ou pagamento que venceu
    case "limite_do_numero":
      return { status: 409, code: "ENTRE_PARA_MARCAR" };
    // 3448: a resposta leva o código que a pessoa manda ao estabelecimento
    case "confirmar_numero":
      return { status: 409, code: "CONFIRMAR_NUMERO" };
    case "numero_bloqueado":
      return { status: 409, code: "FALE_COM_O_ESTABELECIMENTO" };
    // duas fichas novas com o mesmo telefone ao mesmo tempo: tentar de novo
    case "client_conflict":
      return { status: 409, code: "TRY_AGAIN" };
    // R61, fatia 2: sem a confirmação de quem agenda para outra pessoa
    case "declaracao_obrigatoria":
      return { status: 400, code: "DECLARACAO_OBRIGATORIA" };
    // a página estava com um texto da confirmação que não vale mais
    case "declaracao_desatualizada":
      return { status: 409, code: "DECLARACAO_DESATUALIZADA" };
    default:
      return { status: 502, code: "BACKEND_DEPENDENCY_ERROR" };
  }
}

export const Route = createFileRoute("/api/public/booking")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const json = (headers: Headers) => ({
          "Content-Type": "application/json",
          ...Object.fromEntries(headers),
        });

        // Fail-closed. Primeiro um orçamento folgado só para TENTATIVAS; a cota de
        // AGENDAMENTO só conta depois do "não sou robô" — robô sem token não
        // esgota a cota de um IP compartilhado (NAT, escritório). Quem entrou na conta
        // tem as próprias 30, porque a operadora de celular põe muita gente no mesmo IP.
        // Só o login conferido vale: token inválido cai nas do convidado.
        const ip = getClientIp(request);
        // sem endereço vindo do proxy, um limite só juntaria o país inteiro: fica o "não sou robô" e o freio por número
        const porEndereco = (cota: string, limite: number) =>
          ip === "unknown"
            ? { allowed: true, retryAfter: 0 }
            : checkRateLimit(`${cota}:${ip}`, limite, 3600);
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        // Conta logada (opcional): só com token VÁLIDO a RPC pode usar a ficha com
        // conta do mesmo telefone. Token ausente ou inválido = cliente sem login;
        // nunca vem do corpo da requisição.
        let contaLogada: string | undefined;
        const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
        if (bearer) {
          const consultas = await checkRateLimit(`public_booking_login:${ip}`, 300, 3600);
          if (!consultas.allowed) return tooManyRequests(consultas.retryAfter);
          const { data: quem, error: erroQuem } = await supabaseAdmin.auth.getUser(bearer.trim());
          contaLogada = quem?.user?.id ?? undefined;
          // serviço de login fora ou no limite dele (não é token inválido): tentar de novo,
          // em vez de tratar quem está logado como sem conta ("entre na sua conta")
          const situacao = erroQuem?.status ?? 0;
          if (!contaLogada && erroQuem && (!situacao || situacao === 429 || situacao >= 500)) {
            logger.error("public_booking_auth_indisponivel", { status: situacao });
            return new Response(JSON.stringify({ ok: false, code: "TRY_AGAIN" }), {
              status: 503,
              headers: json(new Headers()),
            });
          }
          if (contaLogada) {
            const sessao = await sessaoDoBearer(bearer.trim());
            if (sessao === "suporte") return recusaDoSuporte();
            // nunca segue calado como convidado com os dados da conta
            if (sessao === "falta_fator") return recusaDoSegundoFator();
            if (sessao === "indisponivel") {
              return new Response(JSON.stringify({ ok: false, code: "TRY_AGAIN" }), {
                status: 503,
                headers: json(new Headers()),
              });
            }
            // sessão encerrada vale como token inválido: segue como convidado
            if (sessao === "encerrada") contaLogada = undefined;
          }
        }
        const tentativas = await (contaLogada
          ? checkRateLimit(`public_booking_tentativas:${contaLogada}`, 30, 3600)
          : porEndereco("public_booking_captcha", TENTATIVAS_POR_ENDERECO));
        if (!tentativas.allowed) return tooManyRequests(tentativas.retryAfter);

        // "não sou robô": token no cabeçalho (fora do corpo, que gera a chave de
        // idempotência). TODA tentativa exige token: a tela pede um novo a cada
        // resposta, e a repetição com a mesma Idempotency-Key (resposta perdida)
        // chega à RPC idempotente, que devolve o mesmo agendamento.
        const { verificarTurnstile } = await import("@/lib/conta/turnstile.server");
        const humano = await verificarTurnstile(
          request.headers.get("cf-turnstile-response"),
          "agendar",
          ip,
        );
        if (!humano.ok) {
          return new Response(
            JSON.stringify({
              ok: false,
              code: humano.motivo === "indisponivel" ? "CAPTCHA_UNAVAILABLE" : "CAPTCHA_REQUIRED",
            }),
            {
              status: humano.motivo === "indisponivel" ? 503 : 403,
              headers: json(new Headers()),
            },
          );
        }

        let body: z.infer<typeof Body>;
        try {
          body = Body.parse(await request.json());
        } catch {
          return new Response(JSON.stringify({ ok: false, code: "VALIDATION_ERROR" }), {
            status: 400,
            headers: json(new Headers()),
          });
        }

        const idemKey = request.headers.get("idempotency-key")?.trim() ?? "";
        if (!IDEM_KEY.test(idemKey)) {
          return new Response(JSON.stringify({ ok: false, code: "VALIDATION_ERROR" }), {
            status: 400,
            headers: json(new Headers()),
          });
        }

        // 3436: quem entrou na conta tem a própria cota, em qualquer rede. Token inválido conta no IP
        // 3448: quem volta com o número confirmado já gastou uma vez ao pedir o código, e a confirmação só marca uma vez.
        // Cabeçalho inventado, usado ou de outro estabelecimento conta como todo mundo
        const { conferirConexaoDaProva, provaConfirmada } =
          await import("@/lib/atendimento/prova-do-numero.server");
        const prova = contaLogada
          ? null
          : provaDoCabecalho(request.headers.get(CABECALHO_DA_PROVA));
        const jaPagou = prova !== null && (await provaConfirmada(prova, body.shop_id));
        const rl = await (contaLogada
          ? checkRateLimit(`public_booking_conta:${contaLogada}`, 10, 3600)
          : jaPagou
            ? checkRateLimit(`public_booking_prova:${prova.pedido}`, 10, 3600)
            : porEndereco("public_booking", RESERVAS_POR_ENDERECO));
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        // A rota Barber jamais pode gravar em um tenant de outro produto.
        const { data: shop, error: shopError } = await supabaseAdmin
          .from("shops")
          .select("business_type")
          .eq("id", body.shop_id)
          .maybeSingle();
        const businessType = shop?.business_type?.trim().toLowerCase();
        if (shopError || !belongsToVertical(CURRENT_VERTICAL, businessType)) {
          return new Response(JSON.stringify({ ok: false, code: "NOT_FOUND" }), {
            status: 404,
            headers: json(new Headers()),
          });
        }

        /*
         * B11.4: a versão web grava a reserva do horário (payment_hold_until) na
         * mesma transação do agendamento, quando a loja cobra online (migração
         * 20261124001580). O WhatsApp segue na book_appointment_guest, sem reserva.
         * A RPC ainda não está nos tipos gerados.
         */
        const argumentos = {
          _shop_id: body.shop_id,
          _professional_id: body.professional_id,
          _service_id: body.service_id,
          _starts_at: body.starts_at,
          _ends_at: body.ends_at,
          _guest_name: body.guest.name,
          _guest_phone: body.guest.phone,
          _guest_email: body.guest.email ?? undefined,
          _notes: body.notes ?? undefined,
          _idempotency_key: idemKey,
          _auth_user_id: contaLogada,
          _atendido_nome: body.atendido_nome ?? undefined,
          _declaracao_versao: body.declaracao_versao ?? undefined,
          ...(prova ? { _pedido: prova.pedido, _segredo: prova.segredo } : {}),
        };
        if (!contaLogada) await conferirConexaoDaProva(body.shop_id);
        // chamada direta (não guardar o método numa variável: perde o this do cliente)
        const reservar = () =>
          (
            supabaseAdmin.rpc as unknown as (
              nome: string,
              args: Record<string, unknown>,
            ) => Promise<{ data: unknown; error: { code?: string } | null }>
          )(prova ? "brizu_reservar_com_prova" : "book_appointment_guest_com_reserva", argumentos);
        let { data, error } = await reservar();
        // duas primeiras reservas ao mesmo tempo com o mesmo número: só acontece com número sem conta, então a
        // recusa diria isso. A segunda chamada já encontra a ficha criada pela outra
        const primeira = (Array.isArray(data) ? data[0] : data) as { error?: string } | null;
        if (!error && primeira?.error === "client_conflict") ({ data, error } = await reservar());
        // Sem fallback para a book_appointment_guest: ela não grava a reserva, e um
        // pendente sem reserva nunca é liberado pela varredura. A migração
        // 20261124001580 vem antes do código no pré-voo; se faltar, a rota falha
        // fechada (502) e o código do erro fica no log.

        if (error) {
          logger.error("public_booking_rpc_error", { code: error.code ?? "unknown" });
          return new Response(JSON.stringify({ ok: false, code: "BACKEND_DEPENDENCY_ERROR" }), {
            status: 502,
            headers: json(new Headers()),
          });
        }

        const row = (Array.isArray(data) ? data[0] : data) as
          | {
              ok: boolean;
              appointment_id: string | null;
              client_id: string | null;
              error: string | null;
            }
          | null
          | undefined;
        if (!row) {
          return new Response(JSON.stringify({ ok: false, code: "BACKEND_DEPENDENCY_ERROR" }), {
            status: 502,
            headers: json(new Headers()),
          });
        }

        if (!row.ok) {
          let mapped = mapError(row.error ?? "unknown");
          let pedidoDeProva: unknown = null;
          if (mapped.code === "CONFIRMAR_NUMERO") {
            // código novo gasta sempre a cota comum, que só quem voltou confirmado ainda não gastou aqui
            const cota = jaPagou
              ? await porEndereco("public_booking", RESERVAS_POR_ENDERECO)
              : { allowed: true, retryAfter: 0 };
            if (!cota.allowed) return tooManyRequests(cota.retryAfter);
            const pedido = await supabaseAdmin.rpc("brizu_pedir_prova_do_numero", {
              _shop_id: body.shop_id,
              _telefone: body.guest.phone,
            });
            if (pedido.error) {
              logger.error("public_booking_prova_nao_pedida", { code: pedido.error.code });
            }
            pedidoDeProva = pedido.data;
            // a conexão do estabelecimento caiu neste instante: na próxima vez a confirmação não é pedida
            if (!pedidoDeProva) mapped = { status: 503, code: "TRY_AGAIN" };
          }
          logger.info("public_booking_rejected", { code: mapped.code });
          // texto desatualizado: a resposta leva o texto vigente, para a página
          // aberta com o antigo mostrar o novo e pedir a confirmação de novo
          const extra =
            mapped.code === "DECLARACAO_DESATUALIZADA"
              ? { declaracao: DECLARACAO_DO_RESPONSAVEL }
              : pedidoDeProva
                ? { prova: pedidoDeProva }
                : {};
          return new Response(JSON.stringify({ ok: false, code: mapped.code, ...extra }), {
            status: mapped.status,
            headers: json(new Headers()),
          });
        }

        if (row.appointment_id && contaLogada) {
          // aparelho a confirmar numa ficha de antes: o nome da ficha não muda, e o horário leva o de quem marcou
          const { error: erroNome } = await supabaseAdmin.rpc("brizu_nome_neste_horario", {
            _appointment_id: row.appointment_id,
            _user_id: contaLogada,
            _sessao: String(conteudoDoToken(bearer ?? "").session_id ?? ""),
            _nome: body.guest.name,
          });
          if (erroNome) logger.error("public_booking_nome_falhou", { code: erroNome.code });
        }

        if (row.appointment_id) {
          const { recordCompletedBooking } =
            await import("@/lib/infra/marketplace-analytics.server");
          await recordCompletedBooking(row.appointment_id, body.shop_id);

          /*
           * Notificações do agendamento: o trigger do banco (trg_appointment_event)
           * grava o evento e as entradas de tempo real, Google e push na mesma
           * transação da reserva; a confirmação por WhatsApp sai pela rotina
           * barber-reminders (agendamentos futuros sem confirmation_sent_at), com
           * idempotência própria. Nada é emitido aqui — emitir de novo duplicava
           * push e Google (medido: 3 por agendamento) e, com a confirmação, mandaria
           * duas mensagens ao cliente.
           */
        }
        /*
         * B11.4: prova de posse para o pagamento online (o cliente não tem login)
         * e a cobrança aberta já na resposta. A reserva do horário já foi gravada
         * com o agendamento: quem fechar a aba não deixa um pendente sem reserva.
         * Falha aqui NÃO desfaz o agendamento: a tela oferece tentar de novo.
         */
        let token: string | null = null;
        let pagamento: unknown = null;
        if (row.appointment_id && row.client_id) {
          try {
            const { emitirTokenDoAgendamento } =
              await import("@/lib/quest/token-agendamento.server");
            const posse = {
              agendamentoId: row.appointment_id,
              lojaId: body.shop_id,
              clienteId: row.client_id,
            };
            token = emitirTokenDoAgendamento(posse);
            const { cobrancaAposAgendar } =
              await import("@/lib/financeiro/pagamento-agendamento.server");
            const { clienteStripeDaPlataforma } = await import("@/lib/financeiro/payments.server");
            /*
             * Prazo: a resposta do agendamento não pode ficar presa na Stripe. Se
             * a cobrança passar do prazo, o agendamento volta com o token e
             * "tente de novo" (com a reserva do horário gravada); a cobrança segue
             * por trás e é idempotente: a nova tentativa reaproveita a mesma sessão.
             */
            const cobranca = cobrancaAposAgendar(
              { ...posse, expiraEm: 0 },
              clienteStripeDaPlataforma,
            );
            cobranca.catch((e) => logger.error("public_booking_pagamento_tardio_falhou", e));
            let prazo: ReturnType<typeof setTimeout> | undefined;
            const estourou = new Promise<"prazo">((r) => {
              prazo = setTimeout(() => r("prazo"), PRAZO_DA_COBRANCA_MS);
            });
            const resultado = await Promise.race([cobranca, estourou]);
            clearTimeout(prazo);
            if (resultado === "prazo") {
              logger.warn("public_booking_pagamento_prazo", { appointment_id: row.appointment_id });
              throw new Error("PRAZO_DA_COBRANCA");
            }
            pagamento = resultado;
          } catch (e) {
            // a reserva já foi gravada com o agendamento: a varredura libera o
            // horário se ninguém pagar
            logger.error("public_booking_pagamento_falhou", e);
            pagamento = { tipo: "indisponivel", motivo: "tentar_de_novo" };
            if (!token) {
              // sem a prova de posse o cliente não tem como pagar: a reserva não
              // pode ficar, senão a varredura cancelaria o agendamento dele
              pagamento = null;
              try {
                const { soltarReservaSemCobranca } =
                  await import("@/lib/financeiro/pagamento-agendamento.server");
                const solta = await soltarReservaSemCobranca({
                  agendamentoId: row.appointment_id,
                  lojaId: body.shop_id,
                  clienteId: row.client_id,
                  expiraEm: 0,
                });
                // sem token e sem soltar: fica no log para a loja conferir; a
                // varredura pode cancelar o horário no fim do prazo
                if (!solta) {
                  logger.error("public_booking_reserva_sem_token_reconciliar", {
                    appointment_id: row.appointment_id,
                  });
                }
              } catch (e2) {
                logger.error("public_booking_reserva_sem_token_nao_solta", e2);
              }
            }
          }
        }

        /*
         * O que o cliente escreveu (003405). O banco confere que o horário é desta
         * conta ou deste pedido. Falha aqui não desfaz o agendamento: a tela avisa.
         * A porta grava uma vez, então repetir confere o que a resposta perdida deixou.
         */
        let observacaoSemConfirmacao = false;
        const horarioDaObservacao = row.appointment_id;
        if (horarioDaObservacao && body.observacao) {
          const gravar = async () => {
            const { data: gravou, error } = await supabaseAdmin.rpc(
              "brizu_gravar_observacao_do_cliente",
              {
                _appointment_id: horarioDaObservacao,
                _texto: body.observacao!,
                _user_id: contaLogada,
                _chave: idemKey,
              },
            );
            if (error) throw error;
            return gravou === true;
          };
          try {
            observacaoSemConfirmacao = !(await gravar().catch(gravar));
          } catch (e) {
            observacaoSemConfirmacao = true;
            logger.error("public_booking_observacao_falhou", {
              code: (e as { code?: string } | null)?.code ?? "unknown",
            });
          }
        }

        /*
         * Link para ver, remarcar ou cancelar sem conta: o mesmo dos lembretes. Sem ele
         * a tela final só prometia confirmação e não dava como mexer no horário. Falha
         * aqui (origem mal configurada, banco) não desfaz o agendamento: a tela só não
         * mostra o link.
         */
        let linkDoHorario: string | null = null;
        if (row.appointment_id) {
          try {
            const { criarLinkDoHorario } = await import("@/lib/link-do-horario.server");
            linkDoHorario = await criarLinkDoHorario(row.appointment_id, origemDoSite());
          } catch (e) {
            logger.warn("public_booking_link_do_horario_nao_criado", {
              erro: e instanceof Error ? e.message : String(e),
            });
          }
        }

        logger.info("public_booking_created", { appointment_id: row.appointment_id });
        return new Response(
          JSON.stringify({
            ok: true,
            code: "BOOKING_CREATED",
            appointment_id: row.appointment_id,
            starts_at: body.starts_at,
            ends_at: body.ends_at,
            ...(observacaoSemConfirmacao ? { observacao_sem_confirmacao: true } : {}),
            // só para a rota de pagamento; nunca vai para URL nem log
            token,
            pagamento,
            link_do_horario: linkDoHorario,
          }),
          { status: 201, headers: json(new Headers()) },
        );
      },
    },
  },
});
