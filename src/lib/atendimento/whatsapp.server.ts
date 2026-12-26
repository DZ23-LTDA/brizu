/**
 * Quest — WhatsApp Hub server-side (§8–§12).
 *
 * - Hub por tenant: META | EVOLUTION com troca segura (histórico preservado).
 * - Meta BYOC: credenciais criptografadas em integration_providers.credentials_enc;
 *   o browser só vê metadata {configured,last4,updatedAt} (credentialMetadata).
 * - Evolution: 1 instância por tenant; instance_name NUNCA vem do browser
 *   (derivada do shop_id); API key mestre só no servidor.
 * - Toda mutação gera entrada em whatsapp_audit_logs.
 */
import { jsonOu } from "@/integrations/supabase/types-helpers";
import { z } from "zod";
import { logger } from "@/lib/infra/logger";
import { instanceNameForShop, instanciaDaLoja } from "@/lib/atendimento/instancia-da-loja.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Json } from "@/integrations/supabase/types";
import { credentialMetadata, decryptSecret, encryptSecret } from "../infra/secrets.server";
import {
  ehNumeroDeOutraLoja,
  ehLinhaDaLojaJaCriada,
  ondeEstaONumeroRepetido,
  textoDoNumeroRepetido,
  PosseDoNumeroNaoProvada,
  provarPosseDoNumeroMeta,
  TEXTO_SEM_POSSE,
  TEXTO_POSSE_DEIXOU_DE_CONFERIR,
} from "@/lib/atendimento/posse-do-numero-meta.server";
import {
  applyEvolutionStatusSnapshot,
  captureEvolutionStatusSnapshot,
  type PersistedEvolutionStatus,
} from "@/lib/atendimento/evolution-status-fence.server";
import type {
  EvolutionInstanceStatus,
  MetaCredentialsInput,
  MetaState,
  MetaWhatsAppStatus,
  WhatsAppHubStatus,
  WhatsAppProvider,
} from "@/lib/contracts/whatsapp.contract";

/* ------------------------------- helpers -------------------------------- */

const META_PROVIDER = "cloud_api";
const EVOLUTION_STATE_MAP: Record<string, EvolutionInstanceStatus["state"]> = {
  open: "CONNECTED",
  close: "DISCONNECTED",
  connecting: "QR_PENDING",
};

interface MetaProviderRow {
  id: string;
  shop_id: string;
  config: Record<string, unknown> | null;
  secret_refs: Record<string, unknown> | null;
  credentials_enc: Record<string, string> | null;
  enabled: boolean;
  updated_at: string | null;
  phone_ownership_verified_at: string | null;
  phone_ownership_waba_id: string | null;
}

/** A posse provada a gravar (null: apagar a que houver). */
type PosseGravada = { verifiedAt: string; wabaId: string; verifiedBy: string } | null;

function colunasDaPosse(posse: PosseGravada) {
  return {
    phone_ownership_verified_at: posse?.verifiedAt ?? null,
    phone_ownership_waba_id: posse?.wabaId ?? null,
    phone_ownership_verified_by: posse?.verifiedBy ?? null,
  };
}

async function getMetaProviderRow(shopId: string): Promise<MetaProviderRow | null> {
  const { data, error } = await supabaseAdmin
    .from("integration_providers")
    .select(
      "id, shop_id, config, secret_refs, credentials_enc, enabled, updated_at, phone_ownership_verified_at, phone_ownership_waba_id",
    )
    .eq("shop_id", shopId)
    .eq("provider", META_PROVIDER)
    .eq("kind", "whatsapp")
    .maybeSingle();
  if (error) {
    logger.error("[quest.whatsapp] getMetaProviderRow", error, { shopId });
    return null;
  }
  return (data as MetaProviderRow | null) ?? null;
}

async function upsertMetaProvider(
  shopId: string,
  fields: {
    config?: Record<string, unknown>;
    credentialsEnc?: Record<string, string>;
    /** substitui secret_refs inteiro (B2: tira o texto puro que já foi cifrado) */
    secretRefs?: Record<string, unknown>;
    enabled?: boolean;
    /** ausente: não mexe na posse; null: apaga; objeto: grava a prova nova */
    posse?: PosseGravada;
  },
  /**
   * B2: a linha como foi lida ANTES de falar com a Meta. Com ela, a gravação só vale se a linha não
   * mudou nesse meio tempo (updated_at, que o gatilho trg_integ_prov_updated renova a cada UPDATE):
   * um teste lento não ressuscita um número removido nem cobre o que outra tela salvou.
   */
  lidaAntes?: MetaProviderRow | null,
): Promise<void> {
  const posse = fields.posse !== undefined ? colunasDaPosse(fields.posse) : {};
  const existing = lidaAntes !== undefined ? lidaAntes : await getMetaProviderRow(shopId);
  if (existing) {
    let consulta = supabaseAdmin
      .from("integration_providers")
      .update({
        config: jsonOu((fields.config ?? existing.config) as Json, {}),
        ...(fields.credentialsEnc
          ? { credentials_enc: { ...(existing.credentials_enc ?? {}), ...fields.credentialsEnc } }
          : {}),
        // NOT NULL no banco: jsonOu nunca devolve null
        ...(fields.secretRefs ? { secret_refs: jsonOu(fields.secretRefs as Json, {}) } : {}),
        ...(fields.enabled !== undefined ? { enabled: fields.enabled } : {}),
        ...posse,
      })
      .eq("id", existing.id);
    if (lidaAntes !== undefined) {
      consulta =
        existing.updated_at === null
          ? consulta.is("updated_at", null)
          : consulta.eq("updated_at", existing.updated_at);
    }
    const { data, error } = await consulta.select("id");
    if (ehNumeroDeOutraLoja(error)) await recusarNumeroRepetido(shopId, fields, existing.id);
    if (error) throw new Error(`integration_providers update: ${error.message}`);
    if (lidaAntes !== undefined && (data ?? []).length === 0) throw new Error(TEXTO_MUDOU_NO_MEIO);
  } else {
    const { error } = await supabaseAdmin.from("integration_providers").insert({
      shop_id: shopId,
      provider: META_PROVIDER,
      kind: "whatsapp",
      config: jsonOu(fields.config as Json | undefined, {}),
      credentials_enc: (fields.credentialsEnc ?? {}) as Json,
      enabled: fields.enabled ?? true,
      ...posse,
    });
    if (ehNumeroDeOutraLoja(error)) await recusarNumeroRepetido(shopId, fields, null);
    // outra aba criou a linha da Meta desta loja enquanto a Meta respondia
    if (ehLinhaDaLojaJaCriada(error)) throw new Error(TEXTO_MUDOU_NO_MEIO);
    if (error) throw new Error(`integration_providers insert: ${error.message}`);
  }
}

/**
 * 23505 do índice do número: relê as linhas desta loja e diz à dona onde o número está (duplo
 * clique, outra conexão desta loja, outra empresa, ou não deu para conferir). Sempre lança.
 */
async function recusarNumeroRepetido(
  shopId: string,
  fields: { config?: Record<string, unknown> },
  excetoId: string | null,
): Promise<never> {
  const numero = fields.config?.phone_number_id;
  const onde =
    typeof numero === "string"
      ? await ondeEstaONumeroRepetido(supabaseAdmin, shopId, numero, excetoId)
      : "nao_conferido";
  throw new Error(textoDoNumeroRepetido(onde, TEXTO_MUDOU_NO_MEIO));
}

