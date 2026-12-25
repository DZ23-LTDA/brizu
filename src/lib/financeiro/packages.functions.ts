// Pacotes — compra e consumo de sessões
import { lerFusoDaLoja } from "@/lib/loja/fuso-da-loja.server";
import { hojeNaLoja } from "@/lib/shop-clock";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/infra/logger";
import type { MeuPacote } from "@/lib/cliente/meus-pacotes";

export const listShopPackages = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase
      .from("service_packages")
      .select(
        "id, name, description, price_cents, validity_days, total_sessions, service_ids, active",
      )
      .eq("shop_id", data.shopId)
      .eq("active", true)
      .order("name", { ascending: true });
    if (error) throw error;
    return rows ?? [];
  });

export const listClientPackages = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; clientId?: string; onlyActive?: boolean }) =>
    z
      .object({
        shopId: z.string().uuid(),
        clientId: z.string().uuid().optional(),
        onlyActive: z.boolean().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    let q = context.supabase
      .from("client_packages")
      .select(
        "id, shop_id, client_id, package_id, total_sessions, sessions_used, purchased_at, expires_at, status, price_paid_cents, service_packages(name, service_ids), clients(name)",
      )
      .eq("shop_id", data.shopId)
      .order("purchased_at", { ascending: false });
    if (data.clientId) q = q.eq("client_id", data.clientId);
    if (data.onlyActive) q = q.eq("status", "active");
    const { data: rows, error } = await q;
    if (error) throw error;
    return rows ?? [];
  });

// Lista pacotes ativos de um cliente que cobrem um serviço específico
export const listClientPackagesForService = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; clientId: string; serviceId: string }) =>
    z
      .object({
        shopId: z.string().uuid(),
        clientId: z.string().uuid(),
        serviceId: z.string().uuid(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase
      .from("client_packages")
      .select(
        "id, total_sessions, sessions_used, expires_at, status, service_packages!inner(name, service_ids)",
      )
      .eq("shop_id", data.shopId)
      .eq("client_id", data.clientId)
      .eq("status", "active");
    if (error) throw error;
    return (rows ?? []).filter((r) => {
      const ids = (r.service_packages as { service_ids?: string[] } | null)?.service_ids ?? [];
      return ids.length === 0 || ids.includes(data.serviceId);
    });
  });

export const purchaseClientPackage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: { shopId: string; clientId: string; packageId: string; pricePaidCents?: number }) =>
      z
        .object({
          shopId: z.string().uuid(),
          clientId: z.string().uuid(),
          packageId: z.string().uuid(),
          pricePaidCents: z.number().int().min(0).optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: pkg, error: pkgErr } = await context.supabase
      .from("service_packages")
      .select("id, name, price_cents, validity_days, total_sessions, active, shop_id")
      .eq("id", data.packageId)
      .maybeSingle();
    if (pkgErr) throw pkgErr;
    if (!pkg || !pkg.active) throw new Error("Pacote indisponível");
    if (pkg.shop_id !== data.shopId) throw new Error("Pacote de outra empresa");

    // lido ANTES de criar a venda: o lançamento entra no dia da loja, e sem o relógio dela nada é vendido
    const fuso = await lerFusoDaLoja(context.supabase, data.shopId).catch((e: unknown) => {
      logger.error("[packages] relógio da loja não lido; venda não criada", e, {
        shopId: data.shopId,
      });
      throw new Error("Não foi possível concluir a venda agora. Tente de novo.");
    });
    const price = data.pricePaidCents ?? pkg.price_cents;
    const expires_at = pkg.validity_days
      ? new Date(Date.now() + pkg.validity_days * 24 * 60 * 60 * 1000).toISOString()
      : null;

    const { data: ins, error: insErr } = await context.supabase
      .from("client_packages")
      .insert({
        shop_id: data.shopId,
        client_id: data.clientId,
        package_id: pkg.id,
        total_sessions: pkg.total_sessions,
        price_paid_cents: price,
        expires_at,
      })
      .select("id")
      .single();
    if (insErr) throw insErr;

    // Lança receita no financeiro (best-effort)
    try {
      let { data: cat } = await context.supabase
        .from("finance_categories")
        .select("id")
        .eq("shop_id", data.shopId)
        .eq("kind", "income")
        .ilike("name", "pacotes")
        .maybeSingle();
      if (!cat) {
        const { data: created } = await context.supabase
          .from("finance_categories")
          .insert({ shop_id: data.shopId, name: "Pacotes", kind: "income", color: "#6366f1" })
          .select("id")
          .single();
        cat = created;
      }
      if (cat) {
        const { error: feErr } = await context.supabase.from("finance_entries").insert({
          shop_id: data.shopId,
          category_id: cat.id,
          kind: "income",
          amount_cents: price,
          description: `Venda de pacote: ${pkg.name}`,
          entry_date: hojeNaLoja(new Date(), fuso),
        });
        // Não bloqueia a venda de propósito — mas receita vendida e não lançada
        // é caixa que não bate, e isso não pode desaparecer sem registro.
        if (feErr) {
          logger.error("[packages] venda de pacote NÃO lançada no razão", feErr, {
            shopId: data.shopId,
            amountCents: price,
          });
        }
      }
    } catch (e) {
      // não bloqueia a venda, mas registra: silêncio aqui já custou caro.
      logger.error("[packages] lançamento financeiro da venda falhou", e as Error, {
        shopId: data.shopId,
      });
    }

    return { id: ins.id };
  });

