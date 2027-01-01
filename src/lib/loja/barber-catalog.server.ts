import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { diaDaBuscaOuVazio } from "@/lib/loja/tem-horario-pagina";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";
import { checkRateLimit, getClientIp } from "@/lib/infra/rate-limit.server";
import { createOptimizedSignedImageUrlMap } from "@/lib/media/storage-image-delivery";
import { perfilUnico } from "@/lib/loja/vitrine-loja";
import { FORMATO_DO_SLUG } from "@/lib/loja/slugs-reservados";
import {
  TAMANHO_MAXIMO_DO_CURSOR,
  pedirLoteDoCatalogo,
  type LoteDoCatalogo,
} from "@/lib/loja/lote-do-catalogo";
import { telefoneDaVitrine } from "@/lib/loja/telefone-da-vitrine.server";
import { RamosEscolhidos } from "@/lib/loja/ramos-escolhidos";
import { logger } from "@/lib/infra/logger";

const filtersSchema = z.object({
  query: z.string().trim().max(120).default(""),
  state: z.string().trim().max(2).default(""),
  city: z.string().trim().max(100).default(""),
  neighborhood: z.string().trim().max(100).default(""),
  service: z.string().trim().max(100).default(""),
  availability: z.boolean().optional(),
  // R57 F3: filtra as lojas com expediente e serviço NESTE dia (AAAA-MM-DD); a RPC confere a janela
  data: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    // fora da janela da busca (hoje até o último dia da etapa de data) vira "sem dia", nunca erro
    .transform((v) => diaDaBuscaOuVazio(v) || undefined)
    .optional(),
  // R58 F0.3: o cursor que veio no lote anterior; ausente = primeiro lote
  cursor: z.string().min(1).max(TAMANHO_MAXIMO_DO_CURSOR).optional(),
  pageSize: z.number().int().min(1).max(48).default(24),
});

/** Datas dos próximos 30 dias com horário diferente do da semana (sem motivo). */
export type DiaEspecialPublico = { dia: string; abre: string; fecha: string };

export type BarberCatalogProfile = {
  dias_especiais?: DiaEspecialPublico[];
  /** a leitura das datas falhou: a página avisa em vez de parecer que não há nenhuma */
  dias_especiais_incertos?: true;
  profile_id: string;
  pre_registration_id: string | null;
  shop_id: string | null;
  slug: string;
  name: string;
  description: string | null;
  address: string | null;
  neighborhood: string | null;
  city: string | null;
  state: string | null;
  /** Só na página do estabelecimento (telefoneDaVitrine); nas listas vem sempre nulo. */
  phone: string | null;
  services: Array<{
    nome?: string;
    name?: string;
    categoria?: string;
    category?: string;
    valor_exibicao?: string;
    valor_centavos?: number;
    preco_tipo?: string;
    duracao_min?: number;
  }>;
  opening_hours: Record<string, JsonValue>;
  image_path: string | null;
  image_url: string | null;
  claim_state: "UNCLAIMED" | "CLAIMED" | "VERIFIED";
  published: boolean;
  booking_enabled: boolean;
  seo_indexable: boolean;
  source_kind: "PRE_REGISTRATION" | "SHOP";
  updated_at: string;
  /*
   * Formas de pagamento do salão — a coluna JÁ EXISTE em
   * `barber_catalog_profiles_scoped` (conferido em information_schema: 30 colunas,
   * entre elas payment_methods), e o handler a pede em COLUNAS_DO_PERFIL.
   * Faltava só DECLARAR aqui.
   *
   * Enquanto o tipo não declarava, o TypeScript escondia o campo do render: a
   * página /barbearia/<slug> nunca mostrava as formas de pagamento que o dono
   * marcava em Configurações → Contato & Endereço → "Informações no Perfil
   * Público". O dono salvava, o banco gravava, e o cliente não via.
   *
   * Nada de migration: a coluna já vinha no SELECT *.
   */
  payment_methods: string[] | null;
  /** Ramos da empresa (migração 20261124000700); pré-cadastro do catálogo = barbearia. */
  ramos?: string[] | null;
  /** Usados nos dados estruturados para Google/IAs. */
  latitude?: number | null;
  longitude?: number | null;
  instagram_url?: string | null;
  facebook_url?: string | null;
  tiktok_url?: string | null;
  website_url?: string | null;
};

