import type { LinkDoPainel } from "@/lib/loja/link-para-a-tela";
import { ambienteDoProcesso, lerAmbiente } from "@/lib/config/ambiente.server";
import { MARCA } from "@/lib/infra/marca";
import { logger } from "@/lib/infra/logger";
import {
  NadaSaiuError,
  OutboxDeliveryUncertainError,
} from "@/lib/realtime/delivery-uncertain.server";
/**
 * Web Push server-side helper (server-only).
 *
 * Usa `web-push` com chaves VAPID guardadas em env vars do backend.
 * NUNCA importe este arquivo em código que vai pro client.
 */
import webpush from "web-push";
import { createECDH } from "node:crypto";
import { Agent } from "node:https";
import { enderecoDePushAceito } from "./push-endereco";

/** base64url ou base64 padrão (com ou sem "=") para bytes; null se não for base64. */
function bytesDeBase64Url(valor: string): Buffer | null {
  const limpo = valor.trim().replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  if (!/^[A-Za-z0-9_-]+$/.test(limpo)) return null;
  return Buffer.from(limpo, "base64url");
}

/**
 * O push está pronto NESTE servidor? Só com um PAR VAPID válido e coerente:
 * pública = ponto P-256 não comprimido (65 bytes, começa em 0x04), privada =
 * 32 bytes, e a pública é a derivada da privada. Assim o botão nunca aparece
 * para uma configuração que falharia no envio. A privada nunca sai daqui.
 */
function parVapid(
  fonte: Record<string, string | undefined>,
): { publica: string; privada: string } | null {
  const publica = bytesDeBase64Url(fonte.VAPID_PUBLIC_KEY ?? "");
  const lida = bytesDeBase64Url(fonte.VAPID_PRIVATE_KEY ?? "");
  if (!publica || publica.length !== 65 || publica[0] !== 0x04) return null;
  // a privada é um número de 32 bytes; geradores como o ECDH do Node omitem os
  // zeros à esquerda (cerca de 1 chave em 256 sai com 31 bytes): completa
  if (!lida || lida.length === 0 || lida.length > 32) return null;
  const privada = Buffer.concat([Buffer.alloc(32 - lida.length), lida]);
  try {
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(privada);
    if (!ecdh.getPublicKey().equals(publica)) return null;
  } catch {
    return null;
  }
  // normalizadas em base64url sem padding: o formato que o web-push exige
  return { publica: publica.toString("base64url"), privada: privada.toString("base64url") };
}

/** Contato do VAPID: o web-push só aceita `mailto:` ou `https:`. */
function assuntoVapid(fonte: Record<string, string | undefined>): string | null {
  const assunto = fonte.VAPID_SUBJECT?.trim() || `mailto:${MARCA.emailContato}`;
  if (/^mailto:\S+@\S+$/.test(assunto)) return assunto;
  try {
    return new URL(assunto).protocol === "https:" ? assunto : null;
  } catch {
    return null;
  }
}

export function configDoPush(fonte: Record<string, string | undefined> = ambienteDoProcesso()): {
  ativo: boolean;
  chavePublica: string | null;
} {
  const par = parVapid(fonte);
  // mesma regra do envio: o botão só aparece se o envio também funcionaria
  return par && assuntoVapid(fonte)
    ? { ativo: true, chavePublica: par.publica }
    : { ativo: false, chavePublica: null };
}

let configured = false;

function ensureConfigured(): boolean {
  if (configured) return true;
  const publicKey = lerAmbiente("VAPID_PUBLIC_KEY");
  const privateKey = lerAmbiente("VAPID_PRIVATE_KEY");
  if (!publicKey || !privateKey) {
    logger.warn("[push] VAPID keys ausentes — push desativado");
    return false;
  }
  // mesma validação que decide se o botão aparece: par incoerente não envia
  const par = parVapid(ambienteDoProcesso());
  const subject = assuntoVapid(ambienteDoProcesso());
  if (!par || !subject) {
    logger.error("[push] par VAPID ou contato (VAPID_SUBJECT) inválido — push desativado");
    return false;
  }
  try {
    webpush.setVapidDetails(subject, par.publica, par.privada);
    configured = true;
    return true;
  } catch {
    logger.error("[push] falha ao configurar VAPID", new Error("vapid_configuration_failed"));
    return false;
  }
}

