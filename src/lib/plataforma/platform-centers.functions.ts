import { createServerFn } from "@tanstack/react-start";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { z } from "zod";
import { logger } from "@/lib/infra/logger";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logPlatformAudit } from "@/lib/plataforma/platform-audit.server";
import { lido, todasAsContas } from "@/lib/plataforma/leitura.server";
import { filtroContemTexto } from "@/lib/comum/busca-segura";

import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";
import { devolverAoAr, tirarDoAr } from "@/lib/plataforma/fora-do-ar.server";

/* ============================================================
 * M2 — Barbershops Center: enriched listing
 * ============================================================ */
export const platformListShopsEnriched = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        search: z.string().optional(),
        plan: z.string().optional(),
        status: z.string().optional(),
        city: z.string().optional(),
        state: z.string().optional(),
      })
      .partial()
      .parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    let q = supabaseAdmin
      .from("shops")
      .select(
        "id,name,slug,cnpj,city,state,plan,plan_status,owner_id,marketplace_visible,suspensa_em,oculta_em,created_at,trial_ends_at,plan_cycle",
      )
      .order("created_at", { ascending: false })
      .limit(500);
    if (data.plan) q = q.eq("plan", data.plan);
    if (data.status) q = q.eq("plan_status", data.status);
    if (data.city) q = q.ilike("city", `%${data.city}%`);
    if (data.state) q = q.eq("state", data.state);
    // o texto não entra cru no .or() do PostgREST (F24): vírgula e parêntese
    // quebravam ou alteravam o filtro
    const filtroBusca = data.search
      ? filtroContemTexto(data.search, ["name", "slug", "cnpj"])
      : null;
    // buscou só com símbolos: nada sobra para procurar, então nenhum resultado
    // (nunca a lista inteira como se fosse o resultado da busca)
    if (data.search?.trim() && !filtroBusca) return { items: [] };
    if (filtroBusca) q = q.or(filtroBusca);

    const { data: shops, error } = await q;
    if (error) throw new Error(error.message);
    if (!shops?.length) return { items: [] };

    const ids = shops.map((s) => s.id);
    const ownerIds = Array.from(new Set(shops.map((s) => s.owner_id).filter(Boolean))) as string[];

    const [profs, clients, appts, revenue, owners] = await Promise.all([
      supabaseAdmin.from("professionals").select("shop_id").in("shop_id", ids).eq("active", true),
      supabaseAdmin.from("clients").select("shop_id").in("shop_id", ids),
      supabaseAdmin.from("appointments").select("shop_id").in("shop_id", ids),
      supabaseAdmin
        .from("finance_entries")
        .select("shop_id,amount_cents,kind")
        .in("shop_id", ids)
        .eq("kind", "income"),
      ownerIds.length ? todasAsContas(supabaseAdmin) : Promise.resolve([]),
    ]);
    const profissionais = lido(profs, "os profissionais");
    const clientes = lido(clients, "os clientes");
    const agendamentos = lido(appts, "os agendamentos");
    const receitas = lido(revenue, "os lançamentos");

    const count = (rows: ReadonlyArray<{ shop_id: string }>, sid: string) =>
      rows.filter((r) => r.shop_id === sid).length;
    const revSum = (sid: string) =>
      receitas
        .filter((r) => r.shop_id === sid)
        .reduce((s: number, r) => s + (r.amount_cents || 0), 0);

    const ownerMap = new Map(
      owners.map((u) => [u.id, { email: u.email, last_sign_in_at: u.last_sign_in_at }]),
    );

    return {
      items: shops.map((s) => ({
        ...s,
        owner_email: s.owner_id ? (ownerMap.get(s.owner_id)?.email ?? null) : null,
        owner_last_sign_in: s.owner_id ? (ownerMap.get(s.owner_id)?.last_sign_in_at ?? null) : null,
        professionals_count: count(profissionais, s.id),
        clients_count: count(clientes, s.id),
        appointments_count: count(agendamentos, s.id),
        revenue_cents: revSum(s.id),
      })),
    };
  });