/*
 * As colunas que a página do estabelecimento usa, pelo nome: coluna nova na visão não sai na
 * resposta só por existir. O corte do perfil não reivindicado (só nome, endereço e ramo) é da visão.
 */
const COLUNAS_DO_PERFIL =
  "profile_id,pre_registration_id,shop_id,slug,name,description,address,neighborhood,city,state,phone,services,opening_hours,image_path,claim_state,published,booking_enabled,seo_indexable,source_kind,updated_at,latitude,longitude,professionals,payment_methods,amenities,social_links,instagram_url,facebook_url,tiktok_url,website_url,ramos";

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type BarberCatalogResult = LoteDoCatalogo<BarberCatalogProfile>;

const catalogMediaPath = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9._-]+)+$/;

const seguroCatalogo = (path: string | null): path is string =>
  typeof path === "string" &&
  path.length <= 512 &&
  !path.includes("..") &&
  !path.toLowerCase().includes("appbarber") &&
  catalogMediaPath.test(path);

/*
 * Foto do perfil público. Pré-cadastro (source_kind PRE_REGISTRATION) guarda a foto
 * no bucket `catalog-media`; empresa de verdade (source_kind SHOP) usa a capa ou o
 * logo dela, que ficam no bucket `shop-assets`. Antes tudo era assinado em
 * `catalog-media`, então empresa de verdade aparecia SEM foto na página pública e
 * na prévia do WhatsApp/redes. `signShopAssetPaths` só assina path que é logo/capa
 * de empresa publicamente visível.
 */
async function signCatalogImages(
  profiles: BarberCatalogProfile[],
): Promise<BarberCatalogProfile[]> {
  const doCatalogo = new Set<string>();
  const daEmpresa = new Set<string>();
  for (const profile of profiles) {
    if (!seguroCatalogo(profile.image_path)) continue;
    (profile.source_kind === "SHOP" ? daEmpresa : doCatalogo).add(profile.image_path);
  }
  if (!doCatalogo.size && !daEmpresa.size) {
    return profiles.map((profile) => ({ ...profile, image_url: null }));
  }

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { signShopAssetPaths } = await import("@/lib/loja/shop-asset-url.server");
  const [urlsCatalogo, urlsEmpresa] = await Promise.all([
    doCatalogo.size
      ? createOptimizedSignedImageUrlMap({
          storage: supabaseAdmin.storage,
          bucket: "catalog-media",
          paths: [...doCatalogo],
          expiresIn: 60 * 60 * 24 * 7,
        })
      : Promise.resolve({} as Record<string, string>),
    daEmpresa.size
      ? signShopAssetPaths([...daEmpresa])
      : Promise.resolve({} as Record<string, string>),
  ]);
  return profiles.map((profile) => {
    const path = profile.image_path;
    const mapa = profile.source_kind === "SHOP" ? urlsEmpresa : urlsCatalogo;
    return { ...profile, image_url: path ? (mapa[path] ?? null) : null };
  });
}

export const searchBarberCatalog = createServerFn({ method: "POST" })
  .validator((value: unknown) => filtersSchema.parse(value))
  .handler(async ({ data }): Promise<BarberCatalogResult> => {
    // 300 buscas por IP em 5 min: uma por segundo. Pessoa nenhuma chega perto, um IP de operadora
    // com muita gente cabe, e o buscador (que lê poucas páginas por minuto) também. Quem copia o
    // catálogo inteiro anda devagar. IP desconhecido (sem proxy) divide um balde maior.
    const { getRequest } = await import("@tanstack/react-start/server");
    const ip = getClientIp(getRequest());
    const limite = await checkRateLimit(`catalogo-busca:${ip}`, ip === "unknown" ? 1500 : 300, 300);
    if (!limite.allowed) throw new Error("rate_limit_exceeded");
    const { supabase } = await import("@/integrations/supabase/client");
    const lote = await pedirLoteDoCatalogo<BarberCatalogProfile>(
      (comCursor) =>
        supabase.rpc(
          "search_barber_catalog" as never,
          {
            _query: data.query || null,
            _state: data.state || null,
            _city: data.city || null,
            _neighborhood: data.neighborhood || null,
            _service: data.service || null,
            _availability: data.availability ?? null,
            _page_size: data.pageSize,
            _data: data.data ?? null,
            ...comCursor,
          } as never,
        ),
      data.cursor,
    );
    if (!lote) throw new Error("catalog_search_failed");
    return { ...lote, items: await signCatalogImages(lote.items) };
  });