export const consumePackageSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { clientPackageId: string }) =>
    z.object({ clientPackageId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    /*
     * Baixa manual de 1 sessão (Pacotes vendidos). consume_package_session passou a
     * ter EXECUTE para a sessão (migração 20261124001970): só operadores da agenda
     * (dona, owner/admin/manager, recepção) e loja que pode escrever; quem decide é
     * o banco. Antes dava "permission denied" para todo mundo.
     */
    const { data: rows, error } = await context.supabase.rpc("consume_package_session", {
      _client_package_id: data.clientPackageId,
    });
    if (error) {
      if (error.code === "42501") throw new Error(mensagemDaBaixaDePacote("forbidden"));
      throw new Error(mensagemDaBaixaDePacote("internal_error"));
    }
    const r = Array.isArray(rows) ? rows[0] : rows;
    if (!r) throw new Error(mensagemDaBaixaDePacote("internal_error"));
    if (!r.ok) throw new Error(mensagemDaBaixaDePacote(r.error ?? "internal_error"));
    return { ok: true as const, sessionsLeft: r.sessions_left as number };
  });

/** Texto para cada recusa da baixa manual de sessão (consume_package_session). */
export function mensagemDaBaixaDePacote(code: string): string {
  switch (code) {
    case "forbidden":
      return "Só a dona, a gerência ou a recepção pode dar baixa em sessão de pacote.";
    case "read_only":
      return "A loja está em modo leitura (plano vencido): não dá para dar baixa agora.";
    case "not_found":
      return "Pacote não encontrado.";
    case "not_active":
      return "Este pacote não está ativo.";
    case "expired":
      return "Este pacote venceu.";
    case "depleted":
      return "Este pacote não tem mais sessões.";
    default:
      return "Não foi possível dar baixa na sessão.";
  }
}

export const cancelClientPackage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { clientPackageId: string }) =>
    z.object({ clientPackageId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    // Só a gestão cancela (política "ClientPkg: gestao cancela", migração 20261124003125). Sem
    // a política, a RLS não dá erro: o UPDATE só não acha a linha. Por isso a linha gravada
    // volta e é conferida, para nunca responder "Pacote cancelado" sem ter cancelado.
    const { data: gravados, error } = await context.supabase
      .from("client_packages")
      .update({ status: "canceled" })
      .eq("id", data.clientPackageId)
      .select("id");
    if (error) throw error;
    if (!gravados || gravados.length === 0) {
      throw new Error(
        "Não foi possível cancelar: o pacote não foi encontrado ou só a gestão da loja pode cancelar.",
      );
    }
    return { ok: true };
  });

// Para a aba do cliente (app/pacotes.tsx): os pacotes do usuário autenticado em
// todas as lojas, pela RPC só de leitura brizu_meus_pacotes (migração
// 20261124002720). Antes lia client_packages pela RLS, que só tem política para
// a equipe, e o cliente nunca via o pacote. O erro do banco fica no log; para a
// tela vai só uma frase.
export const listMyPackages = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<MeuPacote[]> => {
    const { data, error } = await context.supabase.rpc("brizu_meus_pacotes");
    if (error || !Array.isArray(data)) {
      logger.error("[pacotes] leitura dos pacotes do cliente falhou", {
        codigo: error?.code ?? null,
        motivo: error?.message ?? "resposta sem lista",
      });
      throw new Error("Não foi possível carregar seus pacotes agora. Tente de novo.");
    }
    return data.map((p) => ({ ...p, servicos: p.servicos ?? [] })) as MeuPacote[];
  });
