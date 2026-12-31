/**
 * Pedidos de /reivindicar/<slug> que a plataforma confere (20261124003632). Só super_admin com o segundo fator; o banco
 * confere o papel de novo, e a concessão da posse e a auditoria saem na mesma transação.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/infra/logger";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";
import { origemDoPedido } from "@/lib/plataforma/origem-do-pedido.server";

export const METODOS_DE_CONFERENCIA = [
  "telefone_do_estabelecimento",
  "documento",
  "visita",
  "outro",
] as const;

export type PedidoDeReivindicacao = {
  id: string;
  criado_em: string;
  mensagem: string | null;
  ramos: string[] | null;
  email: string | null;
  email_confirmado: boolean;
  nome: string;
  slug: string;
  cidade: string | null;
  uf: string | null;
  telefone: string | null;
};

export const listarPedidosDeReivindicacao = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.rpc("brizu_plataforma_pedidos_de_reivindicacao", {
      _ator: context.userId,
    });
    if (error) {
      logger.error("reivindicacoes.listar", error);
      throw new Error("pedidos_indisponiveis");
    }
    return (data ?? []) as unknown as PedidoDeReivindicacao[];
  });

export const decidirPedidoDeReivindicacao = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((value: unknown) =>
    z
      .object({
        pedidoId: z.string().uuid(),
        decisao: z.enum(["aprovar", "recusar"]),
        metodo: z.enum(METODOS_DE_CONFERENCIA).optional(),
        motivo: z.string().trim().min(1).max(1000),
      })
      .refine((d) => d.decisao === "recusar" || d.metodo, { message: "metodo_obrigatorio" })
      .parse(value),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { ip, navegador } = origemDoPedido();
    const { data: linhas, error } = await supabaseAdmin.rpc(
      "brizu_plataforma_decidir_reivindicacao",
      {
        _ator: context.userId,
        _pedido: data.pedidoId,
        _decisao: data.decisao,
        _metodo: data.metodo ?? "",
        _motivo: data.motivo,
        _ator_email: (context.claims as { email?: string }).email,
        _ip: ip ?? undefined,
        _navegador: navegador ?? undefined,
      },
    );
    const resultado = (linhas as Array<{ resultado: string }> | null)?.[0]?.resultado;
    if (error || !resultado) {
      logger.error("reivindicacoes.decidir", error ?? "sem_resposta");
      throw new Error("decisao_nao_gravada");
    }
    return { resultado };
  });
