import { jsonOu } from "@/integrations/supabase/types-helpers";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Json } from "@/integrations/supabase/types";

// ============================================================
// Verticais Beleza (§22 Hair / §23 Aesthetics / §24 Nails / §25 Eye)
// + Before/After metadata (§26) + Consent (§27).
// Histórico IMUTÁVEL no banco (trigger guard_immutable); clone/reuse
// cria nova versão. Reutiliza Clients/Services Core — nunca paralelos.
// IDs/timestamps/versions são autoridade do servidor.
// ============================================================

const uuid = z.string().uuid();
const jsonVal = z.custom<Json>();
const VERTICAL_PROFILES = ["hair", "nails", "lash", "brow"] as const;
type ProfileVertical = (typeof VERTICAL_PROFILES)[number];
const PROFILE_TABLE: Record<
  ProfileVertical,
  "hair_profiles" | "nail_profiles" | "lash_profiles" | "brow_profiles"
> = {
  hair: "hair_profiles",
  nails: "nail_profiles",
  lash: "lash_profiles",
  brow: "brow_profiles",
};
const MIME_ALLOWLIST = ["image/jpeg", "image/png", "image/webp"] as const;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024; // §26 size limit

/** §22-25: perfil do cliente por vertical (mutável — 1 por cliente/tenant). */
export const getVerticalProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; clientId: string; vertical: ProfileVertical }) =>
    z.object({ shopId: uuid, clientId: uuid, vertical: z.enum(VERTICAL_PROFILES) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase
      .from(PROFILE_TABLE[data.vertical])
      .select("*")
      .eq("shop_id", data.shopId)
      .eq("client_id", data.clientId)
      .maybeSingle();
    if (error) throw error;
    return { profile: row };
  });

/** Cria/atualiza perfil da vertical (upsert por shop+client). */
export const upsertVerticalProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      clientId: string;
      vertical: ProfileVertical;
      fields: Record<string, string | null>;
      allergies?: Json;
      notes?: string | null;
    }) =>
      z
        .object({
          shopId: uuid,
          clientId: uuid,
          vertical: z.enum(VERTICAL_PROFILES),
          fields: z.record(z.string(), z.string().max(120).nullable()),
          allergies: jsonVal.optional(),
          notes: z.string().max(4000).nullable().optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const table = PROFILE_TABLE[data.vertical];
    const allowed =
      data.vertical === "hair"
        ? ["hair_type", "texture", "porosity", "density", "scalp_condition"]
        : data.vertical === "nails"
          ? ["nail_condition", "shape"]
          : data.vertical === "lash"
            ? ["lash_condition"]
            : ["brow_condition"];
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    for (const key of allowed) if (key in data.fields) patch[key] = data.fields[key];
    if (data.allergies !== undefined) patch.allergies = data.allergies;
    if (data.notes !== undefined) patch.notes = data.notes;

    const { data: existing, error: eErr } = await context.supabase
      .from(table)
      .select("id")
      .eq("shop_id", data.shopId)
      .eq("client_id", data.clientId)
      .maybeSingle();
    if (eErr) throw eErr;

    if (existing) {
      // patch com campos validados no servidor (allowed por vertical); as 4 tabelas
      // de perfil compartilham o shape comum — cast pontual para o upsert genérico.
      const { error } = await context.supabase
        .from(table)
        .update(patch as never)
        .eq("id", existing.id)
        .eq("shop_id", data.shopId);
      if (error) throw error;
      return { ok: true as const, code: "PROFILE_UPDATED", profileId: existing.id };
    }
    const { data: row, error } = await context.supabase
      .from(table)
      .insert({
        shop_id: data.shopId,
        client_id: data.clientId,
        created_by: context.userId,
        ...patch,
      })
      .select("id")
      .single();
    if (error) throw error;
    return { ok: true as const, code: "PROFILE_CREATED", profileId: row.id };
  });