const TEXTO_MUDOU_NO_MEIO =
  "A conexão com a Meta mudou enquanto a conferência rodava. Nada foi gravado: tente de novo.";

/** Lê um secret BYOC: prefere credentials_enc (criptografado); nunca secret_refs. */
/**
 * B2: o token para provar a posse. O cifrado; sem envelope, o de secret_refs da linha antiga gravada
 * pelo painel (como o hub, o envio e a prova em lote fazem), para a dona não ter de redigitar um token
 * já salvo. Envelope que não decifra não cai no legado.
 */
async function tokenParaProvarPosse(
  row: MetaProviderRow,
): Promise<{ token: string | null; legado: boolean }> {
  if (row.credentials_enc?.accessToken) {
    return { token: await readMetaSecret(row, "accessToken"), legado: false };
  }
  const legado = row.secret_refs?.access_token;
  return typeof legado === "string" && legado
    ? { token: legado, legado: true }
    : { token: null, legado: false };
}

async function readMetaSecret(
  row: MetaProviderRow,
  key: "accessToken" | "appSecret",
): Promise<string | null> {
  const enc = row.credentials_enc?.[key];
  if (enc) {
    try {
      return await decryptSecret(enc);
    } catch (e) {
      logger.error("[quest.whatsapp] decrypt failed", e, { shopId: row.shop_id, key });
      return null;
    }
  }
  return null;
}

async function auditWhatsApp(
  shopId: string,
  provider: "meta" | "evolution" | "hub",
  action: string,
  userId: string | null,
  metadata?: Record<string, unknown>,
): Promise<void> {
  try {
    await supabaseAdmin.from("whatsapp_audit_logs").insert({
      shop_id: shopId,
      provider,
      action,
      user_id: userId,
      metadata: (metadata ?? null) as Json | null,
    });
  } catch (e) {
    logger.error("[quest.whatsapp] audit insert failed", e, { shopId, action });
  }
}

/* ------------------------------ Meta status ----------------------------- */

async function getMetaStatus(shopId: string): Promise<MetaWhatsAppStatus> {
  const row = await getMetaProviderRow(shopId);
  const config = (row?.config ?? {}) as {
    phone_number_id?: string;
    waba_id?: string;
    display_phone_number?: string;
    state?: MetaState;
    last_validated_at?: string;
    error_message?: string;
  };

  if (!row) {
    return {
      shopId,
      state: "NOT_CONFIGURED",
      phoneNumberId: null,
      wabaId: null,
      displayPhoneNumber: null,
      accessToken: { configured: false, last4: null, updatedAt: null },
      appSecret: { configured: false, last4: null, updatedAt: null },
      lastValidatedAt: null,
      errorMessage: null,
      phoneOwnership: { state: "SEM_NUMERO", verifiedAt: null, wabaId: null },
    };
  }

  const accessToken = await readMetaSecret(row, "accessToken");
  const appSecret = await readMetaSecret(row, "appSecret");
  let state: MetaState = config.state ?? (accessToken ? "CONNECTED" : "NOT_CONFIGURED");
  if (!row.enabled && state !== "NOT_CONFIGURED") state = "DISABLED";

  return {
    shopId,
    state,
    phoneNumberId: config.phone_number_id ?? null,
    wabaId: config.waba_id ?? null,
    displayPhoneNumber: config.display_phone_number ?? null,
    accessToken: credentialMetadata(accessToken, row.updated_at),
    appSecret: credentialMetadata(appSecret, row.updated_at),
    lastValidatedAt: config.last_validated_at ?? null,
    errorMessage: config.error_message ?? null,
    phoneOwnership: {
      state: !config.phone_number_id
        ? "SEM_NUMERO"
        : row.phone_ownership_verified_at
          ? "PROVADA"
          : "A_CONFIRMAR",
      verifiedAt: row.phone_ownership_verified_at ?? null,
      wabaId: row.phone_ownership_waba_id ?? null,
    },
  };
}

/* ---------------------------- Meta mutations ---------------------------- */

export const metaCredentialsSchema = z.object({
  phoneNumberId: z.string().trim().min(5).max(64),
  wabaId: z.string().trim().min(5).max(64),
  accessToken: z.string().trim().min(10).max(2000).optional(),
  appSecret: z.string().trim().min(10).max(500).optional(),
});

/** PATCH: campos vazios/ausentes = manter valor atual. Secrets sempre at rest. */
export async function saveMetaCredentials(
  shopId: string,
  input: MetaCredentialsInput,
  userId: string,
): Promise<MetaWhatsAppStatus> {
  const existing = await getMetaProviderRow(shopId);
  const prevConfig = (existing?.config ?? {}) as Record<string, unknown>;

  // B2: só grava o número depois de a Meta confirmar, com o token desta loja, que ele está no WABA
  const salvo =
    !input.accessToken && existing
      ? await tokenParaProvarPosse(existing)
      : { token: null, legado: false };
  const tokenParaProva = input.accessToken || salvo.token;
  // ids sem espaço (o zod já apara; aqui de novo, porque o índice e o webhook comparam o texto exato)
  const phoneNumberId = input.phoneNumberId.trim();
  const prova = await provarPosseDoNumeroMeta({
    phoneNumberId,
    wabaId: input.wabaId,
    accessToken: tokenParaProva,
  });
  if (!prova.ok) {
    // regra (a): salvar recusado não mexe na linha; o que falhou foi o que a dona digitou agora, e a
    // prova do trio que está salvo continua de pé (regras em posse-do-numero-meta.server.ts)
    await auditWhatsApp(shopId, "meta", "ownership_not_proven", userId, { motivo: prova.motivo });
    throw new PosseDoNumeroNaoProvada(prova.motivo);
  }
  const agora = new Date().toISOString();

  const credentialsEnc: Record<string, string> = {};
  if (input.accessToken) credentialsEnc.accessToken = await encryptSecret(input.accessToken);
  // o token legado que provou passa a ficar cifrado também
  else if (salvo.legado && salvo.token) {
    credentialsEnc.accessToken = await encryptSecret(salvo.token);
  }
  if (input.appSecret) credentialsEnc.appSecret = await encryptSecret(input.appSecret);
  // B2: segredo da Meta só cifrado. O App Secret legado em texto puro passa a cifrado (se ainda não há
  // um), e os dois saem de secret_refs na mesma gravação (o token cifrado é garantido: provou com ele)
  const refsAntigos = (existing?.secret_refs ?? {}) as Record<string, unknown>;
  const appSecretLegado = refsAntigos.app_secret;
  if (
    !credentialsEnc.appSecret &&
    !existing?.credentials_enc?.appSecret &&
    typeof appSecretLegado === "string" &&
    appSecretLegado
  ) {
    credentialsEnc.appSecret = await encryptSecret(appSecretLegado);
  }
  const secretRefs =
    "access_token" in refsAntigos || "app_secret" in refsAntigos
      ? Object.fromEntries(
          Object.entries(refsAntigos).filter(([k]) => k !== "access_token" && k !== "app_secret"),
        )
      : undefined;

  await upsertMetaProvider(
    shopId,
    {
      config: {
        ...prevConfig,
        phone_number_id: phoneNumberId,
        waba_id: prova.wabaId,
        state: "CONNECTED",
        error_message: null,
        last_validated_at: agora,
        // o número de exibição é o que a Meta devolveu agora; sem ele, fica o anterior só se o número é
        // o mesmo (o webhook o usa como destino), nunca o de um número trocado
        display_phone_number:
          prova.displayPhoneNumber ??
          (prevConfig.phone_number_id === phoneNumberId
            ? prevConfig.display_phone_number
            : undefined),
      },
      credentialsEnc: Object.keys(credentialsEnc).length > 0 ? credentialsEnc : undefined,
      secretRefs,
      enabled: true,
      posse: { verifiedAt: agora, wabaId: prova.wabaId, verifiedBy: userId },
    },
    existing ?? null,
  );

  await auditWhatsApp(shopId, "meta", "credentials_saved", userId, {
    phone_number_id: phoneNumberId,
    waba_id: prova.wabaId,
    tokenUpdated: Boolean(input.accessToken),
    secretUpdated: Boolean(input.appSecret),
  });

  return getMetaStatus(shopId);
}

