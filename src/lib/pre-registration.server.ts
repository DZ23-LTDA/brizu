import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { termoDeBuscaSeguro } from "@/lib/busca-segura";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertSuperAdmin } from "@/lib/platform-auth.server";
import { checkRateLimit } from "@/lib/rate-limit.server";
import { logger } from "@/lib/logger";

const TOKEN = z
  .string()
  .min(32)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);

export type PublicPreRegistration = {
  id: string;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  phone: string | null;
  readiness: string;
  status: string;
  services: Array<{
    nome?: string;
    categoria?: string;
    valor_exibicao?: string;
    duracao_min?: number;
  }>;
  professionals: Array<{ nome?: string }>;
  media: Array<{ kind?: string; storage_status?: string }>;
  opening_hours: Record<string, string>;
  needs_owner_review: boolean;
  ownership_verified: boolean;
};

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomToken(bytes = 32): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  const binary = Array.from(buffer, (byte) => String.fromCharCode(byte)).join("");
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function inspectPreRegistrationToken(
  rawToken: string,
): Promise<
  { ok: true; business: PublicPreRegistration; expires_at: string } | { ok: false; error: string }
> {
  const token = TOKEN.safeParse(rawToken);
  if (!token.success) return { ok: false, error: "invite_not_found" };
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const hash = await sha256Hex(token.data);
  const { data: rawInvite, error } = await supabaseAdmin
    .from("pre_registration_claim_invites")
    .select("id,pre_registration_id,status,expires_at,opened_at")
    .eq("token_hash", hash)
    .maybeSingle();
  if (error) {
    // erro estruturado (não exceção): a página pública traduz e oferece tentar de novo
    logger.error("[pre-cadastro] falha ao consultar o convite", {
      code: error.code,
      message: error.message,
    });
    return { ok: false, error: "invite_lookup_failed" };
  }
  const invite = rawInvite as unknown as {
    id: string;
    pre_registration_id: string;
    status: string;
    expires_at: string;
    opened_at: string | null;
  } | null;
  if (!invite) return { ok: false, error: "invite_not_found" };
  if (invite.status !== "ACTIVE") return { ok: false, error: "invite_inactive" };
  if (new Date(invite.expires_at) <= new Date()) return { ok: false, error: "invite_expired" };

  const { data: rawBusiness, error: erroCadastro } = await supabaseAdmin
    .from("pre_registered_businesses")
    .select(
      "id,name,address,city,state,phone,readiness,status,services,professionals,media,opening_hours,needs_owner_review,ownership_verified_at",
    )
    .eq("id", invite.pre_registration_id)
    .maybeSingle();
  if (erroCadastro) {
    // falha passageira, não "cadastro inexistente": a página oferece tentar de novo
    logger.error("[pre-cadastro] falha ao consultar o cadastro do convite", {
      inviteId: invite.id,
      code: erroCadastro.code,
      message: erroCadastro.message,
    });
    return { ok: false, error: "pre_registration_lookup_failed" };
  }
  const business = rawBusiness as unknown as
    | (Omit<PublicPreRegistration, "ownership_verified"> & {
        ownership_verified_at: string | null;
      })
    | null;
  if (!business) return { ok: false, error: "pre_registration_not_found" };
  if (["INVALID", "DUPLICATE", "OPTED_OUT", "SUSPENDED"].includes(business.status)) {
    return { ok: false, error: "pre_registration_ineligible" };
  }

  {
    // abertura numa transação só (migração 20261124002050), SEMPRE: a função do
    // banco é a autoridade sobre o convite (trava convite e cadastro na ordem da
    // emissão e da reivindicação). Link revogado no meio, vencido ou de cadastro
    // fora de INVITED/LINK_OPENED/CLAIM_STARTED (o estado legado
    // READY_FOR_INVITE) não abre, mesmo com opened_at já gravado (rodada 6)
    const { data: rawAberto, error: erroAbertura } = await supabaseAdmin.rpc(
      "brizu_abrir_convite_pre_cadastro",
      { _invite_id: invite.id },
    );
    if (erroAbertura) {
      // falha transitória (trava, tempo esgotado): a página mostra erro e o
      // convidado tenta de novo; a mensagem do banco fica só no log
      logger.error("[pre-cadastro] falha ao abrir o convite", {
        inviteId: invite.id,
        code: erroAbertura.code,
        message: erroAbertura.message,
      });
      return { ok: false, error: "invite_open_failed" };
    }
    const aberto = rawAberto as { ok?: boolean; status?: string; error?: string } | null;
    if (aberto?.ok !== true) {
      return {
        ok: false,
        error:
          (
            [
              "invite_inactive",
              "invite_expired",
              "invite_not_found",
              "pre_registration_not_found",
            ] as const
          ).find((c) => c === aberto?.error) ?? "invite_open_failed",
      };
    }
    if (aberto.status) business.status = aberto.status;
  }

  const { ownership_verified_at, ...safeBusiness } = business;
  return {
    ok: true,
    business: { ...safeBusiness, ownership_verified: Boolean(ownership_verified_at) },
    expires_at: invite.expires_at,
  };
}

