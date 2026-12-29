// Pacotes — compra e consumo de sessões
import { AVISO_CONTA_SO_LEITURA } from "@/lib/comum/mensagem-de-erro";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/infra/logger";
import {
  FORMAS_DE_PAGAMENTO_DO_PACOTE,
  type FormaDePagamentoDoPacote,
} from "@/lib/financeiro/metodo-pagamento";
import type { MeuPacote } from "@/lib/cliente/meus-pacotes";

export type PacoteDoCatalogo = {
  id: string;
  name: string;
  price_cents: number;
  validity_days: number | null;
  total_sessions: number;
  service_ids: string[];
  /** quem pediu pode vender este: está no catálogo e, para a recepção, tem preço */
  a_venda: boolean;
};
export type VendaDePacotes = {
  recepcao_vende: boolean;
  pode_mudar: boolean;
  pode_vender: boolean;
  preco_livre: boolean;
  pacotes: PacoteDoCatalogo[];
};

/** O catálogo e o que quem está na tela pode fazer (brizu_venda_de_pacotes, migração 20261124003475). */
export const lerVendaDePacotes = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<VendaDePacotes> => {
    const { data: venda, error } = await context.supabase.rpc("brizu_venda_de_pacotes", {
      _shop_id: data.shopId,
    });
    if (error) throw error;
    return venda as unknown as VendaDePacotes;
  });

/** Só a dona e a sócia. */
export const definirRecepcaoVendePacote = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; ligada: boolean }) =>
    z.object({ shopId: z.string().uuid(), ligada: z.boolean() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("brizu_definir_recepcao_vende_pacote", {
      _shop_id: data.shopId,
      _ligada: data.ligada,
    });
    if (error) {
      throw new Error(
        error.message.includes("shop_read_only")
          ? AVISO_CONTA_SO_LEITURA
          : "Não foi possível mudar quem vende pacotes. Tente de novo.",
      );
    }
    return { ok: true as const };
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
        "id, shop_id, client_id, package_id, total_sessions, sessions_used, purchased_at, expires_at, status, price_paid_cents, clients(name)",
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
    (d: {
      shopId: string;
      clientId: string;
      packageId: string;
      paymentMethod?: FormaDePagamentoDoPacote;
      formas?: Partial<Record<FormaDePagamentoDoPacote, number>>;
      pedidoId: string;
      pricePaidCents?: number;
    }) =>
      z
        .object({
          shopId: z.string().uuid(),
          clientId: z.string().uuid(),
          packageId: z.string().uuid(),
          // uma forma, ou várias com o valor de cada uma; a soma quem confere é o banco (20261124003494)
          paymentMethod: z.enum(FORMAS_DE_PAGAMENTO_DO_PACOTE).optional(),
          formas: z
            .partialRecord(z.enum(FORMAS_DE_PAGAMENTO_DO_PACOTE), z.number().int().positive())
            .optional(),
          pedidoId: z.string().uuid(),
          pricePaidCents: z.number().int().min(0).optional(),
        })
        .refine((v) => (v.paymentMethod === undefined) !== (v.formas === undefined), {
          message: "Informe uma forma de pagamento, ou o valor de cada uma.",
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    /*
     * A venda e a receita numa transação só (brizu_vender_pacote, migração
     * 20261124003157): a gestão vende e, com a chave ligada, a recepção pelo
     * preço do catálogo (20261124003475); a receita leva a forma de pagamento,
     * quem vendeu e o dia da loja, e o mesmo pedidoId não vende duas vezes.
     */
    const { data: rows, error } = await context.supabase.rpc("brizu_vender_pacote", {
      _shop_id: data.shopId,
      _client_id: data.clientId,
      _package_id: data.packageId,
      // o tipo gerado não admite nulo, e o banco pede nulo quando a venda vem dividida
      _payment_method: (data.paymentMethod ?? null) as string,
      ...(data.formas ? { _formas: data.formas } : {}),
      _pedido_id: data.pedidoId,
      _price_paid_cents: data.pricePaidCents,
    });
    if (error) {
      if (error.code === "42501") throw new Error(mensagemDaVendaDePacote("forbidden"));
      logger.error("[pacotes] venda de pacote falhou", error, { shopId: data.shopId });
      throw new Error(mensagemDaVendaDePacote("internal_error"));
    }
    const r = Array.isArray(rows) ? rows[0] : rows;
    if (!r) throw new Error(mensagemDaVendaDePacote("internal_error"));
    // este pedido já virou venda, com outros dados: a tela mostra a lista em vez de vender de novo
    if (r.erro === "pedido_de_outra_venda") return { vendaAnteriorEntrou: true as const };
    if (!r.ok || !r.client_package_id) {
      throw new Error(mensagemDaVendaDePacote(r.erro ?? "internal_error"));
    }
    return {
      vendaAnteriorEntrou: false as const,
      id: r.client_package_id,
      jaVendido: r.ja_vendido,
      caixaLigado: r.caixa_ligado,
    };
  });

/** Texto para cada recusa da venda de pacote (brizu_vender_pacote). */
export function mensagemDaVendaDePacote(code: string): string {
  switch (code) {
    case "forbidden":
      return "Seu acesso não permite vender pacote.";
    case "recepcao_nao_vende":
      return "Neste estabelecimento, quem vende pacote é a gestão.";
    case "preco_so_da_gestao":
      return "O preço deste pacote mudou. Confira o valor novo e confirme de novo.";
    case "cortesia_so_da_gestao":
      return "Pacote sem preço é cortesia. Peça a quem é responsável.";
    case "read_only":
      return "O estabelecimento está em modo leitura (plano vencido): não dá para vender agora.";
    case "caixa_fechado":
      return "Para vender em dinheiro, abra o caixa primeiro.";
    case "pacote_indisponivel":
      return "Esse pacote não está mais à venda.";
    case "cliente_nao_encontrado":
      return "Cliente não encontrado neste estabelecimento.";
    case "forma_de_pagamento_invalida":
      return "Escolha a forma de pagamento.";
    case "formas_nao_somam":
      return "As formas de pagamento não somam o valor da venda. Confira os valores.";
    case "preco_invalido":
      return "O valor da venda não pode ser negativo.";
    case "pedido_obrigatorio":
      return "Não deu para confirmar a venda. Feche e abra a venda de novo.";
    default:
      return "Não deu para vender o pacote agora. Tente de novo.";
  }
}

/** Quem pode ter atendido e os serviços ativos, para a baixa de uma sessão sem agendamento. */
export const listSessionOptions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const [profissionais, servicos] = await Promise.all(
      (["professionals", "services"] as const).map((tabela) =>
        context.supabase
          .from(tabela)
          .select("id, name")
          .eq("shop_id", data.shopId)
          .eq("active", true)
          .order("name", { ascending: true }),
      ),
    );
    if (profissionais!.error) throw profissionais!.error;
    if (servicos!.error) throw servicos!.error;
    return { profissionais: profissionais!.data, servicos: servicos!.data };
  });

