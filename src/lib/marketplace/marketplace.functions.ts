import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { CURRENT_VERTICAL } from "./current-vertical";
import { citySlug, prettyFromSlug, segmentForCategory, normalizeTerm } from "./verticals";

/**
 * Núcleo de dados do marketplace público.
 *
 * ARQUIVO COMPARTILHADO: idêntico byte a byte em `dz23barber` e `dz23-beleza`.
 * A única diferença entre os dois produtos é `CURRENT_VERTICAL`, resolvida em
 * tempo de build por `current-vertical.ts`.
 *
 * DECISÃO DE SEGURANÇA: a vertical NUNCA vem do cliente. Ela é lida da
 * constante do próprio build. Se viesse no payload, uma requisição forjada no
 * deploy do Beleza devolveria barbearias — e vice-versa. Segmentação de produto
 * decidida pelo servidor, não pelo navegador.
 *
 * Só são lidas as VIEWS públicas (`marketplace_shops`, `marketplace_shop_stats`,
 * `public_services`, `public_professionals`). Nenhuma tabela com dado de
 * cliente, ficha técnica ou configuração de integração é tocada aqui.
 */

/** Leitura que não derruba a página, mas tem de aparecer no log (alerta no deploy). */
function avisarLeituraAuxiliar(o_que: string, erro: { code?: string } | null): void {
  if (erro) console.error("[marketplace] leitura auxiliar falhou", { o_que, code: erro.code });
}

export type MarketplaceShop = {
  id: string;
  slug: string;
  name: string;
  logo_url: string | null;
  cover_url: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  latitude: number | null;
  longitude: number | null;
  business_type: string;
  primary_color: string | null;
  premium: boolean;
  avg_rating: number;
  reviews_count: number;
  /** Ids de segmento derivados das categorias dos serviços públicos da loja. */
  segments: string[];
};

export type MarketplaceCity = { slug: string; name: string; state: string | null; count: number };
export type MarketplaceState = { uf: string; count: number };

type ShopRow = {
  id: string | null;
  slug: string | null;
  name: string | null;
  logo_url: string | null;
  cover_url: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  latitude: number | null;
  longitude: number | null;
  business_type: string | null;
  primary_color: string | null;
  marketplace_premium: boolean | null;
};

const SHOP_COLUMNS =
  "id,slug,name,logo_url,cover_url,address,city,state,latitude,longitude,business_type,primary_color,marketplace_premium";

/*
 * Escrito por extenso, e não como `SHOP_COLUMNS + ",phone,..."`: o
 * supabase-js infere o tipo do retorno a partir do LITERAL da string de
 * `select()`. Concatenar colapsa o tipo para `string` e o resultado vira
 * `GenericStringError`, perdendo toda a checagem de coluna.
 */
const SHOP_PROFILE_COLUMNS =
  "id,slug,name,logo_url,cover_url,address,city,state,latitude,longitude,business_type,primary_color,marketplace_premium,phone,instagram_url,website_url,business_hours";

/** Teto por requisição. Existe para proteger o banco, não para filtrar resultado. */
const MAX_ROWS = 200;

function isComplete(row: ShopRow): boolean {
  return !!row.id && !!row.slug && !!row.name;
}

const listInput = z.object({
  /** Slug de cidade (`sao-paulo`). Vazio = todas. */
  cidade: z.string().max(120).optional(),
  /** UF de duas letras. Vazio = todas. */
  uf: z.string().max(2).optional(),
  /** Id de segmento (`unhas`, `cilios`…). Vazio = todos. */
  segmento: z.string().max(40).optional(),
  /** Busca livre por nome, bairro ou cidade. */
  q: z.string().max(120).optional(),
  limit: z.number().int().min(1).max(MAX_ROWS).optional(),
});