/** §22: histórico químico — append-only (imutável no banco). */
export const addChemicalHistoryEntry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      clientId: string;
      category: string;
      productName: string;
      performedAt?: string;
      notes?: string;
    }) =>
      z
        .object({
          shopId: uuid,
          clientId: uuid,
          category: z.string().min(2).max(60),
          productName: z.string().min(2).max(120),
          performedAt: z.string().datetime().optional(),
          notes: z.string().max(2000).optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase
      .from("chemical_history")
      .insert({
        shop_id: data.shopId,
        client_id: data.clientId,
        category: data.category,
        product_name: data.productName,
        performed_at: data.performedAt ?? new Date().toISOString(),
        notes: data.notes ?? null,
        recorded_by: context.userId,
      })
      .select("id, created_at")
      .single();
    if (error) throw error;
    return {
      ok: true as const,
      code: "HISTORY_RECORDED",
      entryId: row.id,
      createdAt: row.created_at,
    };
  });

/** §22: fórmulas de cor — cria nova OU clona (nova versão; original intacta). */
export const saveColorFormula = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      clientId: string;
      name?: string;
      components?: Json;
      notes?: string;
      cloneFromId?: string;
    }) =>
      z
        .object({
          shopId: uuid,
          clientId: uuid,
          name: z.string().min(2).max(120).optional(),
          components: jsonVal.optional(),
          notes: z.string().max(2000).optional(),
          cloneFromId: uuid.optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    let base: { name: string; components: Json; notes: string | null } | null = null;
    let clonedFrom: string | null = null;
    if (data.cloneFromId) {
      const { data: src, error } = await context.supabase
        .from("color_formulas")
        .select("name, components, notes")
        .eq("id", data.cloneFromId)
        .eq("shop_id", data.shopId)
        .maybeSingle();
      if (error) throw error;
      if (!src) return { ok: false as const, code: "NOT_FOUND" };
      base = { name: src.name, components: src.components, notes: src.notes };
      clonedFrom = data.cloneFromId;
    }
    const name = data.name ?? base?.name;
    if (!name) return { ok: false as const, code: "VALIDATION_ERROR" };
    const components = data.components ?? base?.components ?? ([] as Json);

    // próxima versão server-authority (histórico imutável)
    const { data: last, error: vErr } = await context.supabase
      .from("color_formulas")
      .select("version")
      .eq("shop_id", data.shopId)
      .eq("client_id", data.clientId)
      .eq("name", name)
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (vErr) throw vErr;

    const { data: row, error } = await context.supabase
      .from("color_formulas")
      .insert({
        shop_id: data.shopId,
        client_id: data.clientId,
        name,
        components: jsonOu(components, []),
        notes: data.notes ?? base?.notes ?? null,
        version: (last?.version ?? 0) + 1,
        cloned_from: clonedFrom,
        created_by: context.userId,
      })
      .select("id, version")
      .single();
    if (error) throw error;
    return {
      ok: true as const,
      code: clonedFrom ? "FORMULA_CLONED" : "FORMULA_CREATED",
      formulaId: row.id,
      version: row.version,
    };
  });

/** §22: RecommendedReturn — integração com agenda. */
export const addRecommendedReturn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      clientId: string;
      recommendedFor: string;
      reason?: string;
      appointmentId?: string;
    }) =>
      z
        .object({
          shopId: uuid,
          clientId: uuid,
          recommendedFor: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          reason: z.string().max(500).optional(),
          appointmentId: uuid.optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase
      .from("recommended_returns")
      .insert({
        shop_id: data.shopId,
        client_id: data.clientId,
        recommended_for: data.recommendedFor,
        reason: data.reason ?? null,
        appointment_id: data.appointmentId ?? null,
        created_by: context.userId,
      })
      .select("id")
      .single();
    if (error) throw error;
    return { ok: true as const, code: "RETURN_RECOMMENDED", returnId: row.id };
  });

/** §27: consentimento tipado — accept/revoke append-only (audit trail).
 *  Nunca inventa texto legal: documentReference/documentVersion vêm da configuração. */
