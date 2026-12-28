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

interface PushPayload {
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

interface PushSubscriptionRow {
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
async function sendPushBatch(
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
 */
export async function sendPushToUser(
  userId: string,
  payload: PushPayload,
): Promise<PushDeliveryResult> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  if (!ensureConfigured()) return { configured: false, subscriptions: 0, sent: 0, failed: 0 };

  const { data, error } = await supabaseAdmin
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .eq("user_id", userId);
  if (error || !data) throw new NadaSaiuError("push_subscriptions_read_failed");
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ResultadoEnvioLoja =
  | { ok: true; sent: number; failed: 0 }
  | {
      ok: false;
      motivo:
        | "nao_configurado"
        | "loja_invalida"
        | "falha_leitura"
        | "sem_destinatarios"
        | "falha_envio"
        | "entrega_parcial";
      sent: number;
      failed: number;
      /**
       * Pode repetir o envio inteiro? Só quando NINGUÉM recebeu por falha
       * passageira (leitura ou envio). Entrega parcial nunca: duplicaria o aviso
       * em quem já recebeu.
       */
      repetivel: boolean;
    };

/**
 * Envia push para todos os membros de uma loja (owner + shop_members).
 * Nunca diz "ok" sem ter conseguido: push desligado, falha ao ler destinatários
 * ninguém com notificações ativas, envio que não chegou a ninguém e limpeza
 * das inscrições vencidas que falhou voltam como `ok: false` (e ficam no log).
 */
export async function sendPushToShop(
  shopId: string,
  payload: PushPayload,
): Promise<ResultadoEnvioLoja> {
  if (!ensureConfigured())
    return { ok: false, motivo: "nao_configurado", sent: 0, failed: 0, repetivel: false };
  // o id da loja entra num filtro do PostgREST: só UUID passa
  if (!UUID.test(shopId))
    return { ok: false, motivo: "loja_invalida", sent: 0, failed: 0, repetivel: false };
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const [lojaLida, membrosLidos] = await Promise.all([
    supabaseAdmin.from("shops").select("owner_id").eq("id", shopId).maybeSingle(),
    supabaseAdmin.from("shop_members").select("user_id").eq("shop_id", shopId),
  ]);
  if (lojaLida.error || membrosLidos.error) {
    logger.error("[push] falha ao ler destinatários da loja", {
      motivo: "push_shop_read_failed",
      erro: lojaLida.error?.message ?? membrosLidos.error?.message,
    });
    return { ok: false, motivo: "falha_leitura", sent: 0, failed: 0, repetivel: true };
  }
  const shop = lojaLida.data;
  const members = membrosLidos.data;
  const userIds = new Set<string>();
  if (shop && (shop as { owner_id?: string }).owner_id) {
    userIds.add((shop as { owner_id: string }).owner_id);
  }
  for (const m of (members ?? []) as Array<{ user_id: string }>) {
    userIds.add(m.user_id);
  }
  // ninguém para avisar não é sucesso: o aviso não chegou a ninguém
  if (userIds.size === 0) {
    logger.warn("[push] loja sem dono nem membros para avisar");
    return { ok: false, motivo: "sem_destinatarios", sent: 0, failed: 0, repetivel: false };
  }
  // aparelhos pessoais (sem loja, o padrão do "Ativar") recebem de todas as
  // lojas da pessoa; uma linha ligada explicitamente a OUTRA loja não recebe
  const { data: subs, error: erroInscricoes } = await supabaseAdmin
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .in("user_id", Array.from(userIds))
    .or(`shop_id.is.null,shop_id.eq.${shopId}`);
  if (erroInscricoes) {
    logger.error("[push] falha ao ler inscrições da loja", {
      motivo: "push_shop_subs_read_failed",
      erro: erroInscricoes.message,
    });
    return { ok: false, motivo: "falha_leitura", sent: 0, failed: 0, repetivel: true };
  }
  if (!subs || subs.length === 0) {
    logger.warn("[push] ninguém da loja tem notificações ativas");
    return { ok: false, motivo: "sem_destinatarios", sent: 0, failed: 0, repetivel: false };
  }
  let result: Awaited<ReturnType<typeof sendPushBatch>>;
  try {
    result = await sendPushBatch(subs as PushSubscriptionRow[], payload);
  } catch (err) {
    // erro no meio do lote: não dá para saber quem recebeu, então não repete
    logger.error("[push] envio para a loja interrompido", err);
    return { ok: false, motivo: "falha_envio", sent: 0, failed: subs.length, repetivel: false };
  }
  let limpou = true;
  if (result.removed.length > 0) {
    try {
      const limpeza = await supabaseAdmin
        .from("push_subscriptions")
        .delete()
        .in("id", result.removed);
      limpou = !limpeza.error;
    } catch {
      limpou = false;
    }
    if (!limpou) {
      // a vencida que ficou no banco é tentada (e removida) no próximo envio
      logger.error(
        "[push] falha ao limpar inscrições vencidas da loja",
        new Error("push_shop_cleanup_failed"),
      );
    }
  }
  // aparelho com inscrição vencida (404/410) também ficou sem o aviso: conta
  // como não entregue (a linha já foi limpa acima)
  const naoEntregues = result.failed + result.removed.length;
  // ninguém recebeu: não é sucesso. Só vale repetir se houve falha passageira
  // (as vencidas já saíram; repetir não as alcançaria)
  if (result.sent === 0) {
    logger.error("[push] nenhum aparelho da loja recebeu", new Error("push_shop_send_failed"));
    return {
      ok: false,
      motivo: "falha_envio",
      sent: 0,
      failed: naoEntregues,
      repetivel: result.failed > 0,
    };
  }
  // parte recebeu e parte não: não é sucesso completo. Fica explícito, com as
  // contagens; quem chamar NÃO deve repetir o envio inteiro (duplicaria o aviso
  // em quem já recebeu)
  if (naoEntregues > 0) {
    logger.error(
      `[push] envio para a loja não chegou a ${naoEntregues} de ${result.sent + naoEntregues} aparelho(s)`,
      new Error("push_shop_partial_delivery"),
    );
    return {
      ok: false,
      motivo: "entrega_parcial",
      sent: result.sent,
      failed: naoEntregues,
      repetivel: false,
    };
  }
  // todos os aparelhos receberam
  return { ok: true, sent: result.sent, failed: 0 };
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