export const listMarketplaceShops = createServerFn({ method: "GET" })
  .validator((data: unknown) => listInput.parse(data ?? {}))
  .handler(async ({ data }) => {
    const vertical = CURRENT_VERTICAL;
    const { supabase } = await import("@/integrations/supabase/client");

    /*
     * O filtro por tipo de negócio, UF e cidade vai NA QUERY.
     *
     * A implementação anterior do Barber buscava 500 linhas arbitrárias e
     * filtrava por cidade em JavaScript: uma cidade cujas lojas não caíssem
     * nessas 500 primeiras simplesmente não existia no site. E o filtro por
     * tipo de negócio não existia, então "Encontre a melhor Barbearia" listava
     * salões e estéticas junto.
     */
    let query = supabase
      .from("marketplace_shops")
      .select(SHOP_COLUMNS)
      .in("business_type", [...vertical.businessTypes])
      .not("slug", "is", null);

    if (data.uf) query = query.ilike("state", data.uf);
    if (data.q) query = query.ilike("name", `%${data.q}%`);

    /*
     * A cidade é comparada por slug porque o banco guarda o nome como o lojista
     * digitou ("São Paulo", "sao paulo", "SAO PAULO"). Comparar slug com slug é
     * o que faz `/sou-cliente/sao-paulo` encontrar as três grafias. O filtro
     * vai NA QUERY, antes do limite (TEC-16): `city_slug` é a mesma regra de
     * citySlug(), calculada no banco (public.brizu_slug_cidade). Filtrar depois
     * do limite sumia com a cidade cujas lojas não coubessem nas 200 primeiras
     * da UF.
     */
    if (data.cidade) {
      const wanted = citySlug(data.cidade);
      // "---" não é cidade: nenhuma loja (sem isso, casaria as lojas sem cidade)
      if (!wanted) {
        return { ok: true as const, shops: [] as MarketplaceShop[], cityName: null, state: null };
      }
      query = query.eq("city_slug", wanted);
    }

    const { data: rows, error } = await query
      .order("marketplace_premium", { ascending: false })
      .order("name")
      // desempate estável: a mesma página do limite em toda leitura
      .order("id")
      .limit(data.limit ?? MAX_ROWS);

    if (error) {
      return { ok: false as const, error: "load_failed", shops: [] as MarketplaceShop[] };
    }

    const list = ((rows ?? []) as ShopRow[]).filter(isComplete);

    const ids = list.map((s) => s.id!);
    const stats = new Map<string, { avg: number; n: number }>();
    const segments = new Map<string, Set<string>>();

    if (ids.length > 0) {
      const [statsRes, servicesRes] = await Promise.all([
        supabase
          .from("marketplace_shop_stats")
          .select("shop_id,avg_rating,reviews_count")
          .in("shop_id", ids),
        supabase
          .from("public_services")
          .select("shop_id,category")
          .in("shop_id", ids)
          .eq("active", true),
      ]);
      // a página sai sem avaliações ou segmentos (200): sem o log ninguém saberia
      avisarLeituraAuxiliar("avaliações da lista", statsRes.error);
      avisarLeituraAuxiliar("serviços da lista", servicesRes.error);

      for (const r of statsRes.data ?? []) {
        if (!r.shop_id) continue;
        stats.set(r.shop_id, { avg: Number(r.avg_rating ?? 0), n: Number(r.reviews_count ?? 0) });
      }
      for (const r of servicesRes.data ?? []) {
        if (!r.shop_id) continue;
        const seg = segmentForCategory(vertical, r.category);
        if (!seg) continue;
        const set = segments.get(r.shop_id) ?? new Set<string>();
        set.add(seg);
        segments.set(r.shop_id, set);
      }
    }

    let shops: MarketplaceShop[] = list.map((s) => ({
      id: s.id!,
      slug: s.slug!,
      name: s.name!,
      logo_url: s.logo_url,
      cover_url: s.cover_url,
      address: s.address,
      city: s.city,
      state: s.state,
      latitude: s.latitude,
      longitude: s.longitude,
      business_type: s.business_type ?? "",
      primary_color: s.primary_color,
      premium: !!s.marketplace_premium,
      avg_rating: stats.get(s.id!)?.avg ?? 0,
      reviews_count: stats.get(s.id!)?.n ?? 0,
      segments: Array.from(segments.get(s.id!) ?? []),
    }));

    if (data.segmento) {
      shops = shops.filter((s) => s.segments.includes(data.segmento!));
    }

    if (data.q) {
      /*
       * O `ilike` acima já filtrou por nome no banco. Aqui ampliamos para
       * cidade, estado e endereço sem uma segunda ida ao banco — mas só sobre o
       * conjunto já restrito, então a busca por bairro é best-effort e está
       * documentada como tal em vez de fingir cobertura total.
       */
      const needle = normalizeTerm(data.q);
      shops = shops.filter((s) =>
        [s.name, s.city, s.state, s.address].some((v) => normalizeTerm(v).includes(needle)),
      );
    }

    shops.sort(
      (a, b) =>
        Number(b.premium) - Number(a.premium) ||
        b.avg_rating - a.avg_rating ||
        b.reviews_count - a.reviews_count ||
        a.name.localeCompare(b.name, "pt-BR"),
    );

    const { resolveShopAssetsForRows } = await import("@/lib/loja/shop-asset-url.server");
    const resolved = await resolveShopAssetsForRows(shops);

    // todas as linhas já são da cidade pedida (filtro no banco)
    const cityName = data.cidade ? (list[0]?.city ?? prettyFromSlug(data.cidade)) : null;

    return {
      ok: true as const,
      shops: resolved as MarketplaceShop[],
      cityName,
      state: list[0]?.state ?? null,
    };
  });