/** Valida token contra a Graph API; atualiza estado real da conexão. */
export async function testMetaConnection(
  shopId: string,
  userId: string,
): Promise<MetaWhatsAppStatus> {
  const row = await getMetaProviderRow(shopId);
  if (!row) throw new Error("META_NOT_CONFIGURED");
  const config = (row.config ?? {}) as Record<string, unknown>;
  const { token: accessToken } = await tokenParaProvarPosse(row);
  if (!accessToken || !config.phone_number_id) throw new Error("META_NOT_CONFIGURED");

  let state: MetaState = "ERROR";
  let errorMessage: string | null = null;
  let displayPhoneNumber: string | null = (config.display_phone_number as string) ?? null;
  // B2: testar é também provar a posse de novo, com o trio salvo na linha. Prova ok renova a posse.
  // Regra (b): nao_pertence sobre o trio salvo derruba: a Meta disse que ele deixou de conferir, e manter
  // a posse seria autenticar com prova sabidamente falsa. Regra (c): token vencido, sem permissão, dados
  // faltando ou Meta fora do ar mantêm: não são evidência contra a propriedade (regras completas em
  // posse-do-numero-meta.server.ts). Fora daqui, a posse cai com o número trocado (gatilho da 003122)
  // ou pelo suporte.
  let posse: PosseGravada | null | undefined;
  const tinhaPosse = Boolean(row.phone_ownership_verified_at);

  const prova = await provarPosseDoNumeroMeta({
    phoneNumberId: String(config.phone_number_id),
    wabaId: typeof config.waba_id === "string" ? config.waba_id : null,
    accessToken,
  });
  if (prova.ok) {
    state = row.enabled ? "CONNECTED" : "DISABLED";
    displayPhoneNumber = prova.displayPhoneNumber ?? displayPhoneNumber;
    posse = { verifiedAt: new Date().toISOString(), wabaId: prova.wabaId, verifiedBy: userId };
  } else {
    state = prova.motivo === "token_invalido" ? "TOKEN_EXPIRED" : "ERROR";
    errorMessage = TEXTO_SEM_POSSE[prova.motivo];
    if (prova.motivo === "nao_pertence") {
      posse = null;
      if (tinhaPosse) errorMessage = TEXTO_POSSE_DEIXOU_DE_CONFERIR;
    }
  }

  await upsertMetaProvider(
    shopId,
    {
      config: {
        ...config,
        state,
        error_message: errorMessage,
        last_validated_at: new Date().toISOString(),
        ...(displayPhoneNumber ? { display_phone_number: displayPhoneNumber } : {}),
      },
      posse,
    },
    row,
  );
  await auditWhatsApp(shopId, "meta", "connection_tested", userId, { state, errorMessage });
  return getMetaStatus(shopId);
}

export async function disableMeta(shopId: string, userId: string): Promise<{ state: MetaState }> {
  const row = await getMetaProviderRow(shopId);
  if (!row) throw new Error("META_NOT_CONFIGURED");
  await upsertMetaProvider(shopId, {
    config: { ...((row.config ?? {}) as Record<string, unknown>), state: "DISABLED" },
    enabled: false,
  });
  await auditWhatsApp(shopId, "meta", "disabled", userId);
  return { state: "DISABLED" };
}

export async function removeMeta(shopId: string, userId: string): Promise<{ state: MetaState }> {
  const row = await getMetaProviderRow(shopId);
  if (row) {
    // Apaga credenciais (incluindo secret_refs legados) — histórico de chat fica.
    const { error } = await supabaseAdmin
      .from("integration_providers")
      .update({
        credentials_enc: {},
        // NOT NULL no banco (padrão '{}'): gravar null fazia a desconexão falhar
        secret_refs: {},
        config: { state: "NOT_CONFIGURED" },
        enabled: false,
        // o número fica livre para outra loja provar; a posse antiga não vale mais
        ...colunasDaPosse(null),
      })
      .eq("id", row.id);
    // sem confirmar a limpeza, não diz que desconectou (as credenciais ficariam)
    if (error) throw new Error(`META_REMOVE_FAILED:${error.message}`);
  }
  await auditWhatsApp(shopId, "meta", "removed", userId);
  return { state: "NOT_CONFIGURED" };
}

/* ------------------------------ Hub/switch ------------------------------ */

export async function getEvolutionStatus(shopId: string): Promise<EvolutionInstanceStatus> {
  const base: EvolutionInstanceStatus = {
    shopId,
    state: "NO_INSTANCE",
    instanceName: null,
    connectedNumber: null,
    qrCode: null,
    qrExpiresAt: null,
    errorMessage: null,
  };
  const snapshot = await captureEvolutionStatusSnapshot(shopId);
  const instanceName = snapshot?.instanceName ?? null;
  if (!snapshot || !instanceName) return base;

  base.instanceName = instanceName;
  const applyPersistedState = (status: PersistedEvolutionStatus, binding: string | null) => {
    base.instanceName = binding;
    if (!binding) {
      base.state = "NO_INSTANCE";
      return;
    }
    base.state =
      status === "connected"
        ? "CONNECTED"
        : status === "connecting"
          ? "QR_PENDING"
          : "DISCONNECTED";
  };
  const reconcile = async (persisted: PersistedEvolutionStatus) => {
    const result = await applyEvolutionStatusSnapshot(shopId, snapshot, persisted);
    if (!result.applied) {
      // O probe perdeu a corrida para logout/delete/recreate. Não devolvemos à
      // tela o resultado antigo do provider; refletimos o estado vencedor.
      applyPersistedState(
        result.status ?? snapshot.status,
        result.instanceName === undefined ? instanceName : result.instanceName,
      );
      logger.debug("[whatsapp] probe de status descartado pelo fence", {
        shopId,
        reason: result.reason,
      });
    }
    return result.applied;
  };
  try {
    const evolution = await import("@/lib/atendimento/evolution.server");
    const live = await evolution.getConnectionState(instanceName);
    const liveState = live?.instance?.state ?? live?.state;
    base.state = EVOLUTION_STATE_MAP[liveState ?? ""] ?? "DISCONNECTED";

    /*
     * Reconciliação BIDIRECIONAL. A versão anterior só REBAIXAVA (connected ->
     * disconnected): se o webhook se perdesse no sentido contrário, a loja
     * ficava marcada como desconectada para sempre, mesmo com a instância viva
     * na Evolution. Medido em produção: duas instâncias em `connecting` no
     * provedor e `disconnected` no banco, sem nunca se corrigirem.
     *
     * O vocabulário é o do banco (connected|connecting|disconnected), não o
     * interno da tela (CONNECTED|QR_PENDING|...): gravar o interno é recusado
     * pela CHECK, que foi como esta classe de bug começou.
     */
    const persistido =
      base.state === "CONNECTED"
        ? "connected"
        : base.state === "QR_PENDING"
          ? "connecting"
          : "disconnected";
    await reconcile(persistido);
  } catch (e) {
    const evolution = await import("@/lib/atendimento/evolution.server");
    if (evolution.isEvolutionInstanceMissing(e)) {
      // Mantém o nome visível para create/refresh autorrecuperarem a referência.
      base.state = "DISCONNECTED";
      base.errorMessage = "instance_not_found";
      try {
        await reconcile("disconnected");
      } catch (reconcileError) {
        logger.warn("[whatsapp] reconciliação fenced de instância ausente falhou", {
          shopId,
          error: String(reconcileError),
        });
      }
    } else {
      base.state = "ERROR";
      base.errorMessage = e instanceof Error ? e.message.slice(0, 300) : "evolution_unreachable";
    }
  }
  return base;
}

