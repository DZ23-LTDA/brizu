import { createServerFn } from "@tanstack/react-start";
import { semDadoPessoal } from "@/lib/infra/erro-para-o-navegador";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { z } from "zod";
import { logger } from "@/lib/infra/logger";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logPlatformAudit } from "@/lib/plataforma/platform-audit.server";
import { lido, todasAsContas, ultimoAcesso } from "@/lib/plataforma/leitura.server";
import { filtroContemTexto } from "@/lib/comum/busca-segura";

import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";
import { devolverAoAr, tirarDoAr } from "@/lib/plataforma/fora-do-ar.server";

const POR_PAGINA = 50;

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
        page: z.number().int().min(1).max(100_000).optional(),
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
        { count: "exact" },
      )
      .order("created_at", { ascending: false })
      // desempate: sem ele a mesma linha apareceria em duas páginas
      .order("id")
      .range(((data.page ?? 1) - 1) * POR_PAGINA, (data.page ?? 1) * POR_PAGINA - 1);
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
    if (data.search?.trim() && !filtroBusca) return { items: [], total: 0, por_pagina: POR_PAGINA };
    if (filtroBusca) q = q.or(filtroBusca);

    const { data: shops, error, count } = await q;
    const total = count ?? 0;
    // página além do fim (a lista encolheu): o PostgREST recusa o intervalo
    if (error?.code === "PGRST103") return { items: [], total, por_pagina: POR_PAGINA };
    const lojas = lido({ data: shops, error }, "os estabelecimentos");
    if (!lojas.length) return { items: [], total, por_pagina: POR_PAGINA };

    // contagens e somas saem do banco: linhas soltas vinham cortadas em 1.000
    const numeros = lido(
      await supabaseAdmin.rpc("brizu_plataforma_numeros_das_lojas", {
        _lojas: lojas.map((s) => s.id),
      }),
      "os números",
    );
    const de = new Map(numeros.map((n) => [n.shop_id, n]));
    const acessoDe = await ultimoAcesso(supabaseAdmin);

    return {
      total,
      por_pagina: POR_PAGINA,
      items: lojas.map((s) => {
        const n = de.get(s.id);
        return {
          ...s,
          owner_email: n?.dona_email ?? null,
          owner_last_sign_in:
            s.owner_id && n
              ? acessoDe({ id: s.owner_id, last_sign_in_at: n.dona_ultimo_login ?? undefined })
              : null,
          professionals_count: n?.profissionais ?? null,
          clients_count: n?.clientes ?? null,
          appointments_count: n?.atendimentos ?? null,
          revenue_cents: n ? n.receitas_centavos - n.devolucoes_centavos : null,
        };
      }),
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
    await trocarDonaDaLoja(supabaseAdmin, {
      ator: context.userId,
      atorEmail: (context.claims as { email?: string } | null)?.email ?? null,
      shopId: data.shop_id,
      novaDonaId: data.new_owner_id,
      caminho: "trocar",
      motivo: data.reason,
    });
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
    const acessoDe = await ultimoAcesso(supabaseAdmin);
    const userMap = new Map(users.map((u) => [u.id, { ...u, last_sign_in_at: acessoDe(u) }]));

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

/** Rotinas automáticas e quando cada uma terminou bem (20261124003660). A leitura também confere os prazos. */
export const platformRotinas = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.rpc("brizu_rotinas_situacao");
    if (error) {
      logger.error("[plataforma] não foi possível ler as rotinas", error);
      throw new Error("Não foi possível ler as rotinas agora.");
    }
    return data;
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
export const platformLicenseUsage = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context);
    const { usoDasLicencas } = await import("@/lib/plataforma/licencas.server");
    return usoDasLicencas();
  });

/** Consumo e custo estimado de IA de cada estabelecimento em um mês (AAAA-MM). Só leitura. */
export const platformCustosDeIa = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ mes: z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const { custosDeIa } = await import("@/lib/plataforma/custos-de-ia.server");
    return custosDeIa(data.mes);
  });

/** Tarifa por mensagem de WhatsApp enviada, em centavos, a partir do mês corrente. */
export const platformDefinirTarifaDoWhatsapp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ centavos: z.number().min(0).max(1000) }).parse(d))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.rpc("brizu_plataforma_definir_tarifa_whatsapp", {
      _ator_id: context.userId,
      _centavos: data.centavos,
    });
    if (error) throw new Error("Não foi possível salvar a tarifa. Tente de novo.");
    return { ok: true };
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
          // só a dona da plataforma vê, e o motivo técnico é o que ela precisa
          message: semDadoPessoal(e instanceof Error ? e.message : String(e)),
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