export const consumePackageSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      clientPackageId: string;
      pedidoId: string;
      /** sem profissional, a sessão é usada e não gera comissão */
      atendimento: { professionalId: string; serviceId: string } | null;
    }) =>
      z
        .object({
          clientPackageId: z.string().uuid(),
          pedidoId: z.string().uuid(),
          atendimento: z
            .object({ professionalId: z.string().uuid(), serviceId: z.string().uuid() })
            .nullable(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    /*
     * Baixa de 1 sessão sem agendamento (Pacotes vendidos), pela brizu_usar_sessao_do_pacote
     * (migração 20261124003183). Quem pode (dona, administração, gerência, recepção) e se a loja
     * pode escrever, quem decide é o banco. O mesmo pedidoId não gasta duas sessões.
     */
    const { data: rows, error } = await context.supabase.rpc("brizu_usar_sessao_do_pacote", {
      _client_package_id: data.clientPackageId,
      _pedido_id: data.pedidoId,
      _professional_id: data.atendimento?.professionalId,
      _service_id: data.atendimento?.serviceId,
    });
    if (error) {
      if (error.code === "42501") throw new Error(mensagemDaBaixaDePacote("forbidden"));
      throw new Error(mensagemDaBaixaDePacote("internal_error"));
    }
    const r = Array.isArray(rows) ? rows[0] : rows;
    if (!r) throw new Error(mensagemDaBaixaDePacote("internal_error"));
    if (!r.ok) throw new Error(mensagemDaBaixaDePacote(r.error ?? "internal_error"));
    return { sessionsLeft: r.sessions_left, jaUsada: r.ja_usada };
  });

/** Texto para cada recusa da baixa manual de sessão (brizu_usar_sessao_do_pacote). */
export function mensagemDaBaixaDePacote(code: string): string {
  switch (code) {
    case "forbidden":
      return "Só a dona, a gerência ou a recepção pode dar baixa em sessão de pacote.";
    case "read_only":
      return AVISO_CONTA_SO_LEITURA;
    case "not_found":
      return "Pacote não encontrado.";
    case "not_active":
      return "Este pacote não está ativo.";
    case "expired":
      return "Este pacote venceu.";
    case "depleted":
      return "Este pacote não tem mais sessões.";
    case "profissional_invalido":
      return "Esse profissional não está mais ativo. Atualize a página e escolha de novo.";
    case "servico_invalido":
      return "Escolha um serviço que o pacote cobre.";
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
      // já cancelado (à mão ou por uma devolução): a segunda chamada não acha linha, e é recusada
      .neq("status", "canceled")
      .select("id");
    if (error) throw error;
    if (!gravados || gravados.length === 0) {
      throw new Error(
        "Não foi possível cancelar: o pacote já estava cancelado, não foi encontrado ou só a gestão do estabelecimento pode cancelar.",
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
