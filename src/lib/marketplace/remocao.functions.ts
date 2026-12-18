import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/infra/logger";
import { normalizarContato } from "@/lib/marketplace/indicacao";
import {
  esquemaDaRemocao,
  type EntradaDaRemocao,
  type RespostaDaRemocao,
} from "@/lib/marketplace/remocao";

/**
 * Chave do limite de envios SEM o IP: HMAC-SHA256 do IP com segredo do servidor
 * e o dia (a mesma forma da indicação de salão, com prefixo próprio).
 */
export async function chaveDoLimite(ip: string, agora: Date, segredo: string): Promise<string> {
  const { createHmac } = await import("node:crypto");
  const dia = agora.toISOString().slice(0, 10);
  const digest = createHmac("sha256", segredo).update(`${dia}|${ip}`).digest("hex");
  return `remocao-catalogo:${digest.slice(0, 32)}`;
}

/**
 * G4 (parte 3): qualquer pessoa pede a remoção de um estabelecimento NÃO
 * reivindicado (LGPD art. 18). A função do banco brizu_pedir_remocao_do_catalogo
 * (migração 20261124002200) tira o perfil da vitrine NA HORA, grava o pedido e
 * não duplica pedido do mesmo perfil. Limite de envios por chave pseudonimizada.
 */
export const pedirRemocaoDoCatalogo = createServerFn({ method: "POST" })
  .validator((d: EntradaDaRemocao) => esquemaDaRemocao.parse(d))
  .handler(async ({ data }): Promise<RespostaDaRemocao> => {
    const { getRequest } = await import("@tanstack/react-start/server");
    const { checkRateLimit, getClientIp } = await import("@/lib/infra/rate-limit.server");
    const segredo = lerAmbiente("OTP_HMAC_SECRET") || lerAmbiente("CRON_SECRET");
    if (!segredo) {
      logger.error("[remocao-catalogo] sem OTP_HMAC_SECRET/CRON_SECRET para o limite");
      return { ok: false, motivo: "falha" };
    }
    const rl = await checkRateLimit(
      await chaveDoLimite(getClientIp(getRequest()), new Date(), segredo),
      5,
      3600,
    );
    if (!rl.allowed) return { ok: false, motivo: "limite" };

    const contato = normalizarContato(data.contato);
    if (!contato.ok) return { ok: false, motivo: "contato_invalido" };
    if (contato.contato && !data.consentimento) return { ok: false, motivo: "sem_consentimento" };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: resultado, error } = await supabaseAdmin.rpc("brizu_pedir_remocao_do_catalogo", {
      _slug: data.slug,
      _motivo: data.motivo?.trim() || null,
      _contato: contato.contato,
      _consentimento: contato.contato ? data.consentimento : false,
    });
    if (error) {
      const msg = error.message ?? "";
      if (msg.includes("perfil_nao_encontrado")) return { ok: false, motivo: "nao_encontrado" };
      if (msg.includes("limite_global")) return { ok: false, motivo: "limite" };
      logger.error("[remocao-catalogo] não gravou", { code: error.code, msg });
      return { ok: false, motivo: "falha" };
    }
    // perfil já reivindicado: o banco só registra o pedido para a equipe
    const efeito = (resultado as { efeito?: string } | null)?.efeito;
    return { ok: true, efeito: efeito === "registrado" ? "registrado" : "removido" };
  });

/**
 * Perfil que a página /remover/$slug pode mostrar: só o pré-cadastro NÃO
 * reivindicado com esse slug. Filtra no banco (e não depois) para que um perfil
 * reivindicado com o mesmo slug nunca quebre a consulta nem tome o lugar dele.
 */
export const perfilParaRemocao = createServerFn({ method: "GET" })
  .validator((d: unknown) =>
    z
      .object({ slug: z.string().regex(/^[a-z0-9-]{1,160}$/) })
      .strict()
      .parse(d),
  )
  .handler(async ({ data }): Promise<{ slug: string; name: string } | null> => {
    const { supabase } = await import("@/integrations/supabase/client");
    const { data: linhas, error } = await supabase
      .from("barber_catalog_profiles_scoped")
      .select("slug,name")
      .eq("slug", data.slug)
      .eq("claim_state", "UNCLAIMED")
      .not("pre_registration_id", "is", null)
      .limit(1);
    if (error) throw new Error("catalog_profile_failed");
    const linha = linhas?.[0];
    return linha?.slug && linha.name
      ? { slug: String(linha.slug), name: String(linha.name) }
      : null;
  });

export type PedidoDeRemocao = {
  id: string;
  slug: string;
  cidade: string | null;
  uf: string | null;
  status: string;
  created_at: string;
  resolvido_em: string | null;
  tem_contato: boolean;
};

/** Pedidos por página na lista da plataforma. */
export const PEDIDOS_POR_PAGINA = 50;

const esquemaDaListaDaPlataforma = z
  .object({
    // aberto = sem resolvido_em (o CHECK do banco amarra isso aos status abertos)
    filtro: z.enum(["abertos", "resolvidos"]),
    // cursor da página seguinte: o último pedido já mostrado
    depoisDe: z
      .object({ criadoEm: z.string().datetime({ offset: true }), id: z.string().uuid() })
      .strict()
      .nullable(),
  })
  .strict();