export async function getHubStatus(shopId: string): Promise<WhatsAppHubStatus> {
  const { data: shop } = await supabaseAdmin
    .from("shops")
    .select("active_whatsapp_provider")
    .eq("id", shopId)
    .maybeSingle();
  const raw = shop?.active_whatsapp_provider as string | null;
  const activeProvider: WhatsAppProvider | null =
    raw === "meta" ? "META" : raw === "evolution" ? "EVOLUTION" : null;

  const [meta, evolution] = await Promise.all([getMetaStatus(shopId), getEvolutionStatus(shopId)]);
  return { shopId, activeProvider, meta, evolution };
}

export async function switchProvider(
  shopId: string,
  provider: WhatsAppProvider,
  userId: string,
): Promise<{ activeProvider: WhatsAppProvider }> {
  if (provider === "META") {
    const meta = await getMetaStatus(shopId);
    if (meta.state !== "CONNECTED" && meta.state !== "DISABLED") {
      throw new Error("META_NOT_READY");
    }
  } else {
    const evo = await getEvolutionStatus(shopId);
    if (evo.state !== "CONNECTED") throw new Error("EVOLUTION_NOT_READY");
  }
  const value = provider === "META" ? "meta" : "evolution";
  const { error } = await supabaseAdmin
    .from("shops")
    .update({ active_whatsapp_provider: value })
    .eq("id", shopId);
  if (error) throw new Error(`switch_provider: ${error.message}`);
  // Histórico de conversas/CRM NUNCA é apagado na troca.
  await auditWhatsApp(shopId, "hub", "provider_switched", userId, { provider });
  return { activeProvider: provider };
}

/* ------------------------------ Evolution ------------------------------- */

type EvolutionOperationIntent = "present" | "absent" | "disconnecting";

interface EvolutionOperationLease {
  token: string;
  generation: number;
}

interface EvolutionOperationResult {
  claimed?: boolean;
  completed?: boolean;
  released?: boolean;
  generation: number | null;
  desired_state: EvolutionOperationIntent | null;
  reason?: string;
}

async function claimEvolutionOperation(
  shopId: string,
  intent: EvolutionOperationIntent,
  instanceName: string | null,
  jaReconciliou = false,
): Promise<EvolutionOperationLease> {
  if (instanceName !== null && !instanciaDaLoja(shopId, instanceName)) {
    throw new Error("EVOLUTION_INSTANCE_NOT_FROM_SHOP");
  }
  const { randomUUID } = await import("node:crypto");
  const token = randomUUID();
  const { data, error } = await supabaseAdmin.rpc("claim_evolution_instance_operation", {
    _shop_id: shopId,
    _intent: intent,
    _instance_name: instanceName,
    _token: token,
    _lease_seconds: 120,
  } as never);
  if (error) throw new Error(`evolution_operation_claim_failed: ${error.message}`);
  const result = data as unknown as EvolutionOperationResult;
  if (!result?.claimed || typeof result.generation !== "number") {
    // compensação pendente (20261124002090): confirma a ausência agora e tenta
    // UMA vez de novo; sem confirmação, "present" segue recusado
    if (intent === "present" && result?.reason === "compensation_pending" && !jaReconciliou) {
      // "sem_pendencia": a rotina deu baixa entre a recusa e a reconciliação
      const r = await reconciliarCompensacaoPendente(shopId);
      if (r === "concluida" || r === "sem_pendencia") {
        return claimEvolutionOperation(shopId, intent, instanceName, true);
      }
    }
    throw new Error(`EVOLUTION_OPERATION_IN_PROGRESS:${result?.reason ?? "lease_denied"}`);
  }
  return { token, generation: result.generation };
}

async function finalizeEvolutionOperation(
  shopId: string,
  intent: EvolutionOperationIntent,
  instanceName: string | null,
  lease: EvolutionOperationLease,
): Promise<EvolutionOperationResult> {
  const { data, error } = await supabaseAdmin.rpc("finalize_evolution_instance_operation", {
    _shop_id: shopId,
    _intent: intent,
    _instance_name: instanceName,
    _token: lease.token,
    _generation: lease.generation,
  } as never);
  if (error) throw new Error(`evolution_operation_finalize_failed: ${error.message}`);
  return data as unknown as EvolutionOperationResult;
}

async function releaseEvolutionOperation(
  shopId: string,
  lease: EvolutionOperationLease,
): Promise<EvolutionOperationResult> {
  const { data, error } = await supabaseAdmin.rpc("release_evolution_instance_operation", {
    _shop_id: shopId,
    _token: lease.token,
    _generation: lease.generation,
  });
  if (error) throw new Error(`evolution_operation_release_failed: ${error.message}`);
  return data as unknown as EvolutionOperationResult;
}

/**
 * Desfaz a instância criada quando o provisionamento falhou. A falha AQUI não
 * pode esconder o motivo original (quem chama relança o erro da criação): ela
 * vai para o log como instância possivelmente órfã no provedor, com a loja e o
 * nome, para a limpeza manual.
 *
 * Devolve se o resultado no provedor é CONCLUSIVO: só delete bem-sucedido ou
 * instância já ausente (404). Qualquer outra falha (4xx, 5xx, tempo-limite,
 * rede) é resultado desconhecido: uma recusa não prova que a instância saiu, e
 * o provedor pode ainda aplicar o delete depois. Segue para a confirmação sob o
 * lease, que só libera com a ausência confirmada.
 */
async function compensateEvolutionInstance(
  evolution: typeof import("@/lib/atendimento/evolution.server"),
  instanceName: string,
  shopId: string,
): Promise<"conclusivo" | "desconhecido"> {
  if (!instanciaDaLoja(shopId, instanceName)) return "desconhecido";
  try {
    await evolution.deleteInstance(instanceName);
    return "conclusivo";
  } catch (error) {
    if (evolution.isEvolutionInstanceMissing(error)) return "conclusivo";
    logger.error(
      "[quest.whatsapp] evolution_instance_compensation_failed: instância pode ter ficado órfã no provedor",
      // só a categoria: o erro do provedor pode ecoar o pedido (com a chave)
      undefined,
      { shopId, instanceName, categoria: categoriaFalhaWebhook(error) },
    );
    return "desconhecido";
  }
}

