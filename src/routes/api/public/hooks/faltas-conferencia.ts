import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/logger";

/**
 * Conferência na Stripe das faltas presas em cobrança ('pending'), chamada pelo
 * pg_cron com o segredo do Vault. Nunca cobra: só lê a Stripe e resolve a
 * falta para 'paid' (com a receita) ou 'failed'. Ver
 * src/lib/cobranca-falta/conferencia.server.ts.
 */
export const Route = createFileRoute("/api/public/hooks/faltas-conferencia")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const segredo = request.headers.get("x-cron-secret") || "";
        const esperado = process.env.CRON_SECRET || "";
        // compara os resumos SHA-256 (tamanho fixo): o tempo não depende do
        // tamanho nem do conteúdo do que veio no cabeçalho
        const { createHash, timingSafeEqual } = await import("crypto");
        const resumo = (v: string) => createHash("sha256").update(v).digest();
        const confere = timingSafeEqual(resumo(segredo), resumo(esperado));
        // segredo fraco no app (menos de 32 caracteres) = rota fechada (achado
        // do Codex): o mesmo mínimo que a trava de deploy exige no Vault
        if (esperado.length < 32) {
          logger.error("[faltas-conferencia] CRON_SECRET do app ausente ou curto: rota fechada");
          return new Response("Unauthorized", { status: 401 });
        }
        if (!confere) {
          return new Response("Unauthorized", { status: 401 });
        }

        const { stripeDoDeploy } = await import("@/lib/revenue-charges.functions");
        const s = await stripeDoDeploy();
        // contrato do cron: falha da rotina (inclusive configuração) = 500
        if (!s.ok) return Response.json({ ok: false, motivo: s.error }, { status: 500 });
        try {
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const { conferirFaltasPendentes } =
            await import("@/lib/cobranca-falta/conferencia.server");
          const r = await conferirFaltasPendentes({ admin: supabaseAdmin, stripe: s.stripe });
          const contagem: Record<string, number> = {};
          for (const item of r.resultados) {
            contagem[item.desfecho] = (contagem[item.desfecho] ?? 0) + 1;
          }
          // erro em alguma falta (ou receita ainda por lançar) não passa por
          // sucesso: o monitoramento por código HTTP tem de ver
          // 500 = a ROTINA falhou (erro de execução ou receita sem lançar);
          // conferência manual é desfecho de negócio: 200 com alerta
          const falhou =
            !!r.erroNaLista ||
            !!r.rodadaIncompleta ||
            !!contagem.erro ||
            r.receitas.pendentes > 0 ||
            r.liberadas.erros > 0;
          // cobrança tardia achada numa falta liberada (reaberta agora, ainda
          // sem conferir) também é dinheiro novo para alguém ver
          const alerta =
            (contagem.conferencia_manual ?? 0) +
            r.receitas.revisao +
            r.liberadas.reabertas +
            r.liberadas.semVinculo +
            (r.pagasEmRevisao ?? 0);
          const ok = !falhou && alerta === 0;
          return Response.json(
            {
              ok,
              alerta,
              conferidas: r.conferidas,
              ...contagem,
              receitas: r.receitas,
              liberadas: r.liberadas,
            },
            // 500 = a rotina falhou; 409 = caso NOVO de dinheiro para gente
            // (cobrança dupla, vínculo não provado, receita divergente): o
            // monitoramento por código HTTP tem de ver. O alerta se repete a cada
            // rodada enquanto o dinheiro não se resolve.
            { status: falhou ? 500 : alerta > 0 ? 409 : 200 },
          );
        } catch (e) {
          logger.error("[faltas-conferencia] falhou", { erro: (e as Error).message });
          return Response.json({ ok: false }, { status: 500 });
        }
      },
    },
  },
});