export const recordConsent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      clientId: string;
      consentType: "procedure" | "internal_photo" | "marketing";
      action: "accept" | "revoke";
      documentReference?: string;
      documentVersion?: string;
      expiresAt?: string;
      notes?: string;
    }) =>
      z
        .object({
          shopId: uuid,
          clientId: uuid,
          consentType: z.enum(["procedure", "internal_photo", "marketing"]),
          action: z.enum(["accept", "revoke"]),
          documentReference: z.string().min(2).max(120).optional(),
          documentVersion: z.string().min(1).max(40).optional(),
          expiresAt: z.string().datetime().optional(),
          notes: z.string().max(500).optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    // linha mais recente do tipo = estado atual
    const { data: latest, error: lErr } = await context.supabase
      .from("client_consents")
      .select("id, status, document_reference, document_version")
      .eq("shop_id", data.shopId)
      .eq("client_id", data.clientId)
      .eq("consent_type", data.consentType)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (lErr) throw lErr;
    const isActive = latest?.status === "accepted";

    if (data.action === "accept") {
      if (isActive) return { ok: false as const, code: "ALREADY_ACCEPTED" };
      if (!data.documentReference || !data.documentVersion)
        return { ok: false as const, code: "DOCUMENT_REQUIRED" };
      const { data: row, error } = await context.supabase
        .from("client_consents")
        .insert({
          shop_id: data.shopId,
          client_id: data.clientId,
          consent_type: data.consentType,
          document_reference: data.documentReference,
          document_version: data.documentVersion,
          status: "accepted",
          accepted_at: new Date().toISOString(),
          expires_at: data.expiresAt ?? null,
          actor_user_id: context.userId,
          notes: data.notes ?? null,
        })
        .select("id")
        .single();
      if (error) throw error;
      return { ok: true as const, code: "CONSENT_ACCEPTED", consentId: row.id };
    }

    if (!isActive || !latest) return { ok: false as const, code: "NOT_ACCEPTED" };
    const { data: row, error } = await context.supabase
      .from("client_consents")
      .insert({
        shop_id: data.shopId,
        client_id: data.clientId,
        consent_type: data.consentType,
        document_reference: latest.document_reference,
        document_version: latest.document_version,
        status: "revoked",
        revoked_at: new Date().toISOString(),
        supersedes_id: latest.id,
        actor_user_id: context.userId,
        notes: data.notes ?? null,
      })
      .select("id")
      .single();
    if (error) throw error;
    return { ok: true as const, code: "CONSENT_REVOKED", consentId: row.id };
  });

/** §27: estado ativo por tipo (frontend apresenta documento do backend). */
export const getActiveConsents = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; clientId: string }) =>
    z.object({ shopId: uuid, clientId: uuid }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase
      .from("client_consents")
      .select(
        "consent_type, status, accepted_at, revoked_at, expires_at, document_reference, document_version, created_at",
      )
      .eq("shop_id", data.shopId)
      .eq("client_id", data.clientId)
      .order("created_at", { ascending: false });
    if (error) throw error;
    type ConsentRow = {
      consent_type: string;
      status: string;
      accepted_at: string | null;
      revoked_at: string | null;
      expires_at: string | null;
      document_reference: string;
      document_version: string;
      created_at: string;
    };
    const latestByType: Record<string, ConsentRow> = {};
    for (const r of (rows ?? []) as ConsentRow[]) {
      if (!latestByType[r.consent_type]) latestByType[r.consent_type] = r;
    }
    return {
      consents: Object.entries(latestByType).map(([type, row]) => ({
        consentType: type,
        active:
          row.status === "accepted" && (!row.expires_at || new Date(row.expires_at) > new Date()),
        ...row,
      })),
    };
  });

/** §23: anamnese — append-only. */
export const saveAnamnesis = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; clientId: string; answers: Json }) =>
    z.object({ shopId: uuid, clientId: uuid, answers: jsonVal }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase
      .from("aesthetic_anamnesis")
      .insert({
        shop_id: data.shopId,
        client_id: data.clientId,
        answers: jsonOu(data.answers, {}),
        performed_by: context.userId,
      })
      .select("id, performed_at")
      .single();
    if (error) throw error;
    return {
      ok: true as const,
      code: "ANAMNESIS_RECORDED",
      anamnesisId: row.id,
      performedAt: row.performed_at,
    };
  });