export const listMarketplaceCities = createServerFn({ method: "GET" })
  .validator((data: unknown) => z.object({ uf: z.string().max(2).optional() }).parse(data ?? {}))
  .handler(async ({ data }) => {
    const vertical = CURRENT_VERTICAL;
    const { supabase } = await import("@/integrations/supabase/client");

    let query = supabase
      .from("marketplace_shops")
      .select("city,state")
      .in("business_type", [...vertical.businessTypes])
      .not("city", "is", null);

    if (data.uf) query = query.ilike("state", data.uf);

    const { data: rows, error } = await query.limit(2000);
    if (error) return { ok: false as const, cities: [] as MarketplaceCity[] };

    const counts = new Map<string, MarketplaceCity>();
    for (const r of (rows ?? []) as { city: string | null; state: string | null }[]) {
      const slug = citySlug(r.city);
      if (!slug) continue;
      const cur = counts.get(slug) ?? { slug, name: r.city!, state: r.state, count: 0 };
      cur.count += 1;
      counts.set(slug, cur);
    }

    const cities = Array.from(counts.values()).sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name, "pt-BR"),
    );
    return { ok: true as const, cities };
  });

export const listMarketplaceStates = createServerFn({ method: "GET" }).handler(async () => {
  const vertical = CURRENT_VERTICAL;
  const { supabase } = await import("@/integrations/supabase/client");

  const { data: rows, error } = await supabase
    .from("marketplace_shops")
    .select("state")
    .in("business_type", [...vertical.businessTypes])
    .not("state", "is", null)
    .limit(2000);

  if (error) return { ok: false as const, states: [] as MarketplaceState[] };

  const counts = new Map<string, number>();
  for (const r of (rows ?? []) as { state: string | null }[]) {
    const uf = (r.state ?? "").trim().toUpperCase();
    if (uf.length !== 2) continue;
    counts.set(uf, (counts.get(uf) ?? 0) + 1);
  }
  const states = Array.from(counts.entries())
    .map(([uf, count]) => ({ uf, count }))
    .sort((a, b) => b.count - a.count || a.uf.localeCompare(b.uf));
  return { ok: true as const, states };
});

export type MarketplaceService = {
  id: string;
  name: string;
  price: number | null;
  duration_minutes: number | null;
  category: string | null;
  segment: string | null;
};

export type MarketplaceProfessional = {
  id: string;
  name: string;
  photo_url: string | null;
  specialty: string | null;
  /** "<pasta pública>/<32 hex>.webp" no bucket público, ou null; vale antes de photo_url */
  foto_propria: string | null;
};

export type MarketplaceShopProfile = MarketplaceShop & {
  phone: string | null;
  instagram_url: string | null;
  website_url: string | null;
  business_hours: unknown;
  services: MarketplaceService[];
  professionals: MarketplaceProfessional[];
};

