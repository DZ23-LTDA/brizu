/**
 * Conta à pessoa o que a plataforma fez com o pedido de correção dela (migração 20261124003740), pelo WhatsApp da plataforma.
 * O banco decide quando (das 9h às 21h no fuso do estabelecimento) e entrega um aviso por vez, já marcado como falho: só a
 * entrega o muda para enviado. Sem a instância, o aviso fica falho e a plataforma vê que não foi possível avisar.
 */
import { correcaoFeita, correcaoSegueAberta } from "@/lib/atendimento/mensagens-whatsapp";
import { pareceInstanciaDeLoja } from "@/lib/atendimento/nome-de-instancia-de-loja";
import { paraEnvioWhatsApp } from "@/lib/comum/phone";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { origemDoSite } from "@/lib/config/publico";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { camposEmTexto, type CampoDaCorrecao } from "@/lib/lgpd/correcao";

type Rpc = (
  fn: string,
  args?: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;

type Aviso = {
  id: string;
  fone: string | null;
  aviso: "corrigido" | "aberto";
  campos: CampoDaCorrecao[] | null;
  loja: string;
  slug: string;
};

export type ResultadoDosAvisosDeCorrecao = { enviados: number; sem_envio: number; falhou: boolean };

/** Avisos por rodada: a rotina volta em 10 minutos. */
const POR_RODADA = 20;

export function textoDoAvisoDeCorrecao(
  a: Pick<Aviso, "aviso" | "campos" | "loja" | "slug">,
): string {
  if (a.aviso === "aberto")
    return correcaoSegueAberta(
      `${origemDoSite()}/lgpd?loja=${encodeURIComponent(a.slug)}#apagar-meus-dados`,
    );
  return correcaoFeita(camposEmTexto(a.campos ?? []).toLocaleLowerCase("pt-BR"), a.loja);
}

async function enviar(a: Aviso): Promise<boolean> {
  const instancia = lerAmbiente("OTP_WA_INSTANCE");
  const fone = a.fone ? paraEnvioWhatsApp(a.fone) : null;
  // pela instância de um estabelecimento, a equipe leria a mensagem
  if (!instancia || pareceInstanciaDeLoja(instancia)) {
    logger.error("[lgpd-correcao] sem a instância da plataforma para avisar");
    return false;
  }
  if (!fone) return false;
  try {
    const { sendText } = await import("@/lib/atendimento/evolution.server");
    await sendText(instancia, fone, textoDoAvisoDeCorrecao(a));
    return true;
  } catch {
    logger.warn("[lgpd-correcao] aviso não saiu");
    return false;
  }
}

export async function enviarAvisosDeCorrecao(
  rpc: Rpc,
  limite = POR_RODADA,
): Promise<ResultadoDosAvisosDeCorrecao> {
  const r: ResultadoDosAvisosDeCorrecao = { enviados: 0, sem_envio: 0, falhou: false };
  try {
    for (let i = 0; i < limite; i++) {
      const { data, error } = await rpc("lgpd_reservar_aviso_de_correcao");
      if (error || !Array.isArray(data)) throw new Error("reserva_falhou");
      const aviso = data[0] as Aviso | undefined;
      if (!aviso) break;
      if (!(await enviar(aviso))) {
        r.sem_envio++;
        continue;
      }
      const registro = await rpc("lgpd_aviso_de_correcao_entregue", { _pedido_id: aviso.id });
      if (registro.error) {
        r.falhou = true;
        logger.error("[lgpd-correcao] envio não registrado");
        continue;
      }
      r.enviados++;
    }
  } catch (e) {
    r.falhou = true;
    logger.error("[lgpd-correcao] rodada interrompida", { erro: resumoDoErro(e) });
  }
  return r;
}