/** §23: registro de procedimento — exige consentimento "procedure" ativo. */
export const recordProcedure = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      clientId: string;
      appointmentId?: string;
      serviceId?: string;
      protocolTemplateId?: string;
      notes?: string;
    }) =>
      z
        .object({
          shopId: uuid,
          clientId: uuid,
          appointmentId: uuid.optional(),
          serviceId: uuid.optional(),
          protocolTemplateId: uuid.optional(),
          notes: z.string().max(4000).optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    // RBAC estrito p/ dado sensível: consentimento de procedimento ativo.
    const { data: consents, error: cErr } = await context.supabase
      .from("client_consents")
      .select("status, expires_at")
      .eq("shop_id", data.shopId)
      .eq("client_id", data.clientId)
      .eq("consent_type", "procedure")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (cErr) throw cErr;
    const consentActive =
      consents?.status === "accepted" &&
      (!consents.expires_at || new Date(consents.expires_at) > new Date());
    if (!consentActive) return { ok: false as const, code: "PROCEDURE_CONSENT_REQUIRED" };

    const { count: total, error: sErr } = await context.supabase
      .from("procedure_records")
      .select("id", { count: "exact", head: true })
      .eq("shop_id", data.shopId)
      .eq("client_id", data.clientId);
    if (sErr) throw sErr;

    const { data: row, error } = await context.supabase
      .from("procedure_records")
      .insert({
        shop_id: data.shopId,
        client_id: data.clientId,
        appointment_id: data.appointmentId ?? null,
        service_id: data.serviceId ?? null,
        protocol_template_id: data.protocolTemplateId ?? null,
        session_number: (total ?? 0) + 1,
        notes: data.notes ?? null,
        recorded_by: context.userId,
      })
      .select("id, session_number")
      .single();
    if (error) throw error;
    return {
      ok: true as const,
      code: "PROCEDURE_RECORDED",
      procedureId: row.id,
      sessionNumber: row.session_number,
    };
  });

/** §26: metadata de foto before/after — path gerado pelo servidor
 *  (frontend NUNCA controla path); mime allowlist + size limit. */
export const registerBeforeAfterPhoto = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      clientId: string;
      phase: "before" | "after";
      mimeType: (typeof MIME_ALLOWLIST)[number];
      sizeBytes: number;
      appointmentId?: string;
      procedureRecordId?: string;
      metadata?: Json;
    }) =>
      z
        .object({
          shopId: uuid,
          clientId: uuid,
          phase: z.enum(["before", "after"]),
          mimeType: z.enum(MIME_ALLOWLIST),
          sizeBytes: z.number().int().min(1).max(MAX_PHOTO_BYTES),
          appointmentId: uuid.optional(),
          procedureRecordId: uuid.optional(),
          metadata: jsonVal.optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const ext =
      data.mimeType === "image/png" ? "png" : data.mimeType === "image/webp" ? "webp" : "jpg";
    const fileId = globalThis.crypto.randomUUID();
    // servidor gera o path: {shop}/{client}/{phase}/{uuid}.{ext}
    const storagePath = `${data.shopId}/${data.clientId}/${data.phase}/${fileId}.${ext}`;
    const { data: row, error } = await context.supabase
      .from("before_after_photos")
      .insert({
        shop_id: data.shopId,
        client_id: data.clientId,
        appointment_id: data.appointmentId ?? null,
        procedure_record_id: data.procedureRecordId ?? null,
        phase: data.phase,
        storage_path: storagePath,
        mime_type: data.mimeType,
        size_bytes: data.sizeBytes,
        metadata: jsonOu(data.metadata, {}),
        uploaded_by: context.userId,
      })
      .select("id, storage_path")
      .single();
    if (error) throw error;
    return {
      ok: true as const,
      code: "PHOTO_REGISTERED",
      photoId: row.id,
      bucket: "before-after",
      storagePath: row.storage_path,
    };
  });

