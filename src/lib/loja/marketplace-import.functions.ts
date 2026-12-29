import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { montarLinhasDeHorario } from "@/lib/loja/horarios-do-marketplace";
import { RamosEscolhidos, ramosDoTexto } from "@/lib/loja/ramos-escolhidos";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";
import { valorEntreAspas } from "@/lib/comum/busca-segura";
import { sha256Hex, tokenAleatorioHex } from "@/lib/seguranca/hash-de-token";

/* ---------------- Mapping ---------------- */

const SYSTEM_FIELDS = [
  "name",
  "slug",
  "phone",
  "whatsapp",
  "email",
  "cnpj",
  "address",
  "neighborhood",
  "city",
  "state",
  "zip",
  "description",
  "rating",
  "instagram_url",
  "facebook_url",
  "website_url",
  "latitude",
  "longitude",
  "source_platform",
  "source_url",
  "services_json",
  "hours_json",
  "images_json",
  "ramos",
] as const;

type SystemField = (typeof SYSTEM_FIELDS)[number];

type MappedRow = Partial<Record<SystemField, string | null>>;

const slugify = (s: string) =>
  s
    .toString()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 60);

const RowSchema = z.record(z.string(), z.unknown());
const RowsSchema = z.array(RowSchema);

/* ---------------- Image sanitization ---------------- */

const FORBIDDEN_IMAGE_PATTERNS = [
  /appbarber/i,
  /\blogo\b/i,
  /\/logo[._-]/i,
  /placeholder/i,
  /\bdefault\b/i,
  /no[-_]?image/i,
  /sem[-_]?foto/i,
  /barber[-_]?dark/i,
  /\bavatar\b/i,
];

export function isPlaceholderImage(imageUrl?: string | null, altText?: string | null): boolean {
  const haystack = `${imageUrl ?? ""} ${altText ?? ""}`.trim();
  if (!haystack) return true;
  return FORBIDDEN_IMAGE_PATTERNS.some((rx) => rx.test(haystack));
}

function isRealPhotoUrl(url: string, alt?: string | null): boolean {
  if (!url || typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  return !isPlaceholderImage(trimmed, alt);
}

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

const ServiceSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().optional().nullable(),
  price: z.union([z.number(), z.string()]).optional().nullable(),
  duration_minutes: z.union([z.number(), z.string()]).optional().nullable(),
  category: z.string().optional().nullable(),
});