export interface PushPayload {
  title: string;
  body?: string;
  /** Só endereço do próprio app: a área da pessoa, os planos, a segurança da conta ou uma tela do painel já com o estabelecimento. */
  url?: "/app" | "/app/perfil" | "/planos" | `/auth/${string}` | LinkDoPainel;
  icon?: string;
  badge?: string;
  tag?: string;
  image?: string;
  data?: Record<string, unknown>;
  requireInteraction?: boolean;
}

export interface PushSubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** O web-push não tem prazo próprio, e o `timeout` dele só mede silêncio do socket. */
export const PRAZO_DO_ENVIO_MS = 10_000;

/** Um envio com prazo TOTAL: vencido, a conexão é derrubada e a promessa rejeita. */
async function enviarComPrazo(s: PushSubscriptionRow, body: string): Promise<void> {
  const agent = new Agent();
  let relogio: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        body,
        { TTL: 60 * 60 * 24, timeout: PRAZO_DO_ENVIO_MS, agent },
      ),
      new Promise((_, reject) => {
        relogio = setTimeout(() => reject(new Error("push_prazo_vencido")), PRAZO_DO_ENVIO_MS);
      }),
    ]);
  } finally {
    clearTimeout(relogio);
    agent.destroy();
  }
}

/**
 * Envia para uma lista de inscrições. Remove as inválidas (404/410) e as de
 * endereço fora dos serviços de push (gravadas direto na tabela): essas nem abrem
 * conexão.
 */
export async function sendPushBatch(
  subs: PushSubscriptionRow[],
  payload: PushPayload,
): Promise<{ sent: number; failed: number; removed: string[] }> {
  if (!ensureConfigured() || subs.length === 0) {
    return { sent: 0, failed: 0, removed: [] };
  }
  const body = JSON.stringify(payload);
  const removed: string[] = [];
  let sent = 0;
  let failed = 0;

  await Promise.all(
    subs.map(async (s) => {
      if (!enderecoDePushAceito(s.endpoint)) {
        removed.push(s.id);
        logger.warn("[push] inscrição com endereço não aceito removida");
        return;
      }
      try {
        await enviarComPrazo(s, body);
        sent++;
      } catch (err: unknown) {
        const status = (err as { statusCode?: number } | null)?.statusCode;
        if (status === 404 || status === 410) {
          removed.push(s.id);
        } else {
          failed++;
          logger.error("[push] envio falhou", { status });
        }
      }
    }),
  );

  return { sent, failed, removed };
}

/** O push está configurado neste ambiente? Sem VAPID nada sai. */
export function isPushConfigured(): boolean {
  return ensureConfigured();
}

interface PushDeliveryResult {
  /** VAPID configurado. Se false, nada foi nem poderia ser enviado. */
  configured: boolean;
  /** Inscrições encontradas para os destinatários. Zero = ninguém para notificar. */
  subscriptions: number;
  sent: number;
  failed: number;
}

/**
 * Envia push para todos os dispositivos de um usuário.
 * Usa supabaseAdmin (bypass RLS) — pressupõe que o caller já validou autorização.
 *
 * Devolve o resultado em vez de `void` porque quem chama precisa distinguir três
 * situações que antes eram indistinguíveis: push desligado no ambiente, usuário
 * sem nenhuma inscrição, e envio que falhou. O consumidor do outbox usa isso
 * para não marcar como entregue o que não saiu.
 *
 * `lojaId`: aviso da equipe daquele estabelecimento. O aparelho pessoal (sem loja, o padrão do
 * "Ativar") recebe de todos; o que foi ligado a OUTRO estabelecimento não recebe.
 */
