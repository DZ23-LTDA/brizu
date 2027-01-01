/**
 * Faxina das fotos do assistente "Configure sua loja".
 *
 * POST /api/public/hooks/faxina-fotos
 * Chamado pelo pg_cron (migração 20261124001200) com Bearer CRON_SECRET.
 *
 * Apaga em shop-assets/<loja>/assistente/ o que tem mais de 24 h e não é
 * logo/capa de nenhuma loja (trocas e desistências no assistente). Segurança
 * contra apagar foto em uso: a lista vem do banco já filtrando o que está em
 * uso, e cada lote é RECONFERIDO contra shops logo antes de apagar.
 * Falha fechada: sem segredo configurado, não roda.
 */
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { caminhoDoAssistente } from "@/lib/loja/fotos-assistente";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

const HORAS = 24;
const LIMITE = 500;
const LOTE = 100;

export const Route = createFileRoute("/api/public/hooks/faxina-fotos")({
  server: {
    handlers: {
      POST: vigiada("brizu-faxina-fotos-assistente", async ({ request }) => {
        const segredo = conferirSegredoDoPedido(
          request,
          "authorization",
          lerAmbiente("CRON_SECRET"),
          {
            aceitaSemBearer: true,
            aparar: true,
          },
        );
        if (segredo === "sem_segredo") {
          return new Response("Cron secret not configured", { status: 503 });
        }
        if (segredo !== "ok") {
          const negado = await checkRateLimit(
            `faxina-fotos:unauth:${getClientIp(request)}`,
            10,
            60,
          );
          if (!negado.allowed) return tooManyRequests(negado.retryAfter);
          return new Response("Unauthorized", { status: 401 });
        }
        const rl = await checkRateLimit("faxina-fotos:global", 6, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { data: lista, error } = await supabaseAdmin.rpc("brizu_fotos_assistente_orfas", {
          _horas: HORAS,
          _limite: LIMITE,
        });
        if (error) {
          logger.warn("[faxina-fotos] falha ao listar", { erro: resumoDoErro(error) });
          return Response.json({ ok: false }, { status: 503 });
        }
        const candidatos = ((lista ?? []) as unknown as string[]).filter(caminhoDoAssistente);

        let apagados = 0;
        let falhas = 0;
        for (let i = 0; i < candidatos.length; i += LOTE) {
          const lote = candidatos.slice(i, i + LOTE);
          // Reconfere na hora: alguma virou logo/capa desde a listagem?
          const { data: emUso, error: erroUso } = await supabaseAdmin
            .from("shops")
            .select("logo_url, cover_url")
            .or(
              `logo_url.in.(${lote.map((n) => `"${n}"`).join(",")}),cover_url.in.(${lote
                .map((n) => `"${n}"`)
                .join(",")})`,
            );
          if (erroUso) {
            falhas += lote.length;
            logger.warn("[faxina-fotos] reconferência falhou; lote pulado", {
              erro: resumoDoErro(erroUso),
            });
            continue;
          }
          // Galeria (shop_photos) também conta como uso.
          const { data: naGaleria, error: erroGaleria } = await supabaseAdmin
            .from("shop_photos")
            .select("storage_path")
            .in("storage_path", lote);
          if (erroGaleria) {
            falhas += lote.length;
            logger.warn("[faxina-fotos] reconferência da galeria falhou; lote pulado", {
              erro: resumoDoErro(erroGaleria),
            });
            continue;
          }
          const usados = new Set<string>();
          for (const s of (emUso ?? []) as Array<{
            logo_url: string | null;
            cover_url: string | null;
          }>) {
            if (s.logo_url) usados.add(s.logo_url);
            if (s.cover_url) usados.add(s.cover_url);
          }
          for (const g of (naGaleria ?? []) as Array<{ storage_path: string | null }>) {
            if (g.storage_path) usados.add(g.storage_path);
          }
          const apagar = lote.filter((n) => !usados.has(n));
          if (!apagar.length) continue;
          const { error: erroRemover } = await supabaseAdmin.storage
            .from("shop-assets")
            .remove(apagar);
          if (erroRemover) {
            falhas += apagar.length;
            logger.warn("[faxina-fotos] falha ao apagar lote", { erro: resumoDoErro(erroRemover) });
          } else {
            apagados += apagar.length;
          }
        }

        const ok = falhas === 0;
        logger.info("[faxina-fotos] concluída", {
          candidatos: candidatos.length,
          apagados,
          falhas,
        });
        return Response.json({ ok, apagados, falhas }, { status: ok ? 200 : 503 });
      }),
    },
  },
});
