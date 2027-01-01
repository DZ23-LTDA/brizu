/**
 * Quest §43 — Job de manutenção/cleanup da plataforma.
 *
 * POST /api/public/hooks/platform-cleanup
 * Chamado pela rotina brizu-limpeza-plataforma (pg_cron + pg_net, migração
 * 20261124002850) com o cabeçalho x-cron-secret = CRON_SECRET.
 * Retenção idempotente e tenant-safe (só dados de plataforma, nunca dados
 * de negócio do tenant):
 * - idempotency_keys processadas > 30 dias
 * - payment_provider_events processados/skipped > 90 dias
 * - whatsapp_audit_logs > 180 dias
 * - whatsapp_message_logs > 30 dias (registro técnico; R64-C)
 * - ai_usage_logs > 13 meses (consumo de IA: dá para comparar o mês com o mesmo do ano anterior)
 * - mensagens do WhatsApp > 12 meses, cada uma (função do banco, em lotes; 003367)
 * No fim, avisa a super administração de quem gasta com IA perto do que paga, ou mais (aviso-do-gasto.server.ts).
 * Observável: retorna contagens por categoria; sem secrets em log (§47).
 */
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86400000).toISOString();
}

export const Route = createFileRoute("/api/public/hooks/platform-cleanup")({
  server: {
    handlers: {
      POST: vigiada("brizu-limpeza-plataforma", async ({ request }) => {
        // Fail-closed: sem secret configurado, nunca executa.
        const segredo = conferirSegredoDoPedido(
          request,
          "x-cron-secret",
          lerAmbiente("CRON_SECRET"),
          { aparar: true },
        );
        if (segredo === "sem_segredo") {
          return new Response("Cron secret not configured", { status: 503 });
        }
        if (segredo !== "ok") {
          const rejected = await checkRateLimit(
            `platform-cleanup:unauth:${getClientIp(request)}`,
            10,
            60,
          );
          if (!rejected.allowed) return tooManyRequests(rejected.retryAfter);
          return new Response("Unauthorized", { status: 401 });
        }

        const rl = await checkRateLimit("platform-cleanup:global", 10, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { avisarGastosDeIa } = await import("@/lib/plataforma/aviso-do-gasto.server");
        const now = new Date().toISOString();
        const cutoffIdem = daysAgo(30);
        const cutoffEvts = daysAgo(90);
        const cutoffWal = daysAgo(180);

        // 1) Idempotency keys antigas (replay window já expirou).
        const { count: idem, error: c1 } = await supabaseAdmin
          .from("idempotency_keys")
          .select("key", { count: "exact", head: true })
          .lt("created_at", cutoffIdem)
          .lt("expires_at", now)
          .not("response_status", "is", null);
        const { error: e1 } = await supabaseAdmin
          .from("idempotency_keys")
          .delete()
          .lt("created_at", cutoffIdem)
          .lt("expires_at", now)
          .not("response_status", "is", null);
        if (e1)
          logger.warn("[platform-cleanup] idempotency cleanup failed", { error: resumoDoErro(e1) });

        // 2) Provider events já processados (raw auditado retido 90 dias).
        const { count: evts, error: c2 } = await supabaseAdmin
          .from("payment_provider_events")
          .select("id", { count: "exact", head: true })
          .in("processing_status", ["processed", "skipped"])
          .lt("received_at", cutoffEvts);
        const { error: e2 } = await supabaseAdmin
          .from("payment_provider_events")
          .delete()
          .in("processing_status", ["processed", "skipped"])
          .lt("received_at", cutoffEvts);
        if (e2)
          logger.warn("[platform-cleanup] provider events cleanup failed", {
            error: resumoDoErro(e2),
          });

        // 3) Audit logs de WhatsApp antigos.
        const { count: wal, error: c3 } = await supabaseAdmin
          .from("whatsapp_audit_logs")
          .select("id", { count: "exact", head: true })
          .lt("created_at", cutoffWal);
        const { error: e3 } = await supabaseAdmin
          .from("whatsapp_audit_logs")
          .delete()
          .lt("created_at", cutoffWal);
        if (e3)
          logger.warn("[platform-cleanup] whatsapp audit cleanup failed", {
            error: resumoDoErro(e3),
          });

        // 4) Registros técnicos das mensagens: 30 dias.
        const cutoffLogs = daysAgo(30);
        const { count: wml, error: c4 } = await supabaseAdmin
          .from("whatsapp_message_logs")
          .select("id", { count: "exact", head: true })
          .lt("created_at", cutoffLogs);
        const { error: e4 } = await supabaseAdmin
          .from("whatsapp_message_logs")
          .delete()
          .lt("created_at", cutoffLogs);
        if (e4)
          logger.warn("[platform-cleanup] whatsapp message logs cleanup failed", {
            error: resumoDoErro(e4),
          });

        // 5) Consumo de IA: 13 meses, que chegam a 397 dias, com folga.
        const cutoffUso = daysAgo(400);
        const { count: uso, error: c7 } = await supabaseAdmin
          .from("ai_usage_logs")
          .select("id", { count: "exact", head: true })
          .lt("created_at", cutoffUso);
        const { error: e7 } = await supabaseAdmin
          .from("ai_usage_logs")
          .delete()
          .lt("created_at", cutoffUso);
        const falhaDoUso = c7 ?? e7;
        if (falhaDoUso)
          logger.warn("[platform-cleanup] ai usage cleanup failed", {
            error: resumoDoErro(falhaDoUso),
          });

        // 6) Conversas: 12 meses contados de cada mensagem. Lotes até acabar, com teto por rodada.
        let mensagensVencidas = 0;
        let arquivosSemRastro = 0;
        let restaram = false;
        let e5: { message: string } | null = null;
        for (let lote = 0; lote < 20; lote++) {
          const { data, error } = await supabaseAdmin.rpc(
            "brizu_apagar_conversas_vencidas" as never,
            { _limite: 1000 } as never,
          );
          e5 = error;
          const apagadas = Number((data as { mensagens?: number } | null)?.mensagens ?? 0);
          mensagensVencidas += apagadas;
          arquivosSemRastro += Number(
            (data as { arquivos_sem_rastro?: number } | null)?.arquivos_sem_rastro ?? 0,
          );
          restaram = !error && apagadas >= 1000;
          if (!restaram) break;
        }
        if (arquivosSemRastro > 0)
          logger.warn("[platform-cleanup] expired messages with unidentified file", {
            total: arquivosSemRastro,
          });
        if (restaram)
          logger.warn("[platform-cleanup] conversation retention backlog left for next run");
        if (e5)
          logger.warn("[platform-cleanup] conversation retention failed", {
            error: resumoDoErro(e5),
          });

        // telefone e texto dos envios que falharam há mais de 7 dias
        const { error: e6 } = await supabaseAdmin.rpc(
          "brizu_limpar_conteudo_dos_envios" as never,
          { _limite: 5000 } as never,
        );
        if (e6)
          logger.warn("[platform-cleanup] outbound content cleanup failed", {
            error: resumoDoErro(e6),
          });

        // os dados velhos já saíram: aviso que falha não desfaz a limpeza, mas a rotina sai com erro e tenta amanhã
        const avisou = await avisarGastosDeIa().then(
          () => true,
          (e: unknown) => {
            logger.error("[platform-cleanup] ai spend alert failed", {
              error: resumoDoErro(e),
            });
            return false;
          },
        );

        const result = {
          ok: avisou && ![e5, c1, c2, c3, c4, c7, e1, e2, e3, e4, e6, e7].some(Boolean),
          removed: {
            idempotencyKeys: idem ?? 0,
            providerEvents: evts ?? 0,
            whatsappAuditLogs: wal ?? 0,
            whatsappMessageLogs: wml ?? 0,
            aiUsageLogs: e7 ? 0 : (uso ?? 0),
            expiredMessages: mensagensVencidas,
            unidentifiedFiles: arquivosSemRastro,
          },
        };
        logger.info("[platform-cleanup] done", result);
        return Response.json(
          { ok: result.ok, data: result.removed },
          { status: result.ok ? 200 : 503 },
        );
      }),
    },
  },
});