export const getBarberCatalogProfile = createServerFn({ method: "GET" })
  .validator((value: unknown) =>
    z
      .object({
        slug: z
          .string()
          .trim()
          .min(1)
          .max(160)
          .regex(/^[a-z0-9-]+$/),
      })
      .parse(value),
  )
  .handler(async ({ data }) => {
    const { supabase } = await import("@/integrations/supabase/client");
    // Só empresa PUBLICADA, já na consulta: perfil não publicado nunca sai do
    // servidor (nem nome/endereço, nem foto assinada), nem em navegação no app.
    // A projeção junta pré-cadastros e lojas (UNION ALL) e não há unicidade de
    // slug entre os dois ramos. Busca até 2: zero ou mais de um perfil
    // publicado com o mesmo slug é "não encontrado" (404), nunca erro 500 nem
    // um dos dois escolhido ao acaso (mesma regra de brizu_vitrine_da_loja).
    const { data: rows, error } = await supabase
      .from("barber_catalog_profiles_scoped")
      .select(COLUNAS_DO_PERFIL)
      .eq("slug", data.slug)
      .eq("published", true)
      .limit(2);
    if (error) throw new Error("catalog_profile_failed");
    const row = perfilUnico(rows);
    if (!row) return null;
    const [[perfil], phone, especiais] = await Promise.all([
      signCatalogImages([row as unknown as BarberCatalogProfile]),
      row.shop_id ? telefoneDaVitrine(row.shop_id) : null,
      row.shop_id ? supabase.rpc("brizu_dias_especiais_publicos", { _shop_id: row.shop_id }) : null,
    ]);
    if (!perfil) return null;
    // Sem esta leitura a página segue com o horário da semana e avisa: quem decide é a agenda.
    if (especiais?.error) {
      console.warn("[vitrine] dias especiais indisponíveis", { codigo: especiais.error.code });
    }
    const dias = (especiais?.data ?? []) as unknown as DiaEspecialPublico[];
    return {
      ...perfil,
      phone,
      ...(dias.length ? { dias_especiais: dias } : {}),
      ...(especiais?.error ? { dias_especiais_incertos: true as const } : {}),
    };
  });

type IdentidadeDaLojaPublicada = { slug: string; nome: string; podeAgendar: boolean };

/**
 * Nome da empresa PUBLICADA e se ela agenda online (mesma regra da página da loja:
 * reivindicada, com agendamento ligado e loja vinculada). Zero ou dois perfis
 * publicados com o slug é "nenhuma loja" (null), nunca erro; falha de leitura lança.
 * Usada pelo /contato?loja= e pelo manifesto do PWA da loja (R086).
 */
export async function lerIdentidadeDaLojaPublicada(
  slug: string,
): Promise<IdentidadeDaLojaPublicada | null> {
  if (!FORMATO_DO_SLUG.test(slug)) return null;
  const { supabase } = await import("@/integrations/supabase/client");
  const { data: rows, error } = await supabase
    .from("barber_catalog_profiles_scoped")
    .select("slug,name,claim_state,booking_enabled,shop_id")
    .eq("slug", slug)
    .eq("published", true)
    .limit(2);
  if (error) throw new Error("catalog_profile_failed");
  const row = perfilUnico(rows);
  if (!row?.slug || !row.name) return null;
  return {
    slug: String(row.slug),
    nome: String(row.name),
    podeAgendar: row.claim_state !== "UNCLAIMED" && Boolean(row.booking_enabled && row.shop_id),
  };
}