/** §25: mappings lash/brow — imutáveis; clone/reuse cria nova versão. */
export const saveVerticalMapping = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      clientId: string;
      kind: "lash" | "brow";
      mapping?: Json;
      cloneFromId?: string;
    }) =>
      z
        .object({
          shopId: uuid,
          clientId: uuid,
          kind: z.enum(["lash", "brow"]),
          mapping: jsonVal.optional(),
          cloneFromId: uuid.optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const table = data.kind === "lash" ? ("lash_mappings" as const) : ("brow_mappings" as const);
    let mapping: Json | undefined = data.mapping;
    let clonedFrom: string | null = null;
    if (data.cloneFromId) {
      const { data: src, error } = await context.supabase
        .from(table)
        .select("mapping")
        .eq("id", data.cloneFromId)
        .eq("shop_id", data.shopId)
        .maybeSingle();
      if (error) throw error;
      if (!src) return { ok: false as const, code: "NOT_FOUND" };
      mapping = mapping ?? src.mapping;
      clonedFrom = data.cloneFromId;
    }
    if (mapping === undefined) return { ok: false as const, code: "VALIDATION_ERROR" };

    const { data: last, error: vErr } = await context.supabase
      .from(table)
      .select("version")
      .eq("shop_id", data.shopId)
      .eq("client_id", data.clientId)
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (vErr) throw vErr;

    const { data: row, error } = await context.supabase
      .from(table)
      .insert({
        shop_id: data.shopId,
        client_id: data.clientId,
        mapping: jsonOu(mapping, {}),
        version: (last?.version ?? 0) + 1,
        cloned_from: clonedFrom,
        created_by: context.userId,
      })
      .select("id, version")
      .single();
    if (error) throw error;
    return {
      ok: true as const,
      code: clonedFrom ? "MAPPING_CLONED" : "MAPPING_CREATED",
      mappingId: row.id,
      version: row.version,
    };
  });

/** §24/§25: registro de atendimento da vertical (nails/lash/brow) — imutável.
 *  Nails suporta extensão + maintenance (metadata + maintenance_due_at). */
export const recordVerticalService = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      clientId: string;
      vertical: "nails" | "lash" | "brow";
      appointmentId?: string;
      serviceId?: string;
      mappingId?: string;
      metadata?: Json;
      maintenanceDueAt?: string;
      notes?: string;
      extension?: { type: string; metadata?: Json };
    }) =>
      z
        .object({
          shopId: uuid,
          clientId: uuid,
          vertical: z.enum(["nails", "lash", "brow"]),
          appointmentId: uuid.optional(),
          serviceId: uuid.optional(),
          mappingId: uuid.optional(),
          metadata: jsonVal.optional(),
          maintenanceDueAt: z.string().datetime().optional(),
          notes: z.string().max(4000).optional(),
          extension: z
            .object({ type: z.string().min(2).max(60), metadata: jsonVal.optional() })
            .optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const meta = data.metadata ?? ({} as Json);
    if (data.vertical === "nails") {
      const { data: rec, error } = await context.supabase
        .from("nail_service_records")
        .insert({
          shop_id: data.shopId,
          client_id: data.clientId,
          appointment_id: data.appointmentId ?? null,
          service_id: data.serviceId ?? null,
          metadata: jsonOu(meta, {}),
          maintenance_due_at: data.maintenanceDueAt ?? null,
          notes: data.notes ?? null,
          recorded_by: context.userId,
        })
        .select("id")
        .single();
      if (error) throw error;
      let extensionId: string | null = null;
      if (data.extension) {
        const { data: ext, error: eErr } = await context.supabase
          .from("nail_extension_records")
          .insert({
            shop_id: data.shopId,
            client_id: data.clientId,
            nail_service_record_id: rec.id,
            extension_type: data.extension.type,
            metadata: jsonOu(data.extension.metadata, {}),
            recorded_by: context.userId,
          })
          .select("id")
          .single();
        if (eErr) throw eErr;
        extensionId = ext.id;
      }
      return {
        ok: true as const,
        code: "NAIL_SERVICE_RECORDED",
        recordId: rec.id,
        extensionId,
        maintenanceDueAt: data.maintenanceDueAt ?? null,
      };
    }

    const table =
      data.vertical === "lash"
        ? ("lash_service_records" as const)
        : ("brow_service_records" as const);
    const { data: row, error } = await context.supabase
      .from(table)
      .insert({
        shop_id: data.shopId,
        client_id: data.clientId,
        appointment_id: data.appointmentId ?? null,
        metadata: jsonOu(meta, {}),
        notes: data.notes ?? null,
        recorded_by: context.userId,
        ...(data.vertical === "lash"
          ? { lash_mapping_id: data.mappingId ?? null }
          : { brow_mapping_id: data.mappingId ?? null }),
      })
      .select("id")
      .single();
    if (error) throw error;
    return {
      ok: true as const,
      code: data.vertical === "lash" ? "LASH_SERVICE_RECORDED" : "BROW_SERVICE_RECORDED",
      recordId: row.id,
    };
  });
