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
import { pseudonimo } from "@/lib/seguranca/assinatura.server";
import { z } from "zod";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { computeShopAvailability, opcoesDaRemarcacao } from "@/lib/availability.server";
import { NOTA_DE_DEPENDENCIA } from "@/lib/disponibilidade-estado";
import { lerCorpoAte } from "@/lib/infra/corpo-limitado";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { hashDoToken } from "@/lib/link-do-horario.server";
import type { HorarioDoLink, HorarioLivre, RespostaDoLink } from "@/lib/link-do-horario";
import { logger } from "@/lib/infra/logger";
import { checkRateLimit, getClientIp } from "@/lib/infra/rate-limit.server";

const token = z.string().regex(/^[A-Za-z0-9_-]{20,100}$/);
const Pedido = z.discriminatedUnion("acao", [
  z.object({ acao: z.enum(["ver", "confirmar", "cancelar"]), token }),
  z.object({
    acao: z.literal("horarios"),
    token,
    dia: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  }),
  z.object({ acao: z.literal("remarcar"), token, inicio: z.string().datetime({ offset: true }) }),
]);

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
  return pseudonimo(segredo, getClientIp(request));
}

async function ver(hash: string): Promise<HorarioDoLink | null> {
  const { data, error } = await supabaseAdmin.rpc("brizu_horario_pelo_link", { _hash: hash });
  if (error) throw new Error(error.message);
  return (data as HorarioDoLink | null) ?? null;
}

/** Horários livres para este link, pela mesma regra da remarcação do app. */
async function horariosLivres(hash: string, dia: string): Promise<HorarioLivre[] | null> {
  const { data, error } = await supabaseAdmin.rpc("brizu_link_para_horarios", { _hash: hash });
  if (error) throw new Error(error.message);
  if (!data) return null;
  const apt = data as Parameters<typeof opcoesDaRemarcacao>[0];
  const opcoes = opcoesDaRemarcacao(apt, dia, "");
  if (!opcoes) return [];
  // sem conta: nenhuma reserva é "a própria" (o banco recusa qualquer uma)
  const livres = await computeShopAvailability({ ...opcoes, ignorarTravasDe: null });
  // não ler a agenda não é "sem horário": cai na resposta de falha da rota
  if (livres.notes.includes(NOTA_DE_DEPENDENCIA)) throw new Error(NOTA_DE_DEPENDENCIA);
  return livres.slots.map((s) => ({ inicio: s.starts_at, rotulo: s.label }));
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
    const porIp = await checkRateLimit(`horario:ip:${quemPede(request)}`, 120, 3600);
    if (!porIp.allowed) return responder({ situacao: "espere" }, 429);
    const hash = hashDoToken(pedido.token);
    // folhear os dias não gasta o limite das ações
    const porToken = await checkRateLimit(
      `horario:${pedido.acao === "horarios" ? "dias" : "token"}:${hash}`,
      pedido.acao === "horarios" ? 60 : 30,
      3600,
    );
    if (!porToken.allowed) return responder({ situacao: "espere" }, 429);

    if (pedido.acao === "cancelar") {
      const { data, error } = await supabaseAdmin.rpc("brizu_link_cancelar", { _hash: hash });
      if (error) throw new Error(error.message);
      if (data === "cancelado") return responder({ situacao: "cancelado" });
      if (data === "invalido") return invalido();
      return responder({ situacao: "recusado", motivo: String(data) }, 409);
    }
    if (pedido.acao === "confirmar") {
      const { error } = await supabaseAdmin.rpc("brizu_link_confirmar_presenca", { _hash: hash });
      if (error) throw new Error(error.message);
    }
    if (pedido.acao === "horarios") {
      const horarios = await horariosLivres(hash, pedido.dia);
      // sem poder remarcar (ou link morto): cai na leitura, que diz o motivo
      if (horarios) return responder({ situacao: "horarios", horarios });
    }
    if (pedido.acao === "remarcar") {
      const { data, error } = await supabaseAdmin.rpc("brizu_link_remarcar", {
        _hash: hash,
        _starts_at: pedido.inicio,
      });
      // impasse de travas (40P01): nada foi gravado, tocar de novo resolve
      if (error?.code === "40P01") {
        return responder({ situacao: "recusado", motivo: "try_again" }, 409);
      }
      if (error) throw new Error(error.message);
      if (data === "invalido") return invalido();
      if (data !== "remarcado") {
        return responder({ situacao: "recusado", motivo: String(data) }, 409);
      }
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