/**
 * Depois de um delete sem resultado confirmado, AINDA sob o lease: pergunta ao
 * provedor se a instância existe. Ausente (404) = o delete foi aplicado; viva =
 * o delete não foi aplicado, e repete o delete — só depois de renovar o lease
 * de novo (a consulta também leva tempo); qualquer outra resposta segue
 * desconhecida. "lease_perdido": o lease já não é desta compensação, nada é
 * apagado.
 */
async function confirmarCompensacao(
  evolution: typeof import("@/lib/atendimento/evolution.server"),
  instanceName: string,
  shopId: string,
  renovar: () => Promise<boolean>,
): Promise<"conclusivo" | "desconhecido" | "lease_perdido"> {
  if (!(await renovar())) return "lease_perdido";
  try {
    await evolution.getConnectionState(instanceName);
  } catch (error) {
    return evolution.isEvolutionInstanceMissing(error) ? "conclusivo" : "desconhecido";
  }
  if (!(await renovar())) return "lease_perdido";
  return compensateEvolutionInstance(evolution, instanceName, shopId);
}

/** prazo pedido em cada reserva: o teto da migração 20261124002060 (o delete tem tempo-limite de 15 s) */
const COMPENSACAO_LEASE_SEGUNDOS = 60;
/** confirmações (consulta + delete, ~20 s cada) depois de um resultado desconhecido */
const COMPENSACAO_CONFIRMACOES = 2;

type ReservaCompensacao = { pode_apagar?: boolean; generation?: number; motivo?: string };

async function reservarCompensacao(
  shopId: string,
  instanceName: string,
  lease: EvolutionOperationLease,
): Promise<ReservaCompensacao | null> {
  try {
    const { data, error } = await supabaseAdmin.rpc("evolution_reservar_compensacao", {
      _shop_id: shopId,
      _token: lease.token,
      _generation: lease.generation,
      _instance_name: instanceName,
      _lease_seconds: COMPENSACAO_LEASE_SEGUNDOS,
    });
    return error ? null : (data as unknown as ReservaCompensacao);
  } catch {
    return null;
  }
}

type ConclusaoCompensacao = {
  concluida?: boolean;
  liberado?: boolean;
  motivo?: string;
  liberar_em?: string;
};

/**
 * Dá baixa na compensação pendente (ausência confirmada) e solta o lease, numa
 * transação só (migração 20261124002090). Dentro da quarentena o banco só solta
 * o lease: a pendência fica para a reconciliação.
 */
async function concluirCompensacao(
  shopId: string,
  instanceName: string,
  lease: EvolutionOperationLease,
  abandonar = false,
): Promise<ConclusaoCompensacao | null> {
  try {
    const { data, error } = await supabaseAdmin.rpc("evolution_compensacao_concluir", {
      _shop_id: shopId,
      _token: lease.token,
      _generation: lease.generation,
      _instance_name: instanceName,
      _abandonar: abandonar,
    });
    return error ? null : (data as unknown as ConclusaoCompensacao);
  } catch {
    return null;
  }
}

/**
 * Compensação de uma tentativa de conectar/reconectar que falhou, com o lease
 * garantido (migrações 20261124002060 e 20261124002090). Ordem: RESERVA no
 * banco (evolution_reservar_compensacao, sob FOR UPDATE do lease), que grava a
 * COMPENSAÇÃO PENDENTE antes de tudo → delete na Evolution → conclusão.
 * Enquanto a pendência existir, nenhuma geração "present" nasce (o claim é
 * recusado com compensation_pending), então nenhum delete atrasado apaga uma
 * instância nova de mesmo nome.
 * Delete sem resultado confirmado (recusa 4xx, tempo-limite, rede, 5xx): sob o
 * lease (renovado a cada passo), o servidor confirma até 2 vezes no provedor
 * (ausente = aplicado; viva = repete o delete). Sem confirmação, solta o lease
 * e a pendência fica: a reconciliação (sob demanda e pela rotina a cada 5 min)
 * confirma a ausência depois da quarentena.
 * Sem autorização, não apaga nada: um DELETE do mesmo nome em curso deixa a
 * pendência gravada (caso (c)); outra geração tomou a loja, nada a fazer; a
 * reserva indisponível vai ao log (o nome é fixo por loja: a próxima conexão
 * adota a instância que ficou).
 */
async function compensarComLease(
  evolution: typeof import("@/lib/atendimento/evolution.server"),
  shopId: string,
  instanceName: string,
  lease: EvolutionOperationLease,
): Promise<void> {
  // uma nova tentativa se o banco não respondeu: sem a reserva não há pendência
  const reserva =
    (await reservarCompensacao(shopId, instanceName, lease)) ??
    (await reservarCompensacao(shopId, instanceName, lease));
  let liberar = lease;
  if (reserva?.pode_apagar === true && typeof reserva.generation === "number") {
    // a pendência já está gravada: se o processo morrer aqui, "present" segue
    // recusado até a reconciliação confirmar a ausência
    logger.warn("[quest.whatsapp] compensação autorizada: apagando a instância da tentativa", {
      shopId,
      instanceName,
    });
    const leaseDaCompensacao = { token: lease.token, generation: reserva.generation };
    // renova o MESMO lease (token e geração) antes de cada passo no provedor; se
    // ele já não for desta compensação, para sem apagar e sem soltar nada
    const renovar = async () => {
      const r = await reservarCompensacao(shopId, instanceName, leaseDaCompensacao);
      return r?.pode_apagar === true && r.generation === reserva.generation;
    };
    let resultado: "conclusivo" | "desconhecido" | "lease_perdido" =
      await compensateEvolutionInstance(evolution, instanceName, shopId);
    for (let i = 0; resultado === "desconhecido" && i < COMPENSACAO_CONFIRMACOES; i++) {
      resultado = await confirmarCompensacao(evolution, instanceName, shopId, renovar);
    }
    if (resultado === "lease_perdido") {
      // outra operação tem o lease: nada a soltar; a pendência segue gravada
      logger.error(
        "[quest.whatsapp] compensação interrompida: lease tomado por outra operação; a pendência fica para a reconciliação",
        undefined,
        { shopId, instanceName, generation: reserva.generation, resultado },
      );
      return;
    }
    if (resultado === "conclusivo") {
      const conclusao = await concluirCompensacao(shopId, instanceName, leaseDaCompensacao);
      if (conclusao?.liberado) {
        if (!conclusao.concluida) {
          logger.warn("[quest.whatsapp] compensação aplicada; pendência mantida até a quarentena", {
            shopId,
            instanceName,
            liberarEm: conclusao.liberar_em,
          });
        }
        return;
      }
      logger.error(
        "[quest.whatsapp] compensação aplicada, mas a baixa não foi gravada",
        undefined,
        {
          shopId,
          instanceName,
          motivo: conclusao?.motivo ?? "conclusao_indisponivel",
        },
      );
    } else {
      // o delete pode ainda acontecer no provedor, mas a pendência impede que
      // uma geração nova recrie o nome antes de a reconciliação confirmar
      logger.error(
        "[quest.whatsapp] compensação sem resultado confirmado: pendência registrada para a reconciliação",
        undefined,
        { shopId, instanceName, generation: reserva.generation, resultado },
      );
    }
    liberar = leaseDaCompensacao;
  } else if (reserva?.motivo === "pendente_registrada") {
    logger.warn(
      "[quest.whatsapp] compensação pendente: um DELETE do mesmo nome está em curso; a reconciliação confirma a ausência",
      { shopId, instanceName },
    );
  } else if (!reserva) {
    logger.error(
      "[quest.whatsapp] compensação sem reserva (banco indisponível): instância pode ter ficado no provedor; a próxima conexão adota a instância de mesmo nome",
      undefined,
      { shopId, instanceName, generation: lease.generation },
    );
  } else {
    logger.warn("[quest.whatsapp] compensação não autorizada: nada apagado no provedor", {
      shopId,
      instanceName,
      motivo: reserva.motivo,
    });
  }
  try {
    await releaseEvolutionOperation(shopId, liberar);
  } catch {
    logger.error("[quest.whatsapp] compensation lease cleanup state is unknown", undefined, {
      shopId,
    });
  }
}

