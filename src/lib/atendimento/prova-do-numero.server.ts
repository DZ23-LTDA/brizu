import { createHash } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { temCodigoDeProva } from "@/lib/atendimento/prova-do-numero";
import { checkRateLimit } from "@/lib/infra/rate-limit.server";
import { logger } from "@/lib/infra/logger";

const VALE_POR_MS = 60_000;
/** Quem está marcando não espera mais que isto pela conexão do estabelecimento. */
const ESPERA_MAXIMA_MS = 4_000;
const CODIGOS_POR_HORA = 10;

/** O número conectado; null = desconectado; undefined = não deu para saber. */
async function numeroNoAr(shopId: string): Promise<string | null | undefined> {
  const { data: loja, error } = await supabaseAdmin
    .from("shops")
    .select("active_whatsapp_provider")
    .eq("id", shopId)
    .maybeSingle();
  if (error || !loja) return undefined;
  if (loja.active_whatsapp_provider === "meta") {
    const { data: meta, error: semMeta } = await supabaseAdmin
      .from("integration_providers")
      .select("config, enabled, phone_ownership_verified_at")
      .eq("shop_id", shopId)
      .eq("provider", "cloud_api")
      .eq("kind", "whatsapp")
      .maybeSingle();
    if (semMeta) return undefined;
    const config = meta?.config as { display_phone_number?: unknown } | null | undefined;
    const numero = String(config?.display_phone_number ?? "").replace(/\D/g, "");
    return meta?.enabled && meta.phone_ownership_verified_at && /^\d{8,15}$/.test(numero)
      ? numero
      : null;
  }
  const { numeroConectadoDaLoja } = await import("@/lib/atendimento/evolution.server");
  return numeroConectadoDaLoja(shopId);
}

/**
 * Olha a conexão ao vivo e conta ao banco, que suspende ou retoma a exigência. Sem resposta, fica o último estado conhecido:
 * uma falha do provedor não libera quem não confirmou.
 */
export async function conferirConexaoDaProva(shopId: string, agora = false): Promise<void> {
  const conferir = async () => {
    const { data: vista, error } = await supabaseAdmin.rpc("brizu_conexao_da_prova", {
      _shop_id: shopId,
    });
    if (error) throw new Error(`conexao_da_prova: ${error.code}`);
    // o estabelecimento não pede a confirmação
    if (vista === null) return;
    if (!agora && Date.now() - Date.parse(vista) < VALE_POR_MS) return;
    const numero = await numeroNoAr(shopId);
    if (numero === undefined) return;
    const gravou = await supabaseAdmin.rpc("brizu_gravar_conexao_da_prova", {
      _shop_id: shopId,
      _numero: numero,
    });
    if (gravou.error) throw new Error(`gravar_conexao_da_prova: ${gravou.error.code}`);
  };
  let relogio: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<void>((pronto) => {
    relogio = setTimeout(pronto, ESPERA_MAXIMA_MS);
  });
  const consulta = conferir().catch((e) =>
    logger.error("[prova-do-numero] conexão não conferida", e, { shopId }),
  );
  await Promise.race([consulta, limite]);
  clearTimeout(relogio);
}

/** Este navegador volta com uma confirmação deste estabelecimento, ainda por usar? Na dúvida, não. */
export async function provaConfirmada(
  prova: { pedido: string; segredo: string },
  shopId: string,
): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("brizu_situacao_da_prova", {
    _pedido: prova.pedido,
    _segredo: prova.segredo,
    _shop_id: shopId,
  });
  if (error) logger.error("[prova-do-numero] situação não lida", { code: error.code });
  return !error && data === "confirmada";
}

/**
 * A mensagem é a confirmação pedida pela página? Então ela não chama a Sofia nem a equipe. `telefone` null = o WhatsApp não
 * informou o número de quem mandou. Mais de 10 códigos por hora do mesmo número: segue como mensagem comum.
 */
export async function receberProvaDoNumero(
  shopId: string,
  texto: string | null | undefined,
  telefone: string | null,
): Promise<boolean> {
  if (!texto || !temCodigoDeProva(texto)) return false;
  if (telefone) {
    const quem = createHash("sha256").update(`${shopId}:${telefone}`).digest("hex");
    const limite = await checkRateLimit(`prova-do-numero:${quem}`, CODIGOS_POR_HORA, 3600);
    if (!limite.allowed) return false;
  }
  const { data, error } = await supabaseAdmin.rpc("brizu_receber_prova_do_numero", {
    _shop_id: shopId,
    _texto: texto,
    _telefone: telefone,
  });
  // o webhook responde erro e a mensagem é entregue de novo: a pessoa está esperando na página
  if (error) throw new Error(`receber_prova_do_numero: ${error.code}`);
  if (data) logger.info("[prova-do-numero] mensagem recebida", { shopId, resultado: data });
  return data !== null;
}