/** Oculta da vitrine por decisão da plataforma, ou desfaz: a escolha da dona fica guardada e volta depois. */
export const platformToggleMarketplace = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .discriminatedUnion("visible", [
        z.object({ visible: z.literal(true), shop_id: z.string().uuid() }),
        z.object({
          visible: z.literal(false),
          shop_id: z.string().uuid(),
          reason: z.string().trim().min(3).max(500),
        }),
      ])
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    if (data.visible) await devolverAoAr(data.shop_id, "ocultacao");
    else await tirarDoAr(data.shop_id, "ocultacao", data.reason);
    await logPlatformAudit({
      action: data.visible ? "shop.marketplace_publish" : "shop.marketplace_hide",
      actor_id: context.userId,
      target_shop_id: data.shop_id,
      reason: data.visible ? null : data.reason,
    });
    return { ok: true };
  });

export const platformChangeShopOwner = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        shop_id: z.string().uuid(),
        new_owner_id: z.string().uuid(),
        reason: z.string().min(3),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { trocarDonaDaLoja } = await import("@/lib/plataforma/trocar-dona.server");
    const { anterior } = await trocarDonaDaLoja(supabaseAdmin, data.shop_id, data.new_owner_id);
    const registrado = await logPlatformAudit({
      action: "shop.change_owner",
      actor_id: context.userId,
      target_shop_id: data.shop_id,
      target_user_id: data.new_owner_id,
      reason: data.reason,
      metadata: { from: anterior },
    });
    return { ok: true, registrado };
  });

export const platformDeleteShop = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ shop_id: z.string().uuid(), reason: z.string().min(3) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const existente = await supabaseAdmin
      .from("shops")
      .select("name")
      .eq("id", data.shop_id)
      .maybeSingle();
    if (existente.error) {
      throw new Error("O estabelecimento NÃO foi excluído. Nada mudou. Tente de novo.");
    }
    if (!existente.data) {
      throw new Error(
        "Nenhum estabelecimento foi excluído: ele não existe mais. Atualize a lista.",
      );
    }
    // não tem volta: o registro vem ANTES, e sem ele nada é excluído
    const registro = {
      actor_id: context.userId,
      target_shop_id: data.shop_id,
      reason: data.reason,
      metadata: { nome: existente.data.name },
    };
    if (!(await logPlatformAudit({ action: "shop.delete", ...registro }))) {
      throw new Error(
        "O estabelecimento NÃO foi excluído: não foi possível registrar a exclusão na auditoria. Tente de novo.",
      );
    }
    const { data: excluida, error } = await supabaseAdmin
      .from("shops")
      .delete()
      .eq("id", data.shop_id)
      .select("id")
      .maybeSingle();
    if (error || !excluida) {
      const corrigido = await logPlatformAudit({ action: "shop.delete_failed", ...registro });
      const motivo =
        error?.code === "23503"
          ? "O estabelecimento NÃO foi excluído: há registros dele que precisam ser guardados. Use Suspender para tirar o acesso."
          : "O estabelecimento NÃO foi excluído. Nada mudou. Tente de novo.";
      throw new Error(
        corrigido
          ? motivo
          : `${motivo} Atenção: a auditoria ficou com uma exclusão que não aconteceu. Anote a data e o estabelecimento.`,
      );
    }
    return { ok: true };
  });

/* ============================================================
 * M13 — Customer Success
 * ============================================================ */