export async function sendPushToUser(
  userId: string,
  payload: PushPayload,
  lojaId?: string,
): Promise<PushDeliveryResult> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  if (!ensureConfigured()) return { configured: false, subscriptions: 0, sent: 0, failed: 0 };

  const { data: aparelhos, error } = await supabaseAdmin
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth, shop_id")
    .eq("user_id", userId);
  if (error || !aparelhos) throw new NadaSaiuError("push_subscriptions_read_failed");
  const data = aparelhos.filter((a) => !lojaId || !a.shop_id || a.shop_id === lojaId);
  if (data.length === 0) {
    return { configured: true, subscriptions: 0, sent: 0, failed: 0 };
  }
  const result = await sendPushBatch(data as PushSubscriptionRow[], payload);
  if (result.failed > 0) throw new OutboxDeliveryUncertainError("push_delivery_partial_or_unknown");
  if (result.removed.length > 0) {
    try {
      const receipt = await supabaseAdmin
        .from("push_subscriptions")
        .delete()
        .in("id", result.removed);
      if (receipt.error) throw new OutboxDeliveryUncertainError("push_subscription_cleanup_failed");
    } catch {
      throw new OutboxDeliveryUncertainError("push_subscription_cleanup_failed");
    }
  }
  return {
    configured: true,
    subscriptions: data.length,
    sent: result.sent,
    failed: result.failed,
  };
}

type DadosDaInscricao = {
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string;
  shopId?: string;
  /** Só no clique em "Ativar": a inscrição deste aparelho pode passar para quem clicou. */
  assumir?: boolean;
};

type LinhaDaInscricao = {
  id: string;
  user_id: string;
  p256dh: string;
  auth: string;
  shop_id: string | null;
};

/**
 * Quem pode mexer na inscrição de um aparelho: o dono da linha ou quem
 * apresenta o segredo da própria inscrição (`auth` + `p256dh`), que só o
 * navegador daquele aparelho conhece. Isso resolve o aparelho compartilhado
 * (a Bia entra no tablet em que a Ana ativou) sem deixar ninguém tomar a
 * inscrição de outro aparelho só por conhecer o endpoint.
 */
function podeMexer(
  linha: LinhaDaInscricao,
  userId: string,
  segredo: { p256dh: string; auth: string },
) {
  return (
    linha.user_id === userId || (linha.auth === segredo.auth && linha.p256dh === segredo.p256dh)
  );
}

/**
 * Grava a inscrição deste aparelho em nome de `userId`. A permissão de loja
 * (`shopId`) é conferida por quem chama. Ao passar a inscrição para outra
 * pessoa, a loja da linha é zerada (a não ser que venha a loja da nova pessoa).
 */
export async function gravarInscricaoDoAparelho(
  userId: string,
  d: DadosDaInscricao,
): Promise<
  | { ok: true }
  | {
      ok: false;
      error: "forbidden" | "de_outra_pessoa" | "sem_inscricao" | "falha_gravacao";
    }
> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const lida = await supabaseAdmin
    .from("push_subscriptions")
    .select("id, user_id, p256dh, auth, shop_id")
    .eq("endpoint", d.endpoint)
    .maybeSingle();
  if (lida.error) return { ok: false, error: "falha_gravacao" };
  const agora = new Date().toISOString();
  const comum = {
    user_id: userId,
    p256dh: d.p256dh,
    auth: d.auth,
    user_agent: d.userAgent ?? null,
    last_seen_at: agora,
    failure_count: 0,
  };
  const linha = lida.data as LinhaDaInscricao | null;
  // a conferência ao abrir o app só confirma o que existe: sem linha (o
  // servidor a apagou), quem cria de novo é o clique em "Ativar", com a loja
  if (!linha && !d.assumir) return { ok: false, error: "sem_inscricao" };
  if (!linha) {
    const novo = await supabaseAdmin
      .from("push_subscriptions")
      .insert({ ...comum, endpoint: d.endpoint, shop_id: d.shopId ?? null });
    if (!novo.error) return { ok: true };
    // duas abas ativando ao mesmo tempo: a outra gravou primeiro. Se a linha que
    // ficou é ESTA inscrição (mesma pessoa e mesmo segredo), está feito
    if (novo.error.code === "23505") {
      const vencedora = await supabaseAdmin
        .from("push_subscriptions")
        .select("id, user_id, p256dh, auth, shop_id")
        .eq("endpoint", d.endpoint)
        .maybeSingle();
      const v = vencedora.data as LinhaDaInscricao | null;
      if (
        !vencedora.error &&
        v &&
        v.user_id === userId &&
        v.auth === d.auth &&
        v.p256dh === d.p256dh
      ) {
        return { ok: true };
      }
    }
    return { ok: false, error: "falha_gravacao" };
  }
  if (!podeMexer(linha, userId, d)) return { ok: false, error: "forbidden" };
  const mesmaPessoa = linha.user_id === userId;
  // a conferência ao abrir o app nunca troca o dono: só o clique em "Ativar"
  if (!mesmaPessoa && !d.assumir) return { ok: false, error: "de_outra_pessoa" };
  const atualizada = await supabaseAdmin
    .from("push_subscriptions")
    // "Ativar" sem loja deixa o aparelho pessoal (recebe de todas as lojas de
    // quem ativou); só a conferência da mesma pessoa mantém a loja que estava
    .update({
      ...comum,
      shop_id: d.shopId ?? (mesmaPessoa && !d.assumir ? linha.shop_id : null),
    })
    // a linha ainda é a que foi conferida (ninguém trocou no meio)
    .eq("id", linha.id)
    .eq("user_id", linha.user_id)
    .eq("auth", linha.auth)
    .eq("p256dh", linha.p256dh)
    .select("id");
  if (atualizada.error || !atualizada.data || atualizada.data.length !== 1) {
    return { ok: false, error: "falha_gravacao" };
  }
  return { ok: true };
}

/**
 * Remove a inscrição deste aparelho. Sem linha no servidor já está removida
 * (idempotente); linha de outra pessoa só sai com o segredo da inscrição.
 */
export async function removerInscricaoDoAparelho(
  userId: string,
  d: { endpoint: string; p256dh: string; auth: string },
): Promise<{ ok: true; removidas: number } | { ok: false; error: "forbidden" | "falha_remocao" }> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const lida = await supabaseAdmin
    .from("push_subscriptions")
    .select("id, user_id, p256dh, auth, shop_id")
    .eq("endpoint", d.endpoint)
    .maybeSingle();
  if (lida.error) return { ok: false, error: "falha_remocao" };
  const linha = lida.data as LinhaDaInscricao | null;
  if (!linha) return { ok: true, removidas: 0 };
  // só apaga ESTA inscrição (mesmo endereço E mesmas chaves). Uma remoção
  // antiga da mesma pessoa, com outras chaves, não pode apagar a inscrição nova
  const mesmaInscricao = linha.auth === d.auth && linha.p256dh === d.p256dh;
  if (!mesmaInscricao) {
    return linha.user_id === userId
      ? { ok: true, removidas: 0 }
      : { ok: false, error: "forbidden" };
  }
  if (!podeMexer(linha, userId, d)) return { ok: false, error: "forbidden" };
  // apaga só a MESMA linha que foi conferida: se no meio ela mudou de dono ou
  // de segredo, nada sai (corrida) e quem chamou recebe falha
  const apagada = await supabaseAdmin
    .from("push_subscriptions")
    .delete()
    .eq("id", linha.id)
    .eq("user_id", linha.user_id)
    .eq("auth", linha.auth)
    .eq("p256dh", linha.p256dh)
    .select("id");
  if (apagada.error || !apagada.data || apagada.data.length !== 1) {
    return { ok: false, error: "falha_remocao" };
  }
  return { ok: true, removidas: 1 };
}