/**
 * Só o nome da empresa PUBLICADA, para o cabeçalho da vitrine em páginas que a
 * página da loja abre (R086: /contato?loja=<slug>). Mesma regra do perfil:
 * zero ou dois perfis publicados com o slug é "nenhuma loja", nunca erro.
 */
export const getIdentidadeDaLojaPublicada = createServerFn({ method: "GET" })
  .validator((value: unknown) =>
    z
      .object({
        slug: z
          .string()
          .min(1)
          .max(160)
          .regex(/^[a-z0-9-]+$/),
      })
      .strict()
      .parse(value),
  )
  .handler(async ({ data }): Promise<{ slug: string; nome: string } | null> => {
    const loja = await lerIdentidadeDaLojaPublicada(data.slug);
    return loja ? { slug: loja.slug, nome: loja.nome } : null;
  });

/**
 * Fidelidade e clubes de assinatura ATIVOS da loja publicada, para a página
 * pública. A função do banco (migração 20261124001640) só devolve campos de
 * vitrine e só para loja publicada; as tabelas seguem fechadas para anon.
 * Falha aqui não derruba a página: a seção some (vitrine vazia).
 */
export const getVitrineDaLoja = createServerFn({ method: "GET" })
  .validator((value: unknown) =>
    z
      .object({
        slug: z
          .string()
          .trim()
          .min(1)
          .max(160)
          .regex(/^[a-z0-9-]+$/),
        // o perfil que a página acabou de ler: a vitrine só sai se o slug
        // ainda apontar para ele (nunca perfil de uma loja com vitrine de outra)
        profileId: z.string().uuid(),
      })
      .parse(value),
  )
  .handler(async ({ data }) => {
    const { supabase } = await import("@/integrations/supabase/client");
    const { data: vitrine, error } = await supabase.rpc("brizu_vitrine_da_loja", {
      _slug: data.slug,
      _profile_id: data.profileId,
    });
    if (error) {
      console.error("[vitrine-da-loja] falhou", { slug: data.slug, code: error.code });
      return null;
    }
    return vitrine ?? null;
  });

/**
 * Para a página /reivindicar/<slug>: só o mínimo (nome, link, situação), sem
 * foto nem endereço. Vale também para pré-cadastro ainda não publicado, que o
 * dono pode reivindicar (a regra de quem pode fica em requestBarberProfileClaim).
 */
export const getBarberClaimProfile = createServerFn({ method: "GET" })
  .validator((value: unknown) =>
    z
      .object({
        slug: z
          .string()
          .trim()
          .min(1)
          .max(160)
          .regex(/^[a-z0-9-]+$/),
      })
      .parse(value),
  )
  .handler(async ({ data }) => {
    const { supabase } = await import("@/integrations/supabase/client");
    const { data: row, error } = await supabase
      .from("barber_catalog_profiles_scoped")
      .select("slug,name,claim_state,pre_registration_id,published")
      .eq("slug", data.slug)
      .maybeSingle();
    if (error) throw new Error("catalog_profile_failed");
    return (row ?? null) as unknown as Pick<
      BarberCatalogProfile,
      "slug" | "name" | "claim_state" | "pre_registration_id" | "published"
    > | null;
  });