export const claimPreRegistration = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((value: unknown) => z.object({ token: TOKEN }).parse(value))
  .handler(async ({ data, context }) => {
    const hash = await sha256Hex(data.token);
    const limit = await checkRateLimit(
      `pre_registration_claim:${context.userId}:${hash.slice(0, 16)}`,
      10,
      3600,
    );
    if (!limit.allowed) throw new Error("rate_limit_exceeded");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rawResult, error } = await supabaseAdmin.rpc("redeem_pre_registration_claim", {
      _token_hash: hash,
      _user_id: context.userId,
    });
    if (error) throw new Error(error.message);
    const result = (Array.isArray(rawResult) ? rawResult[0] : rawResult) as unknown as {
      ok: boolean;
      shop_id: string | null;
      error: string | null;
    };
    return result;
  });

export const listPreRegistrations = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((value: unknown) =>
    z
      .object({
        page: z.number().int().min(0).default(0),
        page_size: z.number().int().min(1).max(100).default(50),
        status: z.string().max(40).optional(),
        state: z.string().length(2).optional(),
        search: z.string().max(120).optional(),
      })
      .parse(value),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let query = supabaseAdmin
      .from("pre_registered_businesses")
      .select(
        "id,name,slug,status,readiness,identity_classification,phone_e164,email,city,state,validation_issues,catalog_classification,provenance_status,catalog_visible,seo_indexable,claimed_shop_id,ownership_verified_at,published_at,created_at",
        { count: "exact" },
      )
      .order("created_at", { ascending: false })
      .range(data.page * data.page_size, (data.page + 1) * data.page_size - 1);
    if (data.status) query = query.eq("status", data.status);
    if (data.state) query = query.eq("state", data.state);
    // O termo entra no filtro textual do PostgREST: só letras, números, espaço,
    // "+" e "-" (lista do que é PERMITIDO). Aspas, ponto, vírgula, parênteses,
    // curingas e barras mudariam a sintaxe do filtro (AppSec item 11).
    const termo = termoDeBuscaSeguro(data.search ?? "");
    if (termo) query = query.or(`name.ilike.%${termo}%,phone_e164.ilike.%${termo}%`);
    const { data: rows, count, error } = await query;
    if (error) throw new Error(error.message);
    return { rows: rows ?? [], total: count ?? 0 };
  });

export const getPreRegistrationMetrics = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.rpc("pre_registration_metrics");
    if (error) throw new Error(error.message);
    return data as unknown as Record<string, number | boolean>;
  });

/**
 * Erro da emissão do convite (brizu_emitir_convite_pre_cadastro) para a tela:
 * os códigos conhecidos passam; o resto vira um código genérico (a mensagem do
 * banco não sai para o navegador).
 */