export const platformCustomerSuccess = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const now = new Date();
    const in7d = new Date(now.getTime() + 7 * 86400000).toISOString();
    const days30Ago = new Date(now.getTime() - 30 * 86400000).toISOString();

    const [shopsR, users, apptsR] = await Promise.all([
      supabaseAdmin
        .from("shops")
        .select("id,name,slug,plan,plan_status,owner_id,trial_ends_at,created_at"),
      todasAsContas(supabaseAdmin),
      supabaseAdmin.from("appointments").select("shop_id,created_at").gte("created_at", days30Ago),
    ]);

    const shops = lido(shopsR, "os estabelecimentos");
    const apptsByShop = new Map<string, number>();
    lido(apptsR, "os agendamentos").forEach((a) =>
      apptsByShop.set(a.shop_id, (apptsByShop.get(a.shop_id) ?? 0) + 1),
    );
    const userMap = new Map(users.map((u) => [u.id, u]));

    const trials = shops.filter(
      (s) => s.plan_status === "trialing" || (s.trial_ends_at && new Date(s.trial_ends_at) > now),
    );
    const overdue = shops.filter(
      (s) => s.plan_status === "past_due" || s.plan_status === "overdue",
    );
    const cancelRisk = shops.filter(
      (s) =>
        s.trial_ends_at &&
        new Date(s.trial_ends_at) > now &&
        new Date(s.trial_ends_at).toISOString() < in7d &&
        s.plan_status !== "active",
    );
    const noUse = shops.filter((s) => (apptsByShop.get(s.id) ?? 0) === 0);
    const noLogin = shops
      .map((s) => ({ shop: s, user: s.owner_id ? userMap.get(s.owner_id) : null }))
      .filter((r) => r.user && !r.user.last_sign_in_at)
      .map((r) => r.shop);

    type ShopLite = (typeof shops)[number];
    const enrich = (list: ShopLite[]) =>
      list.map((s) => {
        const u = s.owner_id ? userMap.get(s.owner_id) : null;
        return {
          id: s.id,
          name: s.name,
          slug: s.slug,
          plan: s.plan,
          plan_status: s.plan_status,
          trial_ends_at: s.trial_ends_at,
          created_at: s.created_at,
          appointments_30d: apptsByShop.get(s.id) ?? 0,
          owner_email: u?.email ?? null,
          owner_phone: u?.phone ?? null,
          owner_last_sign_in: u?.last_sign_in_at ?? null,
        };
      });

    return {
      trials: enrich(trials),
      overdue: enrich(overdue),
      cancelRisk: enrich(cancelRisk),
      noUse: enrich(noUse),
      noLogin: enrich(noLogin),
    };
  });

/* ============================================================
 * M14 — Notification Center
 * ============================================================ */
export const platformNotificationFeed = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const since = new Date(Date.now() - 7 * 86400000).toISOString();
    const [stored, badWebhooks, waOffline, trialEnding] = await Promise.all([
      supabaseAdmin
        .from("platform_notifications")
        .select("*")
        .is("resolved_at", null)
        .order("created_at", { ascending: false })
        .limit(200),
      supabaseAdmin
        .from("integration_logs")
        .select("id,provider,event,status,created_at,payload")
        .eq("status", "error")
        .gte("created_at", since)
        .limit(50),
      supabaseAdmin
        .from("shops")
        .select("id,name,whatsapp_status,whatsapp_instance_name")
        .neq("whatsapp_status", "connected")
        .not("whatsapp_instance_name", "is", null)
        .limit(100),
      supabaseAdmin
        .from("shops")
        .select("id,name,trial_ends_at,plan_status")
        .lte("trial_ends_at", new Date(Date.now() + 7 * 86400000).toISOString())
        .gte("trial_ends_at", new Date().toISOString())
        .limit(100),
    ]);

    return {
      stored: stored.data ?? [],
      payments_rejected: [] as Array<{
        id: string;
        status: string;
        amount: number;
        payer_email: string | null;
        created_at: string;
      }>,
      webhook_failures: badWebhooks.data ?? [],
      whatsapp_offline: waOffline.data ?? [],
      trials_ending: trialEnding.data ?? [],
    };
  });

export const platformResolveNotification = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    // o navegador não escreve em platform_notifications (20261124003360): grava o servidor, depois da conferência de papel
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const agora = new Date().toISOString();
    // a linha gravada volta: sem linha, o aviso não existe (responder ok sem gravar esconderia o erro)
    const { data: gravadas, error } = await supabaseAdmin
      .from("platform_notifications")
      .update({ resolved_at: agora, read_at: agora })
      .eq("id", data.id)
      .select("id");
    if (error) {
      logger.error("[plataforma] não foi possível resolver o aviso", error);
      throw new Error("Não foi possível resolver o aviso agora.");
    }
    if (!gravadas?.length) throw new Error("Este aviso não existe mais.");
    return { ok: true };
  });