type ResultadoReconciliacao = "concluida" | "pendente" | "sem_pendencia" | "ocupada";

/**
 * Reconcilia a compensação pendente mais antiga da loja (migração
 * 20261124002090): toma um lease próprio para o nome pendente e pergunta ao
 * provedor. Ausente: dá baixa (o banco exige a quarentena desde o último
 * delete). Viva: renova o lease, o que registra o novo delete, e apaga de novo;
 * a baixa fica para a próxima rodada. Sem resposta: solta o lease e a pendência
 * fica.
 */
async function reconciliarCompensacaoPendente(shopId: string): Promise<ResultadoReconciliacao> {
  const { randomUUID } = await import("node:crypto");
  const token = randomUUID();
  let inicio: {
    iniciada?: boolean;
    generation?: number;
    instance_name?: string;
    motivo?: string;
    expirada?: boolean;
  };
  try {
    const { data, error } = await supabaseAdmin.rpc("evolution_compensacao_iniciar_reconciliacao", {
      _shop_id: shopId,
      _token: token,
      _lease_seconds: COMPENSACAO_LEASE_SEGUNDOS,
    });
    if (error) throw new Error(error.message);
    inicio = (data ?? {}) as typeof inicio;
  } catch {
    logger.error("[quest.whatsapp] reconciliação da compensação indisponível", undefined, {
      shopId,
    });
    return "pendente";
  }
  if (!inicio.iniciada || typeof inicio.generation !== "number" || !inicio.instance_name) {
    return inicio.motivo === "sem_pendencia" ? "sem_pendencia" : "ocupada";
  }
  const lease = { token, generation: inicio.generation };
  const instanceName = inicio.instance_name;

  // prazo de abandono vencido (24 h): o provedor recusa o delete há muito tempo;
  // não apaga mais e dá baixa cumprida a quarentena (a loja não fica presa para
  // sempre). O banco APOSENTA o nome: um DELETE antigo que o provedor aplique
  // depois não alcança nenhuma instância nova; a próxima conexão usa outro nome
  if (inicio.expirada === true) {
    const abandono = await concluirCompensacao(shopId, instanceName, lease, true);
    if (abandono?.liberado) {
      if (!abandono.concluida) return "pendente";
      logger.error(
        "[quest.whatsapp] compensação pendente abandonada após 24 h: nome aposentado; a instância pode seguir órfã no provedor e a próxima conexão usa um nome novo",
        undefined,
        { shopId, instanceName },
      );
      return "concluida";
    }
    try {
      await releaseEvolutionOperation(shopId, lease);
    } catch {
      logger.error("[quest.whatsapp] reconciliation lease cleanup state is unknown", undefined, {
        shopId,
      });
    }
    return "pendente";
  }

  const evolution = await import("@/lib/atendimento/evolution.server");
  let existe: boolean | null = null;
  if (instanciaDaLoja(shopId, instanceName)) {
    try {
      await evolution.getConnectionState(instanceName);
      existe = true;
    } catch (error) {
      existe = evolution.isEvolutionInstanceMissing(error) ? false : null;
    }
  } else {
    logger.error(
      "[quest.whatsapp] compensação pendente com nome que não é da loja: nada pedido ao provedor",
      undefined,
      { shopId },
    );
  }

  if (existe === false) {
    const conclusao = await concluirCompensacao(shopId, instanceName, lease);
    if (conclusao?.liberado) {
      if (conclusao.concluida) {
        logger.info("[quest.whatsapp] compensação pendente concluída: instância ausente", {
          shopId,
          instanceName,
        });
        return "concluida";
      }
      return "pendente";
    }
  } else if (existe === true) {
    // a renovação registra o delete (a quarentena recomeça) ANTES de enviá-lo
    const renovacao = await reservarCompensacao(shopId, instanceName, lease);
    if (renovacao?.pode_apagar === true && renovacao.generation === lease.generation) {
      await compensateEvolutionInstance(evolution, instanceName, shopId);
    }
  }
  try {
    await releaseEvolutionOperation(shopId, lease);
  } catch {
    logger.error("[quest.whatsapp] reconciliation lease cleanup state is unknown", undefined, {
      shopId,
    });
  }
  return "pendente";
}

/** pendência mais velha que isso vira alerta (erro) no log da rotina */
const PENDENCIA_ALERTA_MS = 60 * 60 * 1000;
/**
 * orçamento de tempo de uma rodada da rotina (roda a cada 5 min): depois dele,
 * nenhuma loja nova começa; as restantes ficam para a próxima rodada
 */
const ROTINA_ORCAMENTO_MS = 60_000;

/**
 * Rotina (pg_cron a cada 5 min, /api/public/hooks/evolution-compensacoes):
 * reconcilia as compensações pendentes, as mais antigas primeiro, uma loja por
 * vez. Falha ao listar devolve falhou: true. truncado: a lista veio cheia (pode
 * haver mais pendências além do limite) ou o orçamento de tempo acabou antes do
 * fim; as restantes ficam para a próxima rodada.
 */
export async function reconciliarCompensacoesPendentes(limite = 20): Promise<{
  falhou: boolean;
  total: number;
  concluidas: number;
  ficaram: number;
  truncado: boolean;
}> {
  const { data, error } = await supabaseAdmin.rpc("evolution_compensacoes_pendentes", {
    _limite: limite,
  });
  if (error) {
    logger.error("[quest.whatsapp] lista de compensações pendentes indisponível", undefined, {});
    return { falhou: true, total: 0, concluidas: 0, ficaram: 0, truncado: false };
  }
  const pendencias = (data ?? []) as Array<{
    shop_id: string;
    instance_name: string;
    criada_em: string;
    tentativas: number;
  }>;
  let concluidas = 0;
  const lojas = new Set<string>();
  const inicio = Date.now();
  let truncado = pendencias.length >= limite;
  for (const p of pendencias) {
    if (Date.now() - inicio > ROTINA_ORCAMENTO_MS) {
      truncado = true;
      break;
    }
    if (lojas.has(p.shop_id)) continue;
    lojas.add(p.shop_id);
    const r = await reconciliarCompensacaoPendente(p.shop_id);
    if (r === "concluida") concluidas += 1;
    else if (Date.now() - new Date(p.criada_em).getTime() > PENDENCIA_ALERTA_MS) {
      logger.error("[quest.whatsapp] compensação pendente há mais de 1 h", undefined, {
        shopId: p.shop_id,
        instanceName: p.instance_name,
        tentativas: p.tentativas,
        resultado: r,
      });
    }
  }
  return {
    falhou: false,
    total: pendencias.length,
    concluidas,
    ficaram: pendencias.length - concluidas,
    truncado,
  };
}

