/**
 * POST /api/internal/whatsapp/prova-de-posse — prova de posse em lote dos números da Meta (B2).
 *
 * Passo do roteiro de deploy (item 1.36), logo depois da migração 20261124003122: prova, com o token de
 * cada loja, as linhas de WhatsApp que ficaram "a confirmar". Reexecutável; um lote por chamada, e o
 * operador segue o cursor `proximo` até ele voltar null (ver prova-em-lote-meta.server.ts).
 *
 * Quem chama: só o serviço (Authorization: Bearer <chave service_role>) ou a dona da plataforma
 * (sessão super_admin com segundo fator). Dona ou equipe de loja, cliente e anônimo recebem 401/403.
 *
 * Corpo (opcional): { "depois": "<cursor>", "limite": 1..25 }.
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import {
  apiOk,
  assertPlatformAdmin,
  badRequest,
  requireApiAuth,
  withApiError,
} from "@/lib/conta/auth-api.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";

const corpoSchema = z
  .object({
    depois: z.string().uuid().nullable().optional(),
    limite: z.number().int().min(1).max(25).optional(),
  })
  .strict();

export const Route = createFileRoute("/api/internal/whatsapp/prova-de-posse")({
  server: {
    handlers: {
      POST: withApiError(async ({ request }) => {
        // o serviço: a chave service_role (qualquer um dos dois nomes do ambiente), comparada em tempo
        // constante e sem revelar o tamanho
        const opcoes = { ocultarTamanho: true };
        const peloServico =
          conferirSegredoDoPedido(
            request,
            "authorization",
            lerAmbiente("SUPABASE_SERVICE_ROLE_KEY"),
            opcoes,
          ) === "ok" ||
          conferirSegredoDoPedido(
            request,
            "authorization",
            lerAmbiente("SB_SERVICE_ROLE_KEY"),
            opcoes,
          ) === "ok";
        let executadoPor: string | null = null;
        if (!peloServico) {
          // senão, só a dona da plataforma (super_admin com aal2); qualquer outro para aqui
          const ctx = await requireApiAuth(request);
          await assertPlatformAdmin(ctx);
          executadoPor = ctx.userId;
        }

        const bruto = await request.text();
        let json: unknown = {};
        if (bruto.trim()) {
          try {
            json = JSON.parse(bruto);
          } catch {
            throw badRequest("corpo_invalido");
          }
        }
        const corpo = corpoSchema.safeParse(json);
        if (!corpo.success) throw badRequest("corpo_invalido");

        const { provarPosseEmLote } = await import("@/lib/atendimento/prova-em-lote-meta.server");
        const relatorio = await provarPosseEmLote({
          executadoPor,
          depois: corpo.data.depois ?? null,
          limite: corpo.data.limite,
        });
        return apiOk(relatorio);
      }),
    },
  },
});