/* ============================================================
 * M15 — License Center
 * ============================================================ */
const PLAN_LIMITS: Record<
  string,
  { professionals: number; appointments_month: number; whatsapp: boolean; ai: boolean }
> = {
  free: { professionals: 1, appointments_month: 50, whatsapp: false, ai: false },
  starter: { professionals: 3, appointments_month: 300, whatsapp: true, ai: false },
  growth: { professionals: 8, appointments_month: 1500, whatsapp: true, ai: true },
  business: { professionals: 20, appointments_month: 5000, whatsapp: true, ai: true },
  enterprise: { professionals: 9999, appointments_month: 99999, whatsapp: true, ai: true },
  pro: { professionals: 8, appointments_month: 1500, whatsapp: true, ai: true },
};

export const platformLicenseUsage = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);

    const [shops, profs, appts] = await Promise.all([
      supabaseAdmin
        .from("shops")
        .select("id,name,plan,plan_status,suspensa_em")
        .order("created_at", { ascending: false }),
      supabaseAdmin.from("professionals").select("shop_id").eq("active", true),
      supabaseAdmin
        .from("appointments")
        .select("shop_id,created_at")
        .gte("created_at", monthStart.toISOString()),
    ]);

    const profCount = new Map<string, number>();
    lido(profs, "os profissionais").forEach((p) =>
      profCount.set(p.shop_id, (profCount.get(p.shop_id) ?? 0) + 1),
    );
    const apptCount = new Map<string, number>();
    lido(appts, "os agendamentos").forEach((a) =>
      apptCount.set(a.shop_id, (apptCount.get(a.shop_id) ?? 0) + 1),
    );

    const items = lido(shops, "os estabelecimentos").map((s) => {
      const limits = PLAN_LIMITS[s.plan ?? "free"] ?? PLAN_LIMITS.free;
      const pCount = profCount.get(s.id) ?? 0;
      const aCount = apptCount.get(s.id) ?? 0;
      return {
        ...s,
        limits,
        usage: { professionals: pCount, appointments_month: aCount },
        over_professionals: Math.max(0, pCount - limits.professionals),
        over_appointments: Math.max(0, aCount - limits.appointments_month),
      };
    });

    const planSummary: Record<string, number> = {};
    items.forEach((i) => {
      planSummary[i.plan ?? "free"] = (planSummary[i.plan ?? "free"] ?? 0) + 1;
    });
    return { items, plans: PLAN_LIMITS, planSummary };
  });

/* ============================================================
 * M16 — Health Center
 * ============================================================ */