export function mensagemDaEmissaoDeConvite(mensagem: string | null | undefined): string {
  const conhecidos = [
    "pre_registration_not_found",
    "pre_registration_not_ready",
    "forbidden",
    "convite_invalido",
  ];
  return conhecidos.find((c) => mensagem?.includes(c)) ?? "pre_registration_invite_failed";
}

export const issuePreRegistrationInvite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((value: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        expires_days: z.number().int().min(1).max(90).default(30),
        // o status que a tela viu: outra aba/operador que emitiu no meio não tem o
        // link morto em silêncio (a rotação exige ter visto INVITED e confirmado)
        status_esperado: z.enum(["READY_FOR_INVITE", "INVITED"]).optional(),
      })
      .parse(value),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    // a emissão (e a rotação, que invalida o link anterior) exige o segundo fator
    // no SERVIDOR, não só na tela (MfaGate): sessão sem aal2 é recusada
    if ((context.claims as { aal?: unknown } | undefined)?.aal !== "aal2") {
      throw new Error("mfa_required");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rawBusiness, error: erroCadastro } = await supabaseAdmin
      .from("pre_registered_businesses")
      .select("id,status,readiness")
      .eq("id", data.id)
      .maybeSingle();
    if (erroCadastro) {
      // falha passageira, não "cadastro inexistente": a tela pede para tentar de novo
      logger.error("[pre-cadastro] falha ao consultar o cadastro para emitir", {
        preRegistrationId: data.id,
        code: erroCadastro.code,
        message: erroCadastro.message,
      });
      throw new Error("pre_registration_lookup_failed");
    }
    const business = rawBusiness as unknown as {
      id: string;
      status: string;
      readiness: string;
    } | null;
    if (!business) throw new Error("pre_registration_not_found");
    // link já aberto ou reivindicação começada: a emissão não roda o convite (a
    // reemissão forçada, com confirmação, é a migração 20261124002080); código
    // próprio para a tela dizer o motivo, em vez de "não está pronto"
    if (["LINK_OPENED", "CLAIM_STARTED"].includes(business.status)) {
      throw new Error("invite_already_opened");
    }
    if (data.status_esperado && business.status !== data.status_esperado) {
      throw new Error("invite_state_changed");
    }
    // READY_FOR_INVITE ou INVITED (rotação do convite; o banco confere de novo
    // com a linha travada)
    if (
      !["READY_FOR_INVITE", "INVITED"].includes(business.status) ||
      business.readiness !== "READY"
    ) {
      throw new Error("pre_registration_not_ready");
    }
    // Revogar o convite ativo, gravar o novo e marcar INVITED numa transação só
    // (migração 20261124002050): se a gravação falhar, o convite anterior
    // continua válido. O token em claro não vai ao banco, só o hash.
    const token = randomToken();
    const expiresAt = new Date(Date.now() + data.expires_days * 86400000).toISOString();
    const { data: emitido, error } = await supabaseAdmin.rpc("brizu_emitir_convite_pre_cadastro", {
      _pre_registration_id: data.id,
      _token_hash: await sha256Hex(token),
      _expires_at: expiresAt,
      _emitido_por: context.userId,
    });
    if (error) {
      // o erro original fica no log do servidor; a tela recebe só o código
      logger.error("[pre-cadastro] falha ao emitir convite", {
        preRegistrationId: data.id,
        code: error.code,
        message: error.message,
      });
      throw new Error(mensagemDaEmissaoDeConvite(error.message));
    }
    if ((emitido as { ok?: boolean } | null)?.ok !== true) {
      throw new Error("pre_registration_invite_failed");
    }
    return { token, claim_url: `/ativar/${token}`, expires_at: expiresAt };
  });

export const verifyPreRegistrationOwnership = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((value: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        method: z.enum(["MANUAL_REVIEW", "PHONE_OTP", "EMAIL_CONFIRMATION", "CNPJ_CHALLENGE"]),
      })
      .parse(value),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("pre_registered_businesses")
      .update({
        ownership_verified_at: new Date().toISOString(),
        ownership_verified_by: context.userId,
        ownership_verification_method: data.method,
      })
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });
