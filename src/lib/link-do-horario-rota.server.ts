/**
 * POST /api/public/horario: a única porta da página do link. Toda ação é POST
 * depois de um toque (robô de prévia não age). Limite de frequência por IP
 * (embaralhado) e por token. Token errado, vencido, usado ou de horário
 * encerrado: a mesma resposta.
 *
 * Não se confere o cabeçalho Origin: não há cookie nem sessão a proteger (a
 * única credencial é o código, que vem no corpo) e atrás do proxy o endereço do
 * pedido nem sempre é o público — a conferência derrubaria a página inteira.
 */
import { createHmac } from "node:crypto";
import { z } from "zod";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { lerCorpoAte } from "@/lib/corpo-limitado";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { hashDoToken } from "@/lib/link-do-horario.server";
import type { HorarioDoLink, RespostaDoLink } from "@/lib/link-do-horario";
import { logger } from "@/lib/logger";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit.server";

const Pedido = z.object({
  acao: z.enum(["ver", "confirmar", "cancelar"]),
  token: z.string().regex(/^[A-Za-z0-9_-]{20,100}$/),
});

function responder(corpo: RespostaDoLink, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
    },
  });
}

const invalido = () => responder({ situacao: "invalido" }, 404);

/** Sem o IP cru na tabela do limite: embaralhado com um segredo do servidor. */
function quemPede(request: Request): string {
  const segredo =
    lerAmbiente("SUPABASE_SERVICE_ROLE_KEY") || lerAmbiente("SB_SERVICE_ROLE_KEY") || "";
  return createHmac("sha256", segredo).update(getClientIp(request)).digest("hex").slice(0, 32);
}

async function ver(hash: string): Promise<HorarioDoLink | null> {
  const { data, error } = await supabaseAdmin.rpc("brizu_horario_pelo_link", { _hash: hash });
  if (error) throw new Error(error.message);
  return (data as HorarioDoLink | null) ?? null;
}

export async function responderPeloLink(request: Request): Promise<Response> {
  let pedido: z.infer<typeof Pedido>;
  try {
    const texto = await lerCorpoAte(request, 512);
    if (texto === null) return invalido();
    pedido = Pedido.parse(JSON.parse(texto));
  } catch {
    return invalido();
  }

  try {
    const porIp = await checkRateLimit(`horario:ip:${quemPede(request)}`, 60, 3600);
    if (!porIp.allowed) return responder({ situacao: "espere" }, 429);
    const hash = hashDoToken(pedido.token);
    const porToken = await checkRateLimit(`horario:token:${hash}`, 30, 3600);
    if (!porToken.allowed) return responder({ situacao: "espere" }, 429);

    if (pedido.acao === "cancelar") {
      const { data, error } = await supabaseAdmin.rpc("brizu_link_cancelar", { _hash: hash });
      if (error) throw new Error(error.message);
      if (data === "cancelado") return responder({ situacao: "cancelado" });
      if (data === "invalido") return invalido();
      return responder({ situacao: "recusado", motivo: data as never }, 409);
    }
    if (pedido.acao === "confirmar") {
      const { error } = await supabaseAdmin.rpc("brizu_link_confirmar_presenca", { _hash: hash });
      if (error) throw new Error(error.message);
    }
    const horario = await ver(hash);
    return horario ? responder({ situacao: "ok", horario }) : invalido();
  } catch (e) {
    // nunca o token nem o hash no registro
    logger.error("[horario] falha ao atender o link", {
      acao: pedido.acao,
      erro: e instanceof Error ? e.message : String(e),
    });
    return new Response(null, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