export type PaginaDePedidosDeRemocao = {
  pedidos: PedidoDeRemocao[];
  /** null: não há mais pedidos neste filtro */
  proxima: { criadoEm: string; id: string } | null;
};

/** Valor entre aspas para o filtro or() do PostgREST (datas têm "." e ":"). */
function aspas(valor: string): string {
  return `"${valor.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/**
 * Lista dos pedidos de remoção para a plataforma (super_admin): status, cidade
 * e data, para acompanhar e resolver. Não traz o contato nem o motivo. Separa
 * abertos de resolvidos e pagina por cursor (created_at, id), mais recentes
 * primeiro: resolver um pedido no meio da leitura não pula nem repete linha.
 */
export const platformListarPedidosDeRemocao = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => esquemaDaListaDaPlataforma.parse(d))
  .handler(async ({ data: entrada, context }): Promise<PaginaDePedidosDeRemocao> => {
    const { assertSuperAdmin } = await import("@/lib/plataforma/platform-auth.server");
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let consulta = supabaseAdmin
      .from("catalog_removal_requests")
      // sem a coluna contato (minimização): a data do aceite existe se e só se
      // há contato (CHECK catalog_removal_requests_contato_com_consentimento)
      .select("id, slug, cidade, uf, status, created_at, resolvido_em, contato_consentido_em");
    consulta =
      entrada.filtro === "abertos"
        ? consulta.is("resolvido_em", null)
        : consulta.not("resolvido_em", "is", null);
    if (entrada.depoisDe) {
      const c = aspas(entrada.depoisDe.criadoEm);
      const i = aspas(entrada.depoisDe.id);
      consulta = consulta.or(`created_at.lt.${c},and(created_at.eq.${c},id.lt.${i})`);
    }
    const { data, error } = await consulta
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      // uma linha a mais só para saber se existe próxima página
      .limit(PEDIDOS_POR_PAGINA + 1);
    if (error) throw new Error("Não foi possível carregar os pedidos de remoção.");
    const linhas = data ?? [];
    const pagina = linhas.slice(0, PEDIDOS_POR_PAGINA);
    const ultima = pagina[pagina.length - 1];
    return {
      pedidos: pagina.map(paraPedido),
      proxima:
        linhas.length > PEDIDOS_POR_PAGINA && ultima
          ? { criadoEm: String(ultima.created_at), id: String(ultima.id) }
          : null,
    };
  });

function paraPedido(p: {
  id: unknown;
  slug: unknown;
  cidade: string | null;
  uf: string | null;
  status: unknown;
  created_at: unknown;
  resolvido_em: string | null;
  contato_consentido_em: string | null;
}): PedidoDeRemocao {
  return {
    id: String(p.id),
    slug: String(p.slug),
    cidade: p.cidade ?? null,
    uf: p.uf ?? null,
    status: String(p.status),
    created_at: String(p.created_at),
    resolvido_em: p.resolvido_em ?? null,
    tem_contato: p.contato_consentido_em != null,
  };
}

const MENSAGEM_DA_RESOLUCAO: Record<string, string> = {
  pedido_nao_encontrado: "Pedido não encontrado.",
  pedido_ja_resolvido: "Este pedido já foi resolvido.",
  motivo_obrigatorio: "Para restaurar, escreva o motivo (3 caracteres ou mais).",
  perfil_apagado: "O pré-cadastro deste pedido foi apagado: não há o que restaurar.",
  decisao_invalida: "Decisão inválida.",
};

/**
 * Resolve um pedido (super_admin): "manter" fecha o pedido com o perfil fora da
 * vitrine (ou arquiva o registro de perfil reivindicado); "restaurar" devolve o
 * perfil, também de um pedido mantido fora (motivo obrigatório). Quem decidiu,
 * quando e o motivo ficam no pedido e em platform_audit_log, gravados pela
 * função do banco na mesma transação (sem sucesso sem auditoria).
 */
export const platformResolverPedidoDeRemocao = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        decisao: z.enum(["manter", "restaurar"]),
        motivo: z.string().trim().max(500).nullable(),
      })
      .strict()
      .parse(d),
  )
  .handler(async ({ data, context }): Promise<{ status: string }> => {
    const { assertSuperAdmin } = await import("@/lib/plataforma/platform-auth.server");
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: status, error } = await supabaseAdmin.rpc("brizu_resolver_pedido_de_remocao", {
      _pedido: data.id,
      _decisao: data.decisao,
      _motivo: data.motivo || null,
      _ator: context.userId,
    });
    if (error) {
      const msg = error.message ?? "";
      const conhecida = Object.keys(MENSAGEM_DA_RESOLUCAO).find((k) => msg.includes(k));
      if (conhecida) throw new Error(MENSAGEM_DA_RESOLUCAO[conhecida]);
      if (msg.includes("catalog_visibility_check"))
        throw new Error("O perfil não pode voltar: a revisão do catálogo não o aprova mais.");
      logger.error("[remocao-catalogo] resolução falhou", { code: error.code, msg });
      throw new Error("Não foi possível resolver o pedido agora.");
    }
    // a auditoria (platform_audit_log) é gravada pela função, na mesma transação
    return { status: String(status) };
  });
