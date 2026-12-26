/**
 * Webhook Woovi/OpenPix (§16) — hardening Quest:
 * - Autenticação por Bearer WOOVI_WEBHOOK_AUTHORIZATION (timing-safe).
 * - Rate limit, dedup por (charge, status) e audit de rejeições.
 * - O aviso só dispara a consulta: a situação, o valor e a data do Pix saem
 *   da resposta da Woovi, nunca do corpo do aviso nem do retorno do browser.
 */
import { createFileRoute } from "@tanstack/react-router";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

// Schema pós-215 (migration 216) ainda não está nos tipos gerados do Supabase.

import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { timingSafeEqualStr } from "@/lib/infra/secrets.server";

/**
 * Claim "em andamento" mais velho que isto é considerado parado (processo caiu).
 *
 * O claim poupa trabalho repetido; ele NÃO é a barreira do dinheiro. Se uma
 * entrega lenta continuar viva depois de outra retomar o claim, as duas chamam
 * `applyWooviWebhook` — o mesmo que já acontece entre o webhook e a
 * reconciliação, que rodam em paralelo. Lá a ativação toma a trava por loja
 * (`brizu_tomar_ativacao_pix`) e confere a posse antes de CADA escrita
 * (`garantirTrava`); quem perdeu a trava para. As transições de status também
 * são condicionais. Por isso a retomada não duplica efeito financeiro.
 */
export const CLAIM_PARADO_MS = 10 * 60_000;

/**
 * Motivos de `applyWooviWebhook` que são definitivos: repetir não muda nada, e o
 * evento pode ser dado como concluído. Qualquer outro `applied: false` — a
 * cobrança ainda não visível (unknown_charge), um motivo novo ou nenhum motivo —
 * devolve o claim para a Woovi retentar: na dúvida, nunca concluir sem aplicar.
 */
const MOTIVOS_DEFINITIVOS = new Set(["no_change", "transicao_ignorada", "missing_identifier"]);

/** Filtro do claim pela posse: só quem detém o token conclui ou devolve. */
const POSSE = "response_body->>claim";

/**
 * A nossa cobrança (pix_charges.id) do evento, achada exatamente como o
 * applyWooviWebhook acha: pelo correlationID que criamos; sem ele, pelo id da
 * cobrança na Woovi. null = ainda não visível; "erro" = consulta falhou.
 */
async function cobrancaCanonica(charge: {
  correlationID?: string;
  chargeID?: string;
}): Promise<string | null | "erro"> {
  // correlation_id é único (pix_charges_correlation_idx); a ordem deixa a
  // escolha determinística também na busca pelo id da Woovi
  const base = supabaseAdmin
    .from("pix_charges")
    .select("id")
    .order("created_at", { ascending: true })
    .limit(1);
  const consulta = charge.correlationID
    ? base.eq("correlation_id", charge.correlationID)
    : base.eq("gateway_charge_id", charge.chargeID!);
  const { data, error } = await consulta;
  if (error) {
    logger.error("[woovi-webhook] busca da cobrança falhou", error);
    return "erro";
  }
  return ((data ?? [])[0] as { id: string } | undefined)?.id ?? null;
}

/**
 * A chave já existe: decide entre concluído, em andamento ou parado.
 * Parado é retomado com troca condicional (só um vence): a linha só muda se
 * ainda estiver em andamento E velha; o vencedor renova o created_at e grava
 * o próprio token, e o dono anterior perde a posse.
 */
async function claimExistente(
  dedupKey: string,
  token: string,
): Promise<"concluido" | "em_andamento" | "retomado" | "erro"> {
  const { data, error } = await supabaseAdmin
    .from("idempotency_keys")
    .select("response_status, created_at")
    .eq("key", dedupKey)
    .maybeSingle();
  if (error) {
    logger.error("[woovi-webhook] leitura do claim falhou", error, { dedupKey });
    return "erro";
  }
  // sumiu entre o INSERT e a leitura (a outra entrega falhou e devolveu): retentar
  if (!data) return "erro";
  // Só este webhook grava chaves "woovi-webhook:" e só com nulo (em andamento)
  // ou 200 (concluído); por isso qualquer valor preenchido é concluído.
  if (data.response_status !== null) return "concluido";
  const limite = new Date(Date.now() - CLAIM_PARADO_MS).toISOString();
  const { data: tomada, error: erroTomada } = await supabaseAdmin
    .from("idempotency_keys")
    .update({ created_at: new Date().toISOString(), response_body: { claim: token } })
    .eq("key", dedupKey)
    .is("response_status", null)
    .lt("created_at", limite)
    .select("key");
  if (erroTomada) {
    logger.error("[woovi-webhook] retomada do claim falhou", erroTomada, { dedupKey });
    return "erro";
  }
  return (tomada ?? []).length > 0 ? "retomado" : "em_andamento";
}