async function provisionEvolutionInstance(
  shopId: string,
  instanceName: string,
  userId: string | null,
  action: "instance_created" | "instance_recreated",
  existingLease?: EvolutionOperationLease,
): Promise<EvolutionInstanceStatus> {
  const evolution = await import("@/lib/atendimento/evolution.server");
  const lease = existingLease ?? (await claimEvolutionOperation(shopId, "present", instanceName));
  let created: Awaited<ReturnType<typeof evolution.createInstance>> | undefined;
  let finalized = false;
  try {
    try {
      created = await evolution.createInstance(instanceName);
    } catch (createError) {
      // Uma segunda requisição pode ter recriado a instância entre o probe 404 e
      // o POST. Só adotamos quando o probe seguinte comprova que ela existe.
      try {
        await evolution.getConnectionState(instanceName);
        created = await evolution.connectInstance(instanceName);
      } catch {
        throw createError;
      }
    }

    const { ensureShopWebhookSecret } = await import("@/lib/atendimento/evolution.functions");
    const webhookSecret = await ensureShopWebhookSecret(instanceName, shopId);
    await evolution.setWebhook(instanceName, evolution.buildWebhookUrl(instanceName), {
      Authorization: `Bearer ${webhookSecret}`,
    });

    const completed = await finalizeEvolutionOperation(shopId, "present", instanceName, lease);
    if (!completed.completed) {
      throw new Error("EVOLUTION_OPERATION_SUPERSEDED");
    }
    finalized = true;

    await auditWhatsApp(shopId, "evolution", action, userId, { instanceName });

    const status = await getEvolutionStatus(shopId);
    const qr = created?.qrcode?.base64 ?? created?.base64 ?? null;
    if (qr) {
      status.qrCode = qr;
      status.qrExpiresAt = new Date(Date.now() + 60_000).toISOString();
      status.state = "QR_PENDING";
    }
    return status;
  } catch (error) {
    // O nome da instância é compartilhado entre gerações: só apaga com o lease
    // garantido (reserva → delete → libera), nunca depois de liberar
    if (!finalized) await compensarComLease(evolution, shopId, instanceName, lease);
    throw error;
  }
}

/** Aviso mostrado quando a conexão seguiu mas o webhook não pôde ser regravado. */
export const AVISO_WEBHOOK_NAO_REGRAVADO =
  'O webhook do WhatsApp não pôde ser atualizado: mensagens novas podem não chegar. Clique em "Status" para tentar de novo.';

/**
 * Categoria segura de uma falha ao regravar o webhook, para log e tela. Nunca
 * a mensagem bruta: o pedido leva `Authorization: Bearer <segredo>` e o erro do
 * provedor traz até 500 caracteres do corpo da resposta.
 */
export function categoriaFalhaWebhook(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (message.startsWith("EVOLUTION_WEBHOOK_BASE_URL")) return "base_invalida";
  if (message.startsWith("EVOLUTION_OPERATION_IN_PROGRESS")) return "operacao_em_andamento";
  if (message === "EVOLUTION_OPERATION_SUPERSEDED") return "vinculo_mudou";
  if (message.startsWith("evolution_webhook_")) return message.split(":")[0];
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === "number") return `provedor_${status}`;
  return "falha_desconhecida";
}

/**
 * Confere e regrava o webhook SOB o lease que o chamador já tem (o mesmo de
 * conectar, desconectar e apagar). Não lança: a falha volta como categoria segura
 * para o chamador avisar a tela.
 */
async function regravarWebhookSobLease(
  instanceName: string,
  shopId: string,
  timeoutMs?: number,
): Promise<{ ok: true; situacao: "ok" | "regravado" } | { ok: false; categoria: string }> {
  try {
    const { garantirWebhookDaInstancia } = await import("@/lib/atendimento/evolution.functions");
    const situacao = await garantirWebhookDaInstancia(instanceName, shopId, {
      forcar: true,
      timeoutMs,
    });
    return { ok: true, situacao };
  } catch (error) {
    const categoria = categoriaFalhaWebhook(error);
    logger.error("[quest.whatsapp] webhook_regravacao_falhou", undefined, {
      shopId,
      instanceName,
      categoria,
    });
    return { ok: false, categoria };
  }
}

/**
 * Botão "Status" do painel: confere e regrava o webhook da instância vinculada
 * sem QR nem desconexão. Toma o lease da operação; se outra operação (conectar,
 * desconectar, apagar) estiver em curso, recusa em vez de correr com ela. Sob o
 * lease, revalida que a loja ainda está vinculada a ESTA instância antes de
 * escrever no provedor, e libera o lease sem mudar o estado da conexão.
 */
export async function conferirWebhookEvolution(
  shopId: string,
  opcoes: { timeoutMs?: number } = {},
): Promise<{ ok: true; situacao: "ok" | "regravado" } | { ok: false; categoria: string }> {
  const lerVinculo = async () => {
    const { data, error } = await supabaseAdmin
      .from("shops")
      .select("whatsapp_instance_name")
      .eq("id", shopId)
      .maybeSingle();
    if (error) throw new Error("evolution_webhook_shop_lookup_failed");
    return instanciaDaLoja(shopId, data?.whatsapp_instance_name);
  };
  const instanceName = await lerVinculo();
  if (!instanceName) return { ok: false, categoria: "sem_instancia" };

  let lease: EvolutionOperationLease;
  try {
    lease = await claimEvolutionOperation(shopId, "present", instanceName);
  } catch (error) {
    return { ok: false, categoria: categoriaFalhaWebhook(error) };
  }
  try {
    if ((await lerVinculo()) !== instanceName) return { ok: false, categoria: "vinculo_mudou" };
    return await regravarWebhookSobLease(instanceName, shopId, opcoes.timeoutMs);
  } finally {
    try {
      await releaseEvolutionOperation(shopId, lease);
    } catch {
      logger.error("[quest.whatsapp] webhook lease cleanup state is unknown", undefined, {
        shopId,
      });
    }
  }
}

export async function createEvolutionInstance(
  shopId: string,
  userId: string,
): Promise<EvolutionInstanceStatus> {
  const { data: shop } = await supabaseAdmin
    .from("shops")
    .select("whatsapp_instance_name")
    .eq("id", shopId)
    .maybeSingle();
  if (!shop) throw new Error("SHOP_NOT_FOUND");

  const evolution = await import("@/lib/atendimento/evolution.server");
  const persistedName = instanciaDaLoja(shopId, shop.whatsapp_instance_name);
  if (persistedName) {
    try {
      await evolution.getConnectionState(persistedName);
      return getEvolutionStatus(shopId);
    } catch (error) {
      if (!evolution.isEvolutionInstanceMissing(error)) throw error;
      logger.warn("[quest.whatsapp] persisted Evolution instance is missing; recreating", {
        shopId,
      });
      return provisionEvolutionInstance(shopId, persistedName, userId, "instance_recreated");
    }
  }

  return provisionEvolutionInstance(
    shopId,
    await nomeDeInstanciaNova(shopId),
    userId,
    "instance_created",
  );
}

