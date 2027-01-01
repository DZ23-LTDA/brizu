/**
 * Baixar o XML ou o PDF de uma nota fiscal (R66, migração 20261124003603).
 *
 *   POST /api/notas/:notaId/arquivo   { tipo: "xml" | "pdf" }
 *
 * Quem pode, o limite por hora e o registro do download são do banco, com a sessão de quem pediu (nunca a chave de
 * serviço: com ela o banco não saberia que a sessão é do suporte). Sai sempre como anexo, depois de conferido o começo do
 * arquivo: o conteúdo veio do emissor e nunca é aberto na página.
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, badRequest, requireApiAuth, withApiError } from "@/lib/conta/auth-api.server";
import { xmlEhDeNota } from "@/lib/fiscal/motor-brizu-nota.server";
import { logger } from "@/lib/infra/logger";

const pedido = z.object({ notaId: z.string().uuid(), tipo: z.enum(["xml", "pdf"]) });

const RECUSAS: Record<string, [status: number, codigo: string]> = {
  sem_arquivo: [409, "SEM_ARQUIVO"],
  limite: [429, "MUITOS_DOWNLOADS"],
};

const TIPO = { xml: "application/xml; charset=utf-8", pdf: "application/pdf" };

type Resposta =
  | { ok: true; conteudo: string; numero: string | null; de_teste: boolean }
  | { ok: false; porque: string };

export const Route = createFileRoute("/api/notas/$notaId/arquivo")({
  server: {
    handlers: {
      POST: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        const corpo = (await request.json().catch(() => null)) as { tipo?: unknown } | null;
        const lido = pedido.safeParse({ notaId: params.notaId, tipo: corpo?.tipo });
        if (!lido.success) throw badRequest("invalid_body");
        const { notaId, tipo } = lido.data;

        const { data, error } = await ctx.supabase.rpc("brizu_nota_baixar", {
          _nota_id: notaId,
          _tipo: tipo,
        });
        if (error) {
          logger.error("[nota-fiscal] download não concluído", { codigo: error.code });
          throw new ApiError(503, "INDISPONIVEL");
        }
        const r = data as unknown as Resposta;
        if (!r.ok) {
          const [status, codigo] = RECUSAS[r.porque] ?? [404, "NOT_FOUND"];
          throw new ApiError(status, codigo);
        }

        const bytes = Buffer.from(r.conteudo, tipo === "pdf" ? "base64" : "utf8");
        const confere =
          tipo === "pdf" ? bytes.subarray(0, 5).toString() === "%PDF-" : xmlEhDeNota(r.conteudo);
        if (!confere) {
          logger.error("[nota-fiscal] arquivo guardado não é do tipo pedido", { notaId, tipo });
          throw new ApiError(500, "ARQUIVO_INVALIDO");
        }
        const nome = [
          "nota",
          r.numero && /^\d{1,15}$/.test(r.numero) ? r.numero : notaId.slice(0, 8),
          ...(r.de_teste ? ["teste-sem-valor-fiscal"] : []),
        ].join("-");
        return new Response(new Uint8Array(bytes), {
          headers: {
            "Content-Type": TIPO[tipo],
            "Content-Disposition": `attachment; filename="${nome}.${tipo}"`,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, no-store",
          },
        });
      }),
    },
  },
});