async function estornoAvisado(raw: Record<string, unknown>): Promise<Response> {
  const cobrancaDe = (x: unknown) =>
    (x as { charge?: { correlationID?: string; chargeID?: string } } | undefined)?.charge;
  const charge = cobrancaDe(raw) ?? cobrancaDe(raw.pix);
  if (!charge?.correlationID && !charge?.chargeID) {
    // o formato novo não diz de qual cobrança é: a conferência diária acha pelo valor devolvido
    logger.warn("[woovi-webhook] devolução sem cobrança identificada", {
      evento: String(raw.event),
    });
    return new Response("OK", { status: 200 });
  }
  const id = await cobrancaCanonica(charge);
  if (id === "erro") return new Response("Retry", { status: 500 });
  if (id === null) return new Response("OK", { status: 200 });
  try {
    const { conferirEstornoDoPix } = await import("@/lib/financeiro/billing.server");
    const situacao = await conferirEstornoDoPix(id);
    // ainda não confirmada: a Woovi tenta de novo, e a próxima entrega confere outra vez
    if (situacao === "em_andamento") return new Response("Em processamento", { status: 500 });
    return new Response("OK", { status: 200 });
  } catch (erro) {
    logger.error("[woovi-webhook] devolução não conferida", {
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return new Response("Retry", { status: 500 });
  }
}

export const Route = createFileRoute("/api/public/hooks/woovi-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ip = getClientIp(request);
        const rl = await checkRateLimit(`woovi-webhook:${ip}`, 120, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        // §16: autenticação do webhook (anti-spoof).
        const expected = lerAmbiente("WOOVI_WEBHOOK_AUTHORIZATION")?.trim();
        if (!expected) {
          return new Response("Webhook auth not configured", { status: 503 });
        }
        const auth = request.headers.get("authorization") ?? "";
        const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : auth.trim();
        if (!bearer || !timingSafeEqualStr(bearer, expected)) {
          logger.warn("[woovi-webhook] unauthorized call", { ip });
          return new Response("Unauthorized", { status: 401 });
        }

        let payload: unknown;
        try {
          payload = await request.json();
        } catch {
          return new Response("Invalid JSON", { status: 400 });
        }
        // Woovi envia { charge: {...} } ou a charge direta.
        const raw = payload as { charge?: Record<string, unknown> } & Record<string, unknown>;
        const charge = (raw.charge ?? raw) as {
          correlationID?: string;
          chargeID?: string;
          status?: string;
        };
        if ((raw as { evento?: string }).evento === "teste_webhook") {
          return new Response("OK", { status: 200 });
        }
        // Aviso de devolução: a cobrança vem ainda como paga, e o valor devolvido vem em `pix`. Não passa pela
        // deduplicação do pagamento; o que vale é o que a Woovi responde, e conferir de novo não muda nada.
        if (/REFUND/i.test(String(raw.event ?? ""))) return estornoAvisado(raw);
        if (!charge.correlationID && !charge.chargeID) {
          return new Response("Missing charge identifier", { status: 400 });
        }

        // Dedup idempotente: mesma transição (cobrança, status) processada 1x.
        // A identidade é a NOSSA cobrança (pix_charges.id), achada como o
        // applyWooviWebhook acha (correlationID primeiro, senão o id da Woovi):
        // a mesma cobrança gera a mesma chave venha por um ou outro
        // identificador. Cobrança ainda não visível: sem claim, a Woovi retenta.
        const cobranca = await cobrancaCanonica(charge);
        if (cobranca === "erro") return new Response("Retry", { status: 500 });
        if (cobranca === null) {
          // Nossos correlationID sempre começam com "dz23-" (billing.server.ts,
          // criação do Pix). Fora desse padrão a cobrança não é nossa (outra
          // conta/ambiente, cobrança manual no painel): 200, para a Woovi não
          // acumular falhas e desligar o webhook dos Pix legítimos.
          if (charge.correlationID && !charge.correlationID.startsWith("dz23-")) {
            logger.warn("[woovi-webhook] cobrança de fora do Brizu ignorada", {
              correlationID: charge.correlationID,
            });
            return new Response("OK", { status: 200 });
          }
          // nossa, mas ainda não visível: a Woovi retenta
          logger.warn("[woovi-webhook] cobrança não encontrada; a Woovi retenta", {
            correlationID: charge.correlationID ?? null,
          });
          return new Response("Retry", { status: 500 });
        }
        const dedupKey = `woovi-webhook:pix:${cobranca}:${charge.status ?? "unknown"}`;
        // Chaves do formato antigo (identificador da Woovi) NÃO servem de atalho:
        // o código anterior gravava 200 ANTES de aplicar, então uma chave antiga
        // "concluída" pode ser de um processo que caiu no meio. A reentrega de
        // um evento antigo passa pelo fluxo normal — reaplicar é seguro
        // (applyWooviWebhook é idempotente: status igual = no_change, ativação
        // com trava e ativado_em).
        //
        // O INSERT é o claim atômico (chave primária): só uma entrega ganha.
        // Antes havia um SELECT e depois o INSERT, e a falha do INSERT era só
        // um aviso — duas entregas simultâneas passavam pelo SELECT e as duas
        // processavam. O claim nasce "em andamento" (response_status nulo) e
        // só vira concluído (200) depois de aplicado. O token identifica o dono:
        // conclusão e devolução só valem para quem ainda detém o claim.
        const token = globalThis.crypto.randomUUID();
        const claim = await supabaseAdmin.from("idempotency_keys").insert({
          key: dedupKey,
          scope: "woovi-webhook",
          response_status: null,
          response_body: { claim: token },
        });
        const devolverClaim = async (motivo: string) => {
          const { error: erroDevolver } = await supabaseAdmin
            .from("idempotency_keys")
            .delete()
            .eq("key", dedupKey)
            .is("response_status", null)
            .eq(POSSE, token);
          if (erroDevolver) {
            // o claim fica parado e é retomado depois de CLAIM_PARADO_MS
            logger.error("[woovi-webhook] claim não devolvido; retomada em 10 min", erroDevolver, {
              dedupKey,
              motivo,
            });
          }
        };
        if (claim.error) {
          if ((claim.error as { code?: string }).code !== "23505") {
            logger.error("[woovi-webhook] claim de dedup não gravado", claim.error, { dedupKey });
            return new Response("Retry", { status: 500 });
          }
          const desfecho = await claimExistente(dedupKey, token);
          if (desfecho === "concluido") return new Response("OK", { status: 200 });
          if (desfecho === "em_andamento") {
            // outra entrega está aplicando agora: a Woovi tenta de novo depois
            return new Response("Em processamento", { status: 500 });
          }
          if (desfecho === "erro") return new Response("Retry", { status: 500 });
          // "retomado": o claim anterior ficou parado (processo caiu no meio)
          logger.warn("[woovi-webhook] claim parado retomado", { dedupKey });
        }

        // A CHAVE DE DEDUP JÁ FOI GRAVADA ACIMA — ela CLAIMA o trabalho, e por
        // isso tudo daqui para baixo precisa desfazer o claim se falhar.
        //
        // Sem isto: `applyWooviWebhook` lança, o handler devolve 500, a Woovi
        // retenta, e o retry bate no `if (seen) return 200` lá em cima. O
        // pagamento NUNCA é aplicado, e o cliente pagou. A reconciliação de
        // `billing.server.ts` mitiga (varre `pending` das últimas 72h), mas
        // mitigar não é corrigir: fora dessa janela o PIX se perde em silêncio.
        try {
          // §30: evento raw do provider em camada própria (auditável/dedup),
          // separada do ledger financeiro.
          const eventRef = `pix:${cobranca}:${charge.status ?? "unknown"}`;
          const audit = await supabaseAdmin.from("payment_provider_events").insert({
            provider: "woovi",
            event_id: eventRef,
            event_type: charge.status ?? null,
            raw_payload: payload as never,
          });
          // 23505 = o mesmo evento já foi registrado (retentativa depois de
          // devolver o claim): esperado. Outro erro fica registrado, mas não
          // impede aplicar o pagamento — a auditoria não pode segurar um Pix pago.
          if (audit.error && (audit.error as { code?: string }).code !== "23505") {
            logger.error("[woovi-webhook] evento do provedor não registrado", audit.error, {
              eventRef,
            });
          }

          const billing = await import("@/lib/financeiro/billing.server");
          const result = await billing.applyWooviWebhook({
            correlationID: charge.correlationID,
            chargeID: charge.chargeID,
          });
          const { error: auditErr } = await supabaseAdmin
            .from("payment_provider_events")
            .update({
              processed_at: new Date().toISOString(),
              processing_status: result.applied ? "processed" : "skipped",
              processing_error: result.applied ? null : (result.reason ?? null),
            })
            .eq("provider", "woovi")
            .eq("event_id", eventRef);
          if (auditErr) {
            logger.warn("[woovi-webhook] auditoria não marcada", {
              eventRef,
              erro: auditErr.message,
            });
          }
          const avisada = (charge.status ?? "").toUpperCase();
          const naoConfere = result.reason === "cobranca_divergente";
          if (naoConfere || (result.situacao && result.situacao !== avisada)) {
            // a chave é da situação avisada, e a Woovi disse outra: concluir calaria o aviso verdadeiro que vier depois
            await devolverClaim("aviso_diferente_da_consulta");
            // aviso de fim com a cobrança ainda aberta pode ser só atraso da consulta: a Woovi tenta de novo
            const atraso = result.situacao === "ACTIVE" && avisada !== "";
            return atraso
              ? new Response("Retry", { status: 500 })
              : new Response("OK", { status: 200 });
          }
          if (!result.applied) {
            logger.warn("[woovi-webhook] update skipped", {
              reason: result.reason,
              correlationID: charge.correlationID ?? null,
            });
            if (!result.reason || !MOTIVOS_DEFINITIVOS.has(result.reason)) {
              // motivo que pode mudar (cobrança ainda não visível) ou desconhecido:
              // não concluir — devolve o claim e a Woovi retenta
              await devolverClaim(result.reason ?? "sem_motivo");
              return new Response("Retry", { status: 500 });
            }
          }
          // Claim concluído (só pelo dono): repetições passam a receber 200 sem
          // reprocessar. Se a marcação falhar, o claim fica "em andamento" e é
          // retomado depois de CLAIM_PARADO_MS — a ativação é idempotente
          // (ativado_em e trava de ativação), então a retomada não duplica.
          const { data: concluiu, error: erroConcluir } = await supabaseAdmin
            .from("idempotency_keys")
            .update({ response_status: 200, response_body: { ok: true } })
            .eq("key", dedupKey)
            .is("response_status", null)
            .eq(POSSE, token)
            .select("key");
          if (erroConcluir) {
            logger.warn("[woovi-webhook] claim não marcado como concluído", {
              dedupKey,
              erro: erroConcluir.message,
            });
          } else if ((concluiu ?? []).length === 0) {
            // outra entrega retomou o claim enquanto esta demorava: ela conclui
            logger.warn("[woovi-webhook] posse do claim perdida antes de concluir", { dedupKey });
          }
        } catch (erro) {
          // Devolve o claim (só se ainda for o dono) para a retentativa do
          // provedor reprocessar. Se a devolução falhar, o claim fica parado e
          // é retomado depois de CLAIM_PARADO_MS — não se perde.
          await devolverClaim("erro_ao_aplicar");
          logger.error("[woovi-webhook] falhou ao aplicar; dedup liberado para retry", {
            correlationID: charge.correlationID ?? null,
            erro: erro instanceof Error ? erro.message : String(erro),
          });
          return new Response("Retry", { status: 500 });
        }

        return new Response("OK", { status: 200 });
      },
    },
  },
});