/**
 * Nome para uma instância nova da loja: o derivado do tenant ou, se ele foi
 * aposentado por abandono de uma compensação (migração 20261124002090), o
 * próximo livre (base_r2, base_r3...). O claim "present" confere de novo, no
 * banco, que o nome não está aposentado; se a consulta falhar, segue o base e
 * o claim recusa (instance_name_retired) caso ele esteja aposentado.
 */
async function nomeDeInstanciaNova(shopId: string): Promise<string> {
  const base = instanceNameForShop(shopId);
  try {
    const { data, error } = await supabaseAdmin.rpc("evolution_nome_instancia", {
      _shop_id: shopId,
      _base: base,
    });
    if (error || typeof data !== "string" || !data.trim()) throw new Error("sem_nome");
    return data;
  } catch {
    logger.warn("[quest.whatsapp] nome de instância indisponível; usando o nome-base", { shopId });
    return base;
  }
}

export async function refreshEvolutionQr(
  shopId: string,
  userId: string | null,
): Promise<EvolutionInstanceStatus> {
  const { data: shop, error: shopError } = await supabaseAdmin
    .from("shops")
    .select("whatsapp_instance_name")
    .eq("id", shopId)
    .maybeSingle();
  if (shopError) throw new Error(`evolution_shop_lookup_failed: ${shopError.message}`);
  const instanceName = instanciaDaLoja(shopId, shop?.whatsapp_instance_name);
  if (!instanceName) throw new Error("NO_INSTANCE");

  let lease: EvolutionOperationLease;
  try {
    lease = await claimEvolutionOperation(shopId, "present", instanceName);
  } catch (error) {
    // a reconciliação acabou de abandonar a compensação (24 h): o nome foi
    // aposentado e a loja, desvinculada; mostra o estado atual (sem instância)
    // para o dono conectar de novo, já com um nome novo
    if (error instanceof Error && error.message.endsWith(":instance_name_retired")) {
      return getEvolutionStatus(shopId);
    }
    throw error;
  }
  const evolution = await import("@/lib/atendimento/evolution.server");
  let connected;
  try {
    connected = await evolution.connectInstance(instanceName);
  } catch (error) {
    if (evolution.isEvolutionInstanceMissing(error)) {
      return provisionEvolutionInstance(shopId, instanceName, userId, "instance_recreated", lease);
    }
    await releaseEvolutionOperation(shopId, lease);
    throw error;
  }

  // ainda sob o lease (antes de finalizar): o webhook pode ter ficado com o
  // endereço antigo (troca de domínio, EVOLUTION_WEBHOOK_BASE_URL nova)
  const webhook = await regravarWebhookSobLease(instanceName, shopId);

  try {
    const completed = await finalizeEvolutionOperation(shopId, "present", instanceName, lease);
    if (!completed.completed) throw new Error("EVOLUTION_OPERATION_SUPERSEDED");
  } catch (error) {
    await compensarComLease(evolution, shopId, instanceName, lease);
    throw error;
  }

  const status = await getEvolutionStatus(shopId);
  if (!webhook.ok) status.webhookAviso = AVISO_WEBHOOK_NAO_REGRAVADO;
  const qr = connected?.qrcode?.base64 ?? connected?.base64 ?? null;
  if (qr) {
    status.qrCode = qr;
    status.qrExpiresAt = new Date(Date.now() + 60_000).toISOString();
    status.state = "QR_PENDING";
  } else if (connected && (connected as { instance?: string }).instance) {
    status.state = "CONNECTED";
  }
  return status;
}

export async function reconnectEvolution(
  shopId: string,
  userId: string,
): Promise<EvolutionInstanceStatus> {
  const status = await getEvolutionStatus(shopId);
  if (!status.instanceName) throw new Error("NO_INSTANCE");
  await auditWhatsApp(shopId, "evolution", "reconnect_requested", userId);
  return refreshEvolutionQr(shopId, userId);
}

export async function disconnectEvolution(
  shopId: string,
  userId: string,
): Promise<EvolutionInstanceStatus> {
  const { data: shop, error: shopError } = await supabaseAdmin
    .from("shops")
    .select("whatsapp_instance_name")
    .eq("id", shopId)
    .maybeSingle();
  if (shopError) throw new Error(`evolution_shop_lookup_failed: ${shopError.message}`);
  if (!shop) throw new Error("SHOP_NOT_FOUND");
  const instanceName = instanciaDaLoja(shopId, shop.whatsapp_instance_name);
  if (!instanceName) throw new Error("NO_INSTANCE");

  const lease = await claimEvolutionOperation(shopId, "disconnecting", instanceName);
  const evolution = await import("@/lib/atendimento/evolution.server");
  try {
    await evolution.logoutInstance(instanceName);
  } catch (error) {
    await releaseEvolutionOperation(shopId, lease).catch((cleanupError) => {
      logger.error("[quest.whatsapp] disconnect lease cleanup state is unknown", cleanupError, {
        shopId,
      });
    });
    throw error;
  }

  try {
    const completed = await finalizeEvolutionOperation(
      shopId,
      "disconnecting",
      instanceName,
      lease,
    );
    if (!completed.completed) throw new Error("EVOLUTION_OPERATION_SUPERSEDED");
  } catch (error) {
    await releaseEvolutionOperation(shopId, lease).catch((cleanupError) => {
      logger.error("[quest.whatsapp] disconnect finalize cleanup state is unknown", cleanupError, {
        shopId,
      });
    });
    throw error;
  }

  await auditWhatsApp(shopId, "evolution", "disconnected", userId);
  return {
    shopId,
    state: "DISCONNECTED",
    instanceName,
    connectedNumber: null,
    qrCode: null,
    qrExpiresAt: null,
    errorMessage: null,
  };
}

export async function deleteEvolutionInstance(
  shopId: string,
  userId: string,
): Promise<{ state: "NO_INSTANCE" }> {
  const { data: shop, error: shopError } = await supabaseAdmin
    .from("shops")
    .select("whatsapp_instance_name")
    .eq("id", shopId)
    .maybeSingle();
  if (shopError) throw new Error(`evolution_shop_lookup_failed: ${shopError.message}`);
  if (!shop) throw new Error("SHOP_NOT_FOUND");
  const instanceName = instanciaDaLoja(shopId, shop.whatsapp_instance_name);
  const lease = await claimEvolutionOperation(shopId, "absent", instanceName);
  const evolution = await import("@/lib/atendimento/evolution.server");

  if (instanceName) {
    try {
      await evolution.deleteInstance(instanceName);
    } catch (error) {
      if (!evolution.isEvolutionInstanceMissing(error)) {
        await releaseEvolutionOperation(shopId, lease);
        throw error;
      }
    }
  }

  try {
    // o nome APAGADO fica na operação (instance_name): é por ele que uma
    // compensação atrasada da mesma instância é autorizada depois (20261124002060)
    const completed = await finalizeEvolutionOperation(shopId, "absent", instanceName, lease);
    if (!completed.completed) {
      throw new Error("EVOLUTION_OPERATION_SUPERSEDED");
    }
  } catch (error) {
    await releaseEvolutionOperation(shopId, lease).catch((cleanupError) => {
      logger.error("[quest.whatsapp] delete lease cleanup failed", cleanupError, { shopId });
    });
    throw error;
  }
  if (instanceName) {
    // Excluir instância NÃO apaga histórico de mensagens já persistido.
    await auditWhatsApp(shopId, "evolution", "instance_deleted", userId, { instanceName });
  }
  return { state: "NO_INSTANCE" };
}