/**
 * Perfil público de um estabelecimento.
 *
 * Só lê views públicas. Um slug de outra vertical devolve `not_found` — o
 * deploy do Beleza não serve perfil de barbearia nem vice-versa, mesmo que
 * alguém descubra o slug.
 */
export const getMarketplaceShopProfile = createServerFn({ method: "GET" })
  .validator((data: unknown) => z.object({ slug: z.string().min(1).max(160) }).parse(data))
  .handler(async ({ data }) => {
    const vertical = CURRENT_VERTICAL;
    const { supabase } = await import("@/integrations/supabase/client");

    const { data: row, error } = await supabase
      .from("marketplace_shops")
      .select(SHOP_PROFILE_COLUMNS)
      .eq("slug", data.slug)
      .in("business_type", [...vertical.businessTypes])
      .maybeSingle();

    if (error) return { ok: false as const, reason: "load_failed" as const };
    if (!row || !row.id || !row.slug || !row.name) {
      return { ok: false as const, reason: "not_found" as const };
    }

    const shopId = row.id;
    const [statsRes, servicesRes, prosRes] = await Promise.all([
      supabase
        .from("marketplace_shop_stats")
        .select("avg_rating,reviews_count")
        .eq("shop_id", shopId)
        .maybeSingle(),
      supabase
        .from("public_services")
        .select("id,name,price,duration_minutes,category")
        .eq("shop_id", shopId)
        .eq("active", true)
        .order("name"),
      supabase
        .from("public_professionals")
        .select("id,name,photo_url,specialty,foto_propria")
        .eq("shop_id", shopId)
        .eq("active", true)
        .order("name"),
    ]);

    const services: MarketplaceService[] = (servicesRes.data ?? [])
      .filter((s) => !!s.id && !!s.name)
      .map((s) => ({
        id: s.id!,
        name: s.name!,
        price: s.price,
        duration_minutes: s.duration_minutes,
        category: s.category,
        segment: segmentForCategory(vertical, s.category),
      }));

    avisarLeituraAuxiliar("avaliações da loja", statsRes.error);
    avisarLeituraAuxiliar("serviços da loja", servicesRes.error);
    if (prosRes.error)
      console.error("[marketplace] profissionais da loja não carregaram", {
        shopId,
        code: prosRes.error.code,
      });
    // foto_propria entrou na view em 20261124002010 (os tipos gerados ainda não têm)
    type LinhaDoProfissional = {
      id: string | null;
      name: string | null;
      photo_url: string | null;
      specialty: string | null;
      foto_propria?: string | null;
    };
    const professionals: MarketplaceProfessional[] = (
      (prosRes.data ?? []) as unknown as LinhaDoProfissional[]
    )
      .filter((p) => !!p.id && !!p.name)
      .map((p) => ({
        id: p.id!,
        name: p.name!,
        photo_url: p.photo_url,
        specialty: p.specialty,
        foto_propria: p.foto_propria ?? null,
      }));

    const segments = Array.from(
      new Set(services.map((s) => s.segment).filter((s): s is string => !!s)),
    );

    const base: MarketplaceShop = {
      id: shopId,
      slug: row.slug,
      name: row.name,
      logo_url: row.logo_url,
      cover_url: row.cover_url,
      address: row.address,
      city: row.city,
      state: row.state,
      latitude: row.latitude,
      longitude: row.longitude,
      business_type: row.business_type ?? "",
      primary_color: row.primary_color,
      premium: !!row.marketplace_premium,
      avg_rating: Number(statsRes.data?.avg_rating ?? 0),
      reviews_count: Number(statsRes.data?.reviews_count ?? 0),
      segments,
    };

    const { resolveShopAssetsForRows } = await import("@/lib/loja/shop-asset-url.server");
    const [resolved] = (await resolveShopAssetsForRows([base])) as MarketplaceShop[];

    return {
      ok: true as const,
      shop: {
        ...(resolved ?? base),
        phone: row.phone,
        instagram_url: row.instagram_url,
        website_url: row.website_url,
        business_hours: row.business_hours,
        services,
        professionals,
      } satisfies MarketplaceShopProfile,
    };
  });