export const requestBarberProfileClaim = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((value: unknown) =>
    z
      .object({
        preRegistrationId: z.string().uuid(),
        message: z.string().trim().max(1000).optional(),
        // escolhidos por quem pede: a aprovação não chuta ramo (20261124003632)
        ramos: RamosEscolhidos,
      })
      .parse(value),
  )
  .handler(async ({ data, context }) => {
    const limit = await checkRateLimit(`catalog_claim:${context.userId}`, 5, 86400);
    if (!limit.allowed) throw new Error("rate_limit_exceeded");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: profile } = await supabaseAdmin
      .from("pre_registered_businesses")
      .select("id,catalog_visible,catalog_classification,provenance_status,claimed_shop_id")
      .eq("id", data.preRegistrationId)
      .maybeSingle();
    const safe = profile as unknown as {
      id: string;
      catalog_visible: boolean;
      catalog_classification: string;
      provenance_status: string;
      claimed_shop_id: string | null;
    } | null;
    if (
      !safe ||
      !safe.catalog_visible ||
      safe.catalog_classification !== "READY_FOR_CATALOG" ||
      safe.provenance_status !== "APPROVED" ||
      safe.claimed_shop_id
    ) {
      throw new Error("profile_not_claimable");
    }
    const { data: existing } = await supabaseAdmin
      .from("pre_registration_claim_requests")
      .select("id,status")
      .eq("pre_registration_id", safe.id)
      .eq("requester_id", context.userId)
      .in("status", ["PENDING", "IN_REVIEW", "VERIFIED"])
      .maybeSingle();
    if (existing) {
      // pedido ainda aberto: vale a escolha de ramo mais recente
      const { error: erroDoRamo } = await supabaseAdmin
        .from("pre_registration_claim_requests")
        .update({ ramos: data.ramos })
        .eq("id", existing.id)
        // decidido neste meio-tempo: a escolha antiga fica como foi decidida
        .in("status", ["PENDING", "IN_REVIEW", "VERIFIED"]);
      if (erroDoRamo) throw new Error("claim_request_failed");
      return { ok: true as const, alreadyRequested: true as const };
    }
    const { error } = await supabaseAdmin.from("pre_registration_claim_requests").insert({
      pre_registration_id: safe.id,
      requester_id: context.userId,
      status: "PENDING",
      message: data.message || null,
      ramos: data.ramos,
    });
    if (error) throw new Error("claim_request_failed");
    const { error: erroDoEvento } = await supabaseAdmin.from("pre_registration_events").insert({
      pre_registration_id: safe.id,
      event_type: "PUBLIC_CLAIM_REQUESTED",
      actor_id: context.userId,
      metadata: {},
    });
    // o pedido já está na fila: falta só o histórico, e a pessoa não precisa repetir
    if (erroDoEvento) logger.error("[reivindicacao] evento do pedido não gravado", erroDoEvento);
    return { ok: true as const, alreadyRequested: false as const };
  });

export const updateCatalogReview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((value: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        classification: z.enum([
          "NOT_REVIEWED",
          "READY_FOR_CATALOG",
          "NEEDS_REVIEW",
          "DUPLICATE",
          "INVALID",
        ]),
        provenance: z.enum(["PENDING_REVIEW", "APPROVED", "REJECTED"]),
        catalogVisible: z.boolean(),
        seoIndexable: z.boolean(),
        notes: z.string().trim().max(2000).optional(),
      })
      .parse(value),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const reviewedAt = new Date().toISOString();
    const { error } = await supabaseAdmin
      .from("pre_registered_businesses")
      .update({
        catalog_classification: data.classification,
        provenance_status: data.provenance,
        catalog_visible: data.catalogVisible,
        seo_indexable: data.seoIndexable,
        catalog_reviewed_at: reviewedAt,
        catalog_reviewed_by: context.userId,
        catalog_review_notes: data.notes || null,
        provenance_reviewed_at: data.provenance === "APPROVED" ? reviewedAt : null,
        provenance_reviewed_by: data.provenance === "APPROVED" ? context.userId : null,
      })
      .eq("id", data.id);
    // G4: com pedido de remoção em vigor, o banco não deixa voltar à vitrine
    if (error?.message.includes("pre_registered_businesses_remocao_fora_da_vitrine"))
      throw new Error(
        "Este perfil tem pedido de remoção em vigor. Para devolvê-lo à vitrine, use Restaurar em Remoções do catálogo (com o motivo).",
      );
    if (error) throw new Error(error.message);
    await supabaseAdmin.from("pre_registration_events").insert({
      pre_registration_id: data.id,
      event_type: "CATALOG_REVIEW_UPDATED",
      actor_id: context.userId,
      metadata: {
        classification: data.classification,
        provenance: data.provenance,
        catalog_visible: data.catalogVisible,
        seo_indexable: data.seoIndexable,
      },
    });
    return { ok: true as const };
  });

export const getBarberCatalogMetrics = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.rpc("barber_catalog_metrics");
    if (error) throw new Error(error.message);
    return data as unknown as Record<string, number>;
  });

/** Assina as fotos de uma lista de perfis (reuso pela busca "perto de mim"). */
export const assinarImagensDoCatalogo = signCatalogImages;
