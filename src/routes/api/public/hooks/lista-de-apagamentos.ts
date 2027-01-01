/**
 * Lista do que foi apagado, gravada fora do banco (LGPD, restauração de backup).
 *
 * POST /api/public/hooks/lista-de-apagamentos
 * Chamado pelo pg_cron de hora em hora (migração 20261124003437, rotina brizu-lista-de-apagamentos) com
 * x-cron-secret. Sem a pasta permanente ou com falha ao gravar, avisa a plataforma e responde 503.
 */
import { createHash } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

const AVISO = "lgpd.lista_de_apagamentos";

/** Um aviso por dia e por motivo, no sino da plataforma. Não lança: quem chama ainda responde 503. */
async function avisar(motivo: string, mensagem: string): Promise<void> {
  const h = createHash("sha256").update(
    `${AVISO}:${motivo}:${new Date().toISOString().slice(0, 10)}`,
  );
  const id = h.digest("hex").replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, "$1-$2-4$3-8$4-$5");
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("platform_notifications").upsert(
      {
        id,
        kind: AVISO,
        severity: "error",
        title: "A lista de apagamentos não está sendo guardada",
        message: mensagem,
      },
      { onConflict: "id", ignoreDuplicates: true },
    );
    if (error) throw error;
  } catch (e) {
    logger.error("[lista-de-apagamentos] aviso não gravado", resumoDoErro(e));
  }
}

export const Route = createFileRoute("/api/public/hooks/lista-de-apagamentos")({
  server: {
    handlers: {
      POST: vigiada("brizu-lista-de-apagamentos", async ({ request }) => {
        const segredo = conferirSegredoDoPedido(
          request,
          "x-cron-secret",
          lerAmbiente("CRON_SECRET"),
        );
        if (segredo === "sem_segredo") {
          return new Response("Cron secret not configured", { status: 503 });
        }
        if (segredo !== "ok") {
          const negado = await checkRateLimit(
            `lista-de-apagamentos:unauth:${getClientIp(request)}`,
            10,
            60,
          );
          if (!negado.allowed) return tooManyRequests(negado.retryAfter);
          return new Response("Unauthorized", { status: 401 });
        }
        const rl = await checkRateLimit("lista-de-apagamentos:global", 12, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const pasta = lerAmbiente("BRIZU_PASTA_DOS_APAGAMENTOS");
        if (!pasta) {
          await avisar(
            "sem_pasta",
            "Falta a pasta permanente (BRIZU_PASTA_DOS_APAGAMENTOS). Sem ela, um backup restaurado traz de volta o que foi apagado.",
          );
          return Response.json({ ok: false, motivo: "sem_pasta" }, { status: 503 });
        }
        try {
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const { data, error } = await supabaseAdmin.rpc("brizu_lista_de_apagamentos" as never);
          if (error || !data) throw new Error(error?.message ?? "lista vazia do banco");
          const { gravarLista } = await import("@/lib/lgpd/lista-de-apagamentos.server");
          const arquivo = await gravarLista(pasta, data as unknown as Record<string, unknown>);
          return Response.json({ ok: true, arquivo });
        } catch (e) {
          logger.error("[lista-de-apagamentos] não gravada", resumoDoErro(e));
          await avisar("falha", "A última gravação falhou. Veja o registro do servidor.");
          return Response.json({ ok: false, motivo: "falha" }, { status: 503 });
        }
      }),
    },
  },
});
