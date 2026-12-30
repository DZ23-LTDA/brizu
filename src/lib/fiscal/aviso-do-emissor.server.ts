/**
 * O aviso que o emissor manda quando a nota muda: cadastra o endereço lá, confere a assinatura do que chega e adianta a
 * conferência das notas daquele estabelecimento.
 */
import { randomUUID } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { origemDoSite } from "@/lib/config/publico";
import { abrirChave, fecharChave } from "@/lib/fiscal/cofre-do-emissor.server";
import { campo, jsonDoMotor, pedirAoMotor } from "@/lib/fiscal/motor-brizu.server";
import { lerCorpoAte } from "@/lib/infra/corpo-limitado";
import { logger } from "@/lib/infra/logger";
import { conferirAssinaturaStandardWebhooks } from "@/lib/seguranca/assinatura.server";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const CORPO_MAX = 64 * 1024;

/** O segredo do aviso no cofre: outro "ambiente", para nunca abrir como se fosse a chave. */
export const enderecoDoAviso = (loja: string, emissor: string, ambiente: string) => ({
  loja,
  emissor,
  ambiente: `aviso:${ambiente}`,
});

const CAMINHO_DO_AVISO = "/api/public/nota-avisada/";

/**
 * Cadastra no emissor o endereço que recebe o aviso e guarda o segredo que ele devolve. Se lá já houver o endereço de
 * outro sistema, não mexe. Falhar não atrapalha: a rotina pergunta de qualquer jeito, só que no ritmo dela.
 */
export async function cadastrarAvisoNoEmissor(p: {
  origem: string;
  chave: string;
  loja: string;
  quem: string;
  emissor: string;
  ambiente: string;
  versao: string;
}): Promise<void> {
  const base = `${origemDoSite()}${CAMINHO_DO_AVISO}`;
  const atual = await pedirAoMotor(p.origem, p.chave, "/v1/me/webhook");
  if (atual?.status !== 200) return;
  const url = campo(jsonDoMotor(atual), "url");
  if (url !== null && !(typeof url === "string" && url.startsWith(base))) return;

  const referencia = randomUUID();
  const r = await pedirAoMotor(p.origem, p.chave, "/v1/me/webhook", {
    corpo: { url: `${base}${referencia}`, rotacionar_segredo: true },
  });
  const segredo = r?.status === 200 ? campo(jsonDoMotor(r), "segredo") : null;
  if (typeof segredo !== "string" || !segredo) {
    logger.warn("[nota-fiscal] aviso não cadastrado no emissor", { status: r?.status ?? null });
    return;
  }
  const { error } = await supabaseAdmin.rpc("brizu_emissor_aviso_gravar", {
    _shop_id: p.loja,
    _quem: p.quem,
    _versao: p.versao,
    _referencia: referencia,
    _segredo_cifrado: await fecharChave(
      enderecoDoAviso(p.loja, p.emissor, p.ambiente),
      // o motor devolve o segredo cru e assina com os bytes dele; o padrão guarda "whsec_" + base64
      segredo.startsWith("whsec_") ? segredo : `whsec_${Buffer.from(segredo).toString("base64")}`,
    ),
  });
  if (error) logger.warn("[nota-fiscal] segredo do aviso não gravado", { codigo: error.code });
}

export async function receberAvisoDaNota(request: Request, referencia: string): Promise<Response> {
  // a mesma resposta para endereço desconhecido e assinatura errada: não diz se o endereço existe
  const naoAceito = () => new Response(null, { status: 401 });
  if (!UUID.test(referencia)) return naoAceito();
  // grande demais ou ilegível: nenhum aviso de verdade é assim
  const corpo = await lerCorpoAte(request, CORPO_MAX).catch(() => null);
  if (corpo === null) return new Response(null, { status: 413 });

  const { data, error } = await supabaseAdmin.rpc("brizu_emissor_aviso_segredo", {
    _referencia: referencia,
  });
  if (error) {
    logger.error("[nota-fiscal] segredo do aviso não lido", { codigo: error.code });
    return new Response(null, { status: 503 });
  }
  const a = data?.[0];
  const segredo =
    a && (await abrirChave(enderecoDoAviso(a.shop_id, a.emissor, a.ambiente), a.segredo_cifrado));
  const conferida = conferirAssinaturaStandardWebhooks(
    corpo,
    {
      id: request.headers.get("webhook-id"),
      timestamp: request.headers.get("webhook-timestamp"),
      assinatura: request.headers.get("webhook-signature"),
    },
    segredo || undefined,
  );
  if (!a || conferida !== "ok") return naoAceito();

  const { error: erro } = await supabaseAdmin.rpc("brizu_notas_conferir_ja", {
    _shop_id: a.shop_id,
  });
  if (erro) {
    logger.error("[nota-fiscal] aviso não aplicado", { codigo: erro.code });
    return new Response(null, { status: 503 });
  }
  return new Response(null, { status: 204 });
}