export const platformHealthSnapshot = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const ping = async (label: string, fn: () => Promise<unknown>) => {
      const t0 = Date.now();
      try {
        await fn();
        return {
          service: label,
          status: "ok" as const,
          latency_ms: Date.now() - t0,
          message: null as string | null,
        };
      } catch (e) {
        return {
          service: label,
          status: "down" as const,
          latency_ms: Date.now() - t0,
          message: e instanceof Error ? e.message : String(e),
        };
      }
    };

    const checks = await Promise.all([
      ping("database", async () => {
        const r = await supabaseAdmin.from("shops").select("id", { count: "exact", head: true });
        if (r.error) throw new Error(r.error.message);
      }),
      ping("storage", async () => {
        const r = await supabaseAdmin.storage.listBuckets();
        if (r.error) throw new Error(r.error.message);
      }),
      ping("woovi", async () => {
        // O ping antigo era de MisticPay e reportava `down` em todo snapshot:
        // MISTICPAY_* nao existe em nenhum arquivo de ambiente do projeto.
        if (!lerAmbiente("WOOVI_APP_ID")) throw new Error("WOOVI_APP_ID ausente");
      }),
      ping("stripe", async () => {
        // mesma regra da fábrica de pagamentos (ambiente + chave única); o erro
        // diz só o código, nunca a chave
        const { ambienteStripe, chaveDaStripe, ErroConfigStripe } =
          await import("@/lib/financeiro/stripe.server");
        try {
          chaveDaStripe(ambienteStripe());
        } catch (e) {
          throw new Error(e instanceof ErroConfigStripe ? e.code : "STRIPE_ERRO");
        }
      }),
      // Entrega dos hooks de cron. NAO e o mesmo que "o cron rodou": `pg_cron`
      // grava `succeeded` assim que `net.http_post` ENFILEIRA, e a requisicao
      // falha depois, em outro processo. Medido em producao: 731 execucoes
      // marcadas succeeded com 94 de 94 respostas em erro
      // ("Couldn't connect to server"). Lembrete de agendamento, pedido de
      // avaliacao, reconciliacao de cobranca e as rotinas da Sofia estavam
      // paradas ha dias com o painel verde.
      ping("cron_hooks", async () => {
        const r = await supabaseAdmin.rpc("saude_dos_hooks_de_cron", { _horas: 24 });
        if (r.error) throw new Error(r.error.message);
        const linha = (Array.isArray(r.data) ? r.data[0] : r.data) as
          | {
              saudavel: boolean;
              respostas: number;
              taxa_de_falha: number;
              ultimo_erro: string | null;
            }
          | null
          | undefined;
        if (!linha) throw new Error("sem leitura de entrega");
        if (linha.respostas === 0)
          throw new Error("nenhuma entrega em 24h — os jobs pararam de disparar");
        if (!linha.saudavel) {
          throw new Error(
            `${linha.taxa_de_falha}% das entregas falharam: ${linha.ultimo_erro ?? "sem detalhe"}`,
          );
        }
      }),
      // fila da troca de telefone (F23, 20261124002950): a linha guarda o número
      // novo até a troca chegar a todas as fichas; parada há mais de 24 h ou
      // com 5 tentativas ou mais, alguém precisa olhar. A leitura não traz
      // telefone nem conta, e o último erro vem do banco por lista fechada
      ping("troca_de_telefone", async () => {
        const r = await supabaseAdmin.rpc("saude_da_troca_de_telefone");
        if (r.error) throw new Error(r.error.message);
        const linha = (Array.isArray(r.data) ? r.data[0] : r.data) as
          | {
              pendentes: number;
              mais_antiga_horas: number | null;
              com_muitas_tentativas: number;
              ultimo_erro: string | null;
            }
          | null
          | undefined;
        if (!linha) throw new Error("sem leitura da fila");
        if (linha.com_muitas_tentativas > 0 || (linha.mais_antiga_horas ?? 0) > 24) {
          throw new Error(
            `${linha.pendentes} troca(s) pendente(s), a mais antiga há ${linha.mais_antiga_horas ?? 0} h, ` +
              `${linha.com_muitas_tentativas} com 5 tentativas ou mais: ${linha.ultimo_erro ?? "sem detalhe"}`,
          );
        }
      }),
      ping("evolution", async () => {
        const url = lerAmbiente("EVOLUTION_API_URL");
        const key = lerAmbiente("EVOLUTION_API_KEY");
        if (!url || !key) throw new Error("Evolution não configurada");
        const r = await fetch(`${url}/instance/fetchInstances`, { headers: { apikey: key } });
        if (!r.ok) throw new Error(`Evolution HTTP ${r.status}`);
      }),
      ping("lovable_ai", async () => {
        const key = lerAmbiente("LOVABLE_API_KEY");
        if (!key) throw new Error("LOVABLE_API_KEY ausente");
      }),
    ]);

    // persistir histórico (best-effort)
    try {
      await supabaseAdmin.from("platform_health_checks").insert(
        checks.map((c) => ({
          service: c.service,
          status: c.status,
          latency_ms: c.latency_ms,
          message: c.message,
        })),
      );
    } catch {
      /* ignore */
    }

    const { data: history } = await supabaseAdmin
      .from("platform_health_checks")
      .select("*")
      .order("checked_at", { ascending: false })
      .limit(100);

    return { checks, history: history ?? [] };
  });