async function upsertServicesForShop(
  supabaseAdmin: { from: (t: string) => unknown },
  shopId: string,
  raw: string | null | undefined,
): Promise<{ ok: number; errors: string[] }> {
  const errors: string[] = [];
  const parsed = parseJsonArray<unknown>(raw);
  if (!parsed.length) return { ok: 0, errors };

  // Load existing names once
  const admin = supabaseAdmin as {
    from: (t: string) => {
      select: (c: string) => {
        eq: (c: string, v: string) => Promise<{ data: Array<{ id: string; name: string }> | null }>;
      };
      update: (p: Record<string, unknown>) => {
        eq: (c: string, v: string) => Promise<{ error: { message: string } | null }>;
      };
      insert: (p: Record<string, unknown>[]) => Promise<{ error: { message: string } | null }>;
    };
  };
  const { data: existing } = await admin.from("services").select("id,name").eq("shop_id", shopId);
  const byName = new Map<string, string>();
  (existing ?? []).forEach((s) => byName.set(s.name.trim().toLowerCase(), s.id));

  const toInsert: Record<string, unknown>[] = [];
  let ok = 0;

  for (let i = 0; i < parsed.length; i++) {
    try {
      const s = ServiceSchema.parse(parsed[i]);
      const priceNum =
        s.price === null || s.price === undefined ? 0 : Number(String(s.price).replace(",", "."));
      const durNum =
        s.duration_minutes === null || s.duration_minutes === undefined
          ? 30
          : Number(s.duration_minutes);
      const payload = {
        shop_id: shopId,
        name: s.name.slice(0, 120),
        description: s.description ?? null,
        price: Number.isFinite(priceNum) ? Math.max(0, priceNum) : 0,
        duration_minutes: Number.isFinite(durNum) && durNum > 0 ? Math.round(durNum) : 30,
        category: s.category ?? null,
        active: true,
      };
      const existingId = byName.get(s.name.trim().toLowerCase());
      if (existingId) {
        const { error } = await admin.from("services").update(payload).eq("id", existingId);
        if (error) {
          errors.push(`service[${i}] ${s.name}: ${error.message}`);
          continue;
        }
      } else {
        toInsert.push(payload);
        byName.set(s.name.trim().toLowerCase(), "_pending_");
      }
      ok++;
    } catch (e) {
      errors.push(`service[${i}]: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  if (toInsert.length) {
    const { error } = await admin.from("services").insert(toInsert);
    if (error) errors.push(`services insert: ${error.message}`);
  }

  return { ok, errors };
}

async function upsertHoursForShop(
  supabaseAdmin: { from: (t: string) => unknown },
  shopId: string,
  raw: string | null | undefined,
): Promise<{ ok: number; errors: string[]; seedDefault: boolean }> {
  const errors: string[] = [];
  const parsed = parseJsonArray<unknown>(raw);
  if (!parsed.length) return { ok: 0, errors, seedDefault: true };

  const { rows, erros } = montarLinhasDeHorario(shopId, parsed);
  errors.push(...erros);

  if (!rows.length) return { ok: 0, errors, seedDefault: true };

  const admin = supabaseAdmin as {
    from: (t: string) => {
      upsert: (
        p: unknown,
        opts: { onConflict: string },
      ) => Promise<{ error: { message: string } | null }>;
    };
  };
  const { error } = await admin
    .from("business_hours")
    .upsert(rows, { onConflict: "shop_id,weekday" });
  if (error) errors.push(`business_hours upsert: ${error.message}`);

  return { ok: rows.length, errors, seedDefault: false };
}

/* ---------------- Geocoding ---------------- */

async function geocode(opts: {
  cep?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
}): Promise<{ lat: number; lng: number } | null> {
  try {
    const clean = (opts.cep ?? "").replace(/\D/g, "");
    if (clean.length === 8) {
      const r = await fetch(`https://brasilapi.com.br/api/cep/v2/${clean}`);
      if (r.ok) {
        const j = await r.json();
        const lat = j?.location?.coordinates?.latitude;
        const lng = j?.location?.coordinates?.longitude;
        if (lat && lng) return { lat: Number(lat), lng: Number(lng) };
      }
    }
  } catch {
    /* fallthrough */
  }
  try {
    const q = [opts.address, opts.city, opts.state, "Brasil"].filter(Boolean).join(", ");
    if (!q || q.length < 5) return null;
    const r = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`,
      { headers: { "User-Agent": "dz23-marketplace-import" } },
    );
    if (!r.ok) return null;
    const arr = await r.json();
    if (Array.isArray(arr) && arr[0]?.lat && arr[0]?.lon) {
      return { lat: Number(arr[0].lat), lng: Number(arr[0].lon) };
    }
  } catch {
    /* ignore */
  }
  return null;
}

/* ---------------- Helpers ---------------- */

const toStr = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
};

const toNum = (v: string | null | undefined): number | null => {
  if (v === null || v === undefined) return null;
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : null;
};

function inferSourcePlatform(r: MappedRow): string | null {
  if (r.source_platform) return r.source_platform;
  const url = r.source_url ?? "";
  if (/appbarber/i.test(url)) return "appbarber";
  return null;
}

function mapRows(
  rows: Array<Record<string, unknown>>,
  mapping: Record<string, string>,
): MappedRow[] {
  return rows.map((row) => {
    const out: MappedRow = {};
    for (const [csvCol, sysField] of Object.entries(mapping)) {
      if (!sysField) continue;
      const field = sysField as SystemField;
      if (!SYSTEM_FIELDS.includes(field)) continue;
      out[field] = toStr(row[csvCol]);
    }
    return out;
  });
}

/** O arquivo diz o ramo de cada linha? Então vale o da linha, e linha sem ramo válido é recusada. */
const temColunaDeRamo = (mapping: Record<string, string>) =>
  Object.values(mapping).includes("ramos");

/* Fields that may be refreshed on a non-claimed match. */
function buildUpdatePatch(r: MappedRow): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (r.whatsapp) patch.whatsapp = r.whatsapp;
  if (r.phone) patch.phone = r.phone;
  if (r.description) patch.description = r.description;
  if (r.neighborhood) patch.neighborhood = r.neighborhood;
  if (r.address) patch.address = r.address;
  if (r.zip) patch.zip = r.zip;
  if (r.instagram_url) patch.instagram_url = r.instagram_url;
  if (r.facebook_url) patch.facebook_url = r.facebook_url;
  if (r.website_url) patch.website_url = r.website_url;
  const rating = toNum(r.rating ?? null);
  if (rating !== null) patch.rating = Math.max(0, Math.min(5, rating));
  const platform = inferSourcePlatform(r);
  if (platform) patch.source_platform = platform;
  if (r.source_url) patch.source_url = r.source_url;
  return patch;
}

/* ---------------- Preview ---------------- */

export const previewMarketplaceImport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        rows: RowsSchema,
        mapping: z.record(z.string(), z.string()),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const supabaseAdmin = await loadAdmin();
    const mapped = mapRows(data.rows, data.mapping);
    const ramoPorLinha = temColunaDeRamo(data.mapping);

    const sourceUrls = mapped.map((r) => r.source_url).filter((v): v is string => Boolean(v));
    const cnpjs = mapped.map((r) => r.cnpj).filter((v): v is string => Boolean(v));

    const dupSet = new Set<string>();
    if (sourceUrls.length || cnpjs.length) {
      const orParts: string[] = [];
      // valores do arquivo importado: aspas e barra escapadas (F24), senão uma
      // URL com aspas quebrava ou alterava a checagem de duplicadas
      if (sourceUrls.length)
        orParts.push(`source_url.in.(${sourceUrls.map(valorEntreAspas).join(",")})`);
      if (cnpjs.length) orParts.push(`cnpj.in.(${cnpjs.map(valorEntreAspas).join(",")})`);
      // pelo servidor: a sessão só enxerga os estabelecimentos dela e as duplicadas passavam por novas
      const { data: existing, error } = await supabaseAdmin
        .from("shops")
        .select("source_url,cnpj,name,city,state,claim_status")
        .or(orParts.join(","));
      if (error) {
        throw new Error(
          "Não foi possível conferir as duplicadas. Nada foi importado. Tente de novo.",
        );
      }
      (existing ?? []).forEach((e: Record<string, unknown>) => {
        if (e.source_url) dupSet.add(`u:${String(e.source_url)}`);
        if (e.cnpj) dupSet.add(`c:${String(e.cnpj)}`);
        if (e.name && e.city)
          dupSet.add(
            `k:${String(e.name).toLowerCase()}|${String(e.city).toLowerCase()}|${String(e.state ?? "").toLowerCase()}`,
          );
      });
    }

    let valid = 0,
      invalid = 0,
      duplicates = 0;
    for (const r of mapped) {
      const isDup =
        (r.source_url && dupSet.has(`u:${r.source_url}`)) ||
        (r.cnpj && dupSet.has(`c:${r.cnpj}`)) ||
        (r.name &&
          r.city &&
          dupSet.has(
            `k:${r.name.toLowerCase()}|${r.city.toLowerCase()}|${(r.state ?? "").toLowerCase()}`,
          ));
      // o ramo vem antes da duplicada, como na importação: a prévia conta o que ela vai recusar
      if (ramoPorLinha && !ramosDoTexto(r.ramos)) invalid++;
      else if (isDup) duplicates++;
      else if (!r.name || !r.city) invalid++;
      else valid++;
    }

    return { total: mapped.length, valid, invalid, duplicates, sample: mapped.slice(0, 5) };
  });

/* ---------------- Run ---------------- */

export const runMarketplaceImport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        rows: RowsSchema,
        mapping: z.record(z.string(), z.string()),
        filename: z.string().min(1),
        geocode: z.boolean().optional(),
        /** o ramo do lote, quando o arquivo não tem coluna de ramo */
        ramos: RamosEscolhidos.optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const ramoPorLinha = temColunaDeRamo(data.mapping);
    if (!ramoPorLinha && !data.ramos) {
      throw new Error("Escolha o ramo do lote ou aponte a coluna de ramo. Nada foi importado.");
    }
    const supabaseAdmin = await loadAdmin();

    const { data: imp, error: impErr } = await supabaseAdmin
      .from("marketplace_imports")
      .insert({
        created_by: context.userId,
        filename: data.filename,
        total_rows: data.rows.length,
        mapping: data.mapping,
        status: "running",
        // rótulo do REGISTRO da importação (não da loja: o importador não grava
        // business_type). NOT NULL sem padrão no banco (CHECK BARBER|BEAUTY); o
        // Brizu opera todos os ramos no motor de agenda "barbearia" → BARBER.
        // Sem isto a criação da importação falhava no banco.
        vertical: "BARBER",
      })
      .select("id")
      .single();
    if (impErr) throw new Error(impErr.message);
    const importId = imp.id;

    const mapped = mapRows(data.rows, data.mapping);

    let created = 0,
      updated = 0,
      duplicates = 0,
      ignored = 0,
      errors = 0,
      images_ignored = 0;
    const errorLog: Array<{ row: MappedRow; error: string }> = [];

    // Track within-batch dedup keys so two identical rows in the same file don't both insert.
    const batchSeen = new Set<string>();
    const keyOf = (r: MappedRow): string =>
      r.source_url
        ? `u:${r.source_url}`
        : r.cnpj
          ? `c:${r.cnpj}`
          : `k:${(r.name ?? "").toLowerCase()}|${(r.city ?? "").toLowerCase()}|${(r.state ?? "").toLowerCase()}`;

    for (const r of mapped) {
      try {
        if (!r.name) {
          errors++;
          errorLog.push({ row: r, error: "nome obrigatório" });
          continue;
        }
        if (!r.city) {
          errors++;
          errorLog.push({ row: r, error: "cidade obrigatória" });
          continue;
        }

        const ramos = ramoPorLinha ? ramosDoTexto(r.ramos) : data.ramos;
        if (!ramos) {
          errors++;
          errorLog.push({ row: r, error: "ramo ausente ou desconhecido" });
          continue;
        }

        const batchKey = keyOf(r);
        if (batchSeen.has(batchKey)) {
          duplicates++;
          continue;
        }
        batchSeen.add(batchKey);

        // Dedup: source_url > cnpj > name+city+state
        type ExistingShop = { id: string; claim_status: string | null };
        let existing: ExistingShop | null = null;
        if (r.source_url) {
          const { data: hit, error } = await supabaseAdmin
            .from("shops")
            .select("id, claim_status")
            .eq("source_url", r.source_url)
            .limit(1)
            .maybeSingle();
          if (error) throw new Error(`busca de duplicada: ${error.message}`);
          if (hit) existing = hit as unknown as ExistingShop;
        }
        if (!existing && r.cnpj) {
          const { data: hit, error } = await supabaseAdmin
            .from("shops")
            .select("id, claim_status")
            .eq("cnpj", r.cnpj)
            .limit(1)
            .maybeSingle();
          if (error) throw new Error(`busca de duplicada: ${error.message}`);
          if (hit) existing = hit as unknown as ExistingShop;
        }
        if (!existing) {
          // o nome vem do arquivo importado. Num filtro .ilike/.like os caracteres % _ *
          // do PostgREST virariam curinga (o * vira % antes do SQL, então nem escapar
          // resolve) e casariam OUTRO estabelecimento, que a importação sobrescreveria.
          // Buscamos os candidatos da cidade/estado por IGUALDADE e comparamos o nome
          // normalizado em memória, página a página para não perder a duplicada numa
          // cidade com muitos estabelecimentos.
          const alvo = r.name.trim().normalize("NFC").toLowerCase();
          const TAMANHO = 1000;
          for (let de = 0; !existing; de += TAMANHO) {
            const { data: pagina, error } = await supabaseAdmin
              .from("shops")
              .select("id, claim_status, name")
              .eq("city", r.city)
              .eq("state", r.state ?? "")
              .order("id")
              .range(de, de + TAMANHO - 1);
            if (error) throw new Error(`busca de duplicada: ${error.message}`);
            const linhas = pagina ?? [];
            const hit = linhas.find(
              (s) =>
                typeof s.name === "string" && s.name.trim().normalize("NFC").toLowerCase() === alvo,
            );
            if (hit) existing = { id: hit.id, claim_status: hit.claim_status } as ExistingShop;
            if (linhas.length < TAMANHO) break;
          }
        }

        if (existing) {
          // Rule 4: never overwrite a claimed shop.
          if (existing.claim_status === "claimed") {
            ignored++;
            continue;
          }
          const patch = buildUpdatePatch(r);
          if (Object.keys(patch).length > 0) {
            const { error: updErr } = await supabaseAdmin
              .from("shops")
              .update(patch as never)
              .eq("id", existing.id);
            if (updErr) {
              errors++;
              errorLog.push({ row: r, error: updErr.message });
              continue;
            }
          }
          // Still process services / hours so re-imports refresh catalog
          const sb = supabaseAdmin as unknown as { from: (t: string) => unknown };
          const svc = await upsertServicesForShop(sb, existing.id, r.services_json);
          const hrs = await upsertHoursForShop(sb, existing.id, r.hours_json);
          const rowErrs = [...svc.errors, ...hrs.errors];
          if (rowErrs.length) errorLog.push({ row: r, error: rowErrs.join(" | ") });
          if (Object.keys(patch).length === 0 && svc.ok === 0 && hrs.ok === 0) {
            duplicates++;
            continue;
          }
          updated++;
          continue;
        }

        // Geocode
        let lat = r.latitude ? Number(r.latitude) : null;
        let lng = r.longitude ? Number(r.longitude) : null;
        if (data.geocode && !lat) {
          const geo = await geocode({
            cep: r.zip,
            address: r.address,
            city: r.city,
            state: r.state,
          });
          if (geo) {
            lat = geo.lat;
            lng = geo.lng;
          }
        }

        // Parse images, filter AppBarber/placeholders (by url + alt)
        const rawImages = parseJsonArray<string | { url?: string; alt?: string }>(r.images_json);
        const realImages: string[] = [];
        for (const item of rawImages) {
          const url = typeof item === "string" ? item : (item?.url ?? "");
          const alt = typeof item === "string" ? null : (item?.alt ?? null);
          if (isRealPhotoUrl(url, alt)) realImages.push(url);
          else if (url) images_ignored++;
        }
        const hasRealPhotos = realImages.length > 0;
        const logoUrl = hasRealPhotos ? realImages[0] : null;
        const coverUrl = hasRealPhotos && realImages[1] ? realImages[1] : logoUrl;

        const slug = `${slugify(r.name)}-${Math.random().toString(36).slice(2, 6)}`;
        const phone = r.phone ?? r.whatsapp ?? null;
        const ratingNum = toNum(r.rating ?? null);
        const rating = ratingNum === null ? null : Math.max(0, Math.min(5, ratingNum));

        // estabelecimento só nasce pelo servidor: a API recusa o INSERT até do administrador
        const { data: createdRow, error: insErr } = await supabaseAdmin
          .from("shops")
          .insert({
            owner_id: context.userId,
            name: r.name,
            slug,
            ramos,
            ramos_a_confirmar: true,
            phone,
            whatsapp: r.whatsapp ?? null,
            email: r.email,
            cnpj: r.cnpj,
            address: r.address,
            neighborhood: r.neighborhood ?? null,
            city: r.city,
            state: r.state,
            zip: r.zip,
            description: r.description ?? null,
            rating,
            instagram_url: r.instagram_url,
            facebook_url: r.facebook_url,
            website_url: r.website_url,
            latitude: lat,
            longitude: lng,
            plan: "free",
            plan_status: "active",
            marketplace_visible: true,
            source: "csv_import",
            import_id: importId,
            source_platform: inferSourcePlatform(r),
            source_url: r.source_url ?? null,
            claim_status: "imported",
            has_real_photos: hasRealPhotos,
            photo_status: hasRealPhotos ? "pending_permission" : "missing",
            primary_image_type: hasRealPhotos ? "imported" : "default",
            logo_url: logoUrl,
            cover_url: coverUrl,
          })
          .select("id")
          .single();
        if (insErr || !createdRow) {
          errors++;
          errorLog.push({ row: r, error: insErr?.message ?? "insert_failed" });
          continue;
        }
        created++;
        const shopId = createdRow.id;

        // Seed business hours (per-row validation, never break batch)
        const sbAny = supabaseAdmin as unknown as { from: (t: string) => unknown };
        const hrs = await upsertHoursForShop(sbAny, shopId, r.hours_json);
        if (hrs.seedDefault) {
          await supabaseAdmin.rpc("seed_default_business_hours", { _shop_id: shopId });
        }
        if (hrs.errors.length) errorLog.push({ row: r, error: hrs.errors.join(" | ") });

        // Create services (per-row validation, never break batch)
        const svc = await upsertServicesForShop(sbAny, shopId, r.services_json);
        if (svc.errors.length) errorLog.push({ row: r, error: svc.errors.join(" | ") });

        // Insert remaining real images as shop_photos
        if (realImages.length > 1) {
          const photos = realImages.slice(0, 12).map((url, i) => ({
            shop_id: shopId,
            url,
            sort_order: i,
            category: "ambiente" as const,
          }));
          await supabaseAdmin.from("shop_photos").insert(photos);
        }
      } catch (e) {
        errors++;
        errorLog.push({ row: r, error: e instanceof Error ? e.message : String(e) });
      }
    }

    const { error: erroFim } = await supabaseAdmin
      .from("marketplace_imports")
      .update({
        success_rows: created,
        updated_rows: updated,
        duplicate_rows: duplicates,
        ignored_rows: ignored,
        error_rows: errors,
        errors: errorLog.slice(0, 100),
        status: "completed",
      })
      .eq("id", importId);
    if (erroFim) {
      throw new Error(
        `Importação feita (${created} criados, ${updated} atualizados), mas o histórico não foi atualizado e mostra "em andamento". Não importe o arquivo de novo.`,
      );
    }

    return {
      import_id: importId,
      created,
      updated,
      duplicates,
      ignored,
      errors,
      ignored_placeholder_image: images_ignored,
    };
  });

/* ---------------- History / rollback ---------------- */

export const listMarketplaceImports = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context);
    const supabaseAdmin = await loadAdmin();
    const { data, error } = await supabaseAdmin
      .from("marketplace_imports")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw new Error(error.message);
    return { imports: data ?? [] };
  });

export const rollbackMarketplaceImport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ import_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const supabaseAdmin = await loadAdmin();
    // só as que ninguém recebeu nem reivindicou: a conta de um dono nunca é apagada aqui
    const { count: removidas, error } = await supabaseAdmin
      .from("shops")
      .delete({ count: "exact" })
      .eq("import_id", data.import_id)
      .eq("claim_status", "imported");
    if (error || removidas === null) {
      throw new Error("A importação NÃO foi desfeita. Nada foi removido. Tente de novo.");
    }
    if (removidas === 0) {
      const { data: restantes, error: erroRestantes } = await supabaseAdmin
        .from("shops")
        .select("id")
        .eq("import_id", data.import_id)
        .limit(1);
      if (erroRestantes) {
        throw new Error(
          "Nada foi removido, e não foi possível conferir o que resta desta importação. Tente de novo.",
        );
      }
      // sem nenhum restante, falta só o histórico (uma tentativa anterior removeu e não o gravou)
      if (restantes.length > 0) {
        throw new Error(
          "Nada foi removido: os estabelecimentos desta importação já têm convite ou dono. Revogue o convite ou exclua cada um em Empresas.",
        );
      }
    }
    const { data: marcada, error: erroMarca } = await supabaseAdmin
      .from("marketplace_imports")
      .update({ status: "rolled_back" })
      .eq("id", data.import_id)
      .select("id")
      .maybeSingle();
    return { removed: removidas, marcada: !erroMarca && !!marcada };
  });

/* ---------------- Claim invites ---------------- */

type ClaimableShop = { id: string; name: string; slug: string; claim_status: string | null };

async function issueInviteForShop(
  supabaseAdmin: Awaited<ReturnType<typeof loadAdmin>>,
  shop: ClaimableShop,
  userId: string,
  expiresAt: string,
  sentTo: string | null,
): Promise<{ token: string; claim_url: string }> {
  // a rotina encerra o convite anterior, grava o novo e recusa loja que já tem dona, tudo junto
  const token = tokenAleatorioHex();
  const { error } = await supabaseAdmin.rpc("brizu_emitir_convite_de_posse", {
    _shop_id: shop.id,
    _token_hash: await sha256Hex(token),
    _expira_em: expiresAt,
    _ator: userId,
    _enviado_para: sentTo ?? undefined,
  });
  if (error) throw new Error(error.message);
  return { token, claim_url: `/reivindicar/convite/${token}` };
}

async function loadAdmin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

/** List shops eligible for claim (imported/invited) — optionally filtered by import. */
export const listClaimableShops = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        import_id: z.string().uuid().optional(),
        limit: z.number().int().min(1).max(500).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const supabaseAdmin = await loadAdmin();
    let q = supabaseAdmin
      .from("shops")
      .select(
        "id, name, city, state, phone, whatsapp, source_url, claim_status, claimed_at, import_id, created_at",
      )
      .in("claim_status", ["imported", "invited"])
      .order("created_at", { ascending: false })
      .limit(data.limit ?? 200);
    if (data.import_id) q = q.eq("import_id", data.import_id);
    const { data: shops, error } = await q;
    if (error) throw new Error(error.message);

    const ids = (shops ?? []).map((s) => s.id);
    const invitesByShop = new Map<
      string,
      { status: string; expires_at: string; updated_at: string }
    >();
    if (ids.length) {
      const { data: invs } = await supabaseAdmin
        .from("shop_claim_invites")
        .select("shop_id, status, expires_at, updated_at")
        .in("shop_id", ids)
        .order("updated_at", { ascending: false });
      for (const inv of invs ?? []) {
        if (!invitesByShop.has(inv.shop_id)) {
          invitesByShop.set(inv.shop_id, {
            status: inv.status,
            expires_at: inv.expires_at,
            updated_at: inv.updated_at,
          });
        }
      }
    }
    return {
      shops: (shops ?? []).map((s) => ({
        ...s,
        invite: invitesByShop.get(s.id) ?? null,
      })),
    };
  });

/** Generate (or regenerate) a claim invite for a single shop. Revokes prior active invites. */
export const generateClaimInviteForShop = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        shop_id: z.string().uuid(),
        expires_days: z.number().int().min(1).max(180).optional(),
        sent_to: z.string().max(200).optional().nullable(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const supabaseAdmin = await loadAdmin();
    const { data: shop, error } = await supabaseAdmin
      .from("shops")
      .select("id, name, slug, claim_status")
      .eq("id", data.shop_id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!shop) throw new Error("shop_not_found");
    if (shop.claim_status === "claimed") throw new Error("shop_already_claimed");
    if (shop.claim_status !== "imported" && shop.claim_status !== "invited") {
      throw new Error("shop_not_eligible");
    }

    const expires = new Date(Date.now() + (data.expires_days ?? 30) * 86400000).toISOString();
    const issued = await issueInviteForShop(
      supabaseAdmin,
      shop as ClaimableShop,
      context.userId,
      expires,
      data.sent_to ?? null,
    );
    return {
      shop_id: shop.id,
      name: shop.name,
      slug: shop.slug,
      claim_url: issued.claim_url,
      token: issued.token, // only opportunity to surface the raw token
      expires_at: expires,
    };
  });

/** Revoke the active claim invite for a shop. */
export const revokeClaimInviteForShop = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ shop_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const supabaseAdmin = await loadAdmin();
    const { data: revogados, error } = await supabaseAdmin.rpc("brizu_revogar_convite_de_posse", {
      _shop_id: data.shop_id,
    });
    if (error) throw new Error(error.message);
    return { revoked: revogados };
  });

/** Bulk-generate invites for multiple shops; skips claimed/non-eligible. */
export const bulkGenerateClaimInvites = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        shop_ids: z.array(z.string().uuid()).min(1).max(500),
        expires_days: z.number().int().min(1).max(180).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const supabaseAdmin = await loadAdmin();
    const { data: shops, error } = await supabaseAdmin
      .from("shops")
      .select("id, name, slug, claim_status")
      .in("id", data.shop_ids);
    if (error) throw new Error(error.message);

    const expires = new Date(Date.now() + (data.expires_days ?? 30) * 86400000).toISOString();
    const invites: Array<{ shop_id: string; name: string; slug: string; claim_url: string }> = [];
    let skipped = 0;
    for (const s of shops ?? []) {
      if (s.claim_status !== "imported" && s.claim_status !== "invited") {
        skipped++;
        continue;
      }
      try {
        const issued = await issueInviteForShop(
          supabaseAdmin,
          s as ClaimableShop,
          context.userId,
          expires,
          null,
        );
        invites.push({ shop_id: s.id, name: s.name, slug: s.slug, claim_url: issued.claim_url });
      } catch {
        skipped++;
      }
    }
    return { generated: invites.length, skipped, invites };
  });

export const generateClaimInvitesForImport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        import_id: z.string().uuid(),
        expires_days: z.number().int().min(1).max(180).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const supabaseAdmin = await loadAdmin();
    const { data: shops, error } = await supabaseAdmin
      .from("shops")
      .select("id, name, slug, claim_status")
      .eq("import_id", data.import_id)
      .in("claim_status", ["imported", "invited"]);
    if (error) throw new Error(error.message);

    const expires = new Date(Date.now() + (data.expires_days ?? 30) * 86400000).toISOString();
    const out: Array<{ shop_id: string; name: string; slug: string; claim_url: string }> = [];
    for (const s of shops ?? []) {
      try {
        const issued = await issueInviteForShop(
          supabaseAdmin,
          s as ClaimableShop,
          context.userId,
          expires,
          null,
        );
        out.push({ shop_id: s.id, name: s.name, slug: s.slug, claim_url: issued.claim_url });
      } catch {
        /* skip individual failures */
      }
    }
    return { generated: out.length, invites: out };
  });

/* ---------------- AppBarber bulk import ---------------- */

const AppBarberRowSchema = z.object({
  url: z.string().url(),
  path: z.string().optional().nullable(),
  text: z.string().min(1),
});

export const runAppBarberImport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        rows: z.array(AppBarberRowSchema).min(1).max(200),
        filename: z.string().min(1),
        offset: z.number().int().min(0).default(0),
        enrich: z.boolean().default(true),
        import_id: z.string().uuid().optional(),
        ramos: RamosEscolhidos,
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const { parseAppBarberText } = await import("@/lib/loja/appbarber-parse");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Reuse or create one umbrella import record for this batch series.
    let importId = data.import_id;
    if (!importId) {
      const { data: imp, error: impErr } = await supabaseAdmin
        .from("marketplace_imports")
        .insert({
          created_by: context.userId,
          filename: data.filename,
          total_rows: data.rows.length,
          mapping: { source: "appbarber-csv" },
          status: "running",
          vertical: "BARBER",
        })
        .select("id")
        .single();
      if (impErr || !imp) throw new Error(impErr?.message ?? "import_insert_failed");
      importId = imp.id as string;
    }

    let created = 0,
      duplicates = 0,
      errors = 0,
      skipped_non_br = 0,
      skipped_unparsed = 0,
      with_photo = 0,
      without_photo = 0;
    const errorLog: Array<{ url: string; error: string }> = [];

    for (const row of data.rows) {
      try {
        const parsed = parseAppBarberText(row.text);
        if (!parsed || !parsed.name) {
          skipped_unparsed++;
          continue;
        }
        if (!parsed.isBrazil || !parsed.city || !parsed.state) {
          skipped_non_br++;
          continue;
        }

        // Dedup by source_url (canonical key).
        const { data: existing } = await supabaseAdmin
          .from("shops")
          .select("id")
          .eq("source_url", row.url)
          .maybeSingle();
        if (existing) {
          duplicates++;
          continue;
        }

        const slug = `${slugify(parsed.name)}-${Math.random().toString(36).slice(2, 6)}`;

        // Best-effort photo enrichment (AppBarber is behind anti-bot, most calls fail).
        let logoPath: string | null = null;
        let coverPath: string | null = null;
        let extraPhotos: Array<{
          shop_id: string;
          url: string;
          storage_path: string;
          sort_order: number;
          category: "ambiente";
        }> = [];
        if (data.enrich) {
          try {
            const { scrapeAndUploadAppBarberPhotos } =
              await import("@/lib/loja/appbarber-scrape.server");
            const photos = await scrapeAndUploadAppBarberPhotos({ profileUrl: row.url, slug });
            if (photos.length > 0) {
              logoPath = photos[0].storagePath;
              coverPath = photos[1]?.storagePath ?? photos[0].storagePath;
              extraPhotos = photos.slice(2).map((p) => ({
                shop_id: "",
                url: p.storagePath,
                storage_path: p.storagePath,
                sort_order: p.sortOrder,
                category: "ambiente" as const,
              }));
            }
          } catch {
            /* enrichment best-effort */
          }
        }
        const hasRealPhotos = !!logoPath;
        if (hasRealPhotos) with_photo++;
        else without_photo++;

        const { data: createdRow, error: insErr } = await supabaseAdmin
          .from("shops")
          .insert({
            owner_id: context.userId,
            name: parsed.name,
            slug,
            ramos: data.ramos,
            ramos_a_confirmar: true,
            address: parsed.address,
            neighborhood: parsed.neighborhood,
            city: parsed.city,
            state: parsed.state,
            zip: parsed.zip,
            rating: parsed.rating !== null ? Math.max(0, Math.min(5, parsed.rating)) : null,
            latitude: null,
            longitude: null,
            plan: "free",
            plan_status: "active",
            marketplace_visible: true,
            source: "csv_import",
            import_id: importId,
            source_platform: "appbarber",
            source_url: row.url,
            claim_status: "imported",
            has_real_photos: hasRealPhotos,
            photo_status: hasRealPhotos ? "imported" : "missing",
            primary_image_type: hasRealPhotos ? "imported" : "default",
            logo_url: logoPath,
            cover_url: coverPath,
          })
          .select("id")
          .single();
        if (insErr || !createdRow) {
          errors++;
          errorLog.push({ url: row.url, error: insErr?.message ?? "insert_failed" });
          continue;
        }

        // Seed default hours for the new shop.
        await supabaseAdmin.rpc("seed_default_business_hours", { _shop_id: createdRow.id });

        if (extraPhotos.length) {
          const payload = extraPhotos.map((p) => ({ ...p, shop_id: createdRow.id }));
          await supabaseAdmin.from("shop_photos").insert(payload);
        }

        created++;
      } catch (e) {
        errors++;
        errorLog.push({ url: row.url, error: e instanceof Error ? e.message : String(e) });
      }
    }

    // Update umbrella import counters incrementally.
    const { data: current } = await supabaseAdmin
      .from("marketplace_imports")
      .select("success_rows, duplicate_rows, error_rows, ignored_rows, errors")
      .eq("id", importId)
      .single();
    const prevErrors = Array.isArray((current as { errors?: unknown[] } | null)?.errors)
      ? ((current as { errors: unknown[] }).errors as Array<{ url: string; error: string }>)
      : [];
    await supabaseAdmin
      .from("marketplace_imports")
      .update({
        success_rows: (current?.success_rows ?? 0) + created,
        duplicate_rows: (current?.duplicate_rows ?? 0) + duplicates,
        ignored_rows: (current?.ignored_rows ?? 0) + skipped_non_br + skipped_unparsed,
        error_rows: (current?.error_rows ?? 0) + errors,
        errors: [...prevErrors, ...errorLog].slice(0, 200),
        status: "running",
      })
      .eq("id", importId);

    return {
      import_id: importId,
      processed: data.rows.length,
      created,
      duplicates,
      errors,
      skipped_non_br,
      skipped_unparsed,
      with_photo,
      without_photo,
      next_offset: data.offset + data.rows.length,
      log: errorLog.slice(0, 20),
    };
  });

/** Finalize the umbrella import after the last batch (UI flips status). */
export const finalizeAppBarberImport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ import_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin
      .from("marketplace_imports")
      .update({ status: "completed" })
      .eq("id", data.import_id);
    return { ok: true };
  });
