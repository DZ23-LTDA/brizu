/**
 * Comprovante por e-mail (R62, migração 20261124003273). O banco enfileira o pagamento confirmado e o estorno
 * confirmado; esta rotina envia. A mensagem é montada uma vez e gravada antes de chamar o provedor: resposta
 * incerta repete o MESMO corpo com a mesma Idempotency-Key, dentro do prazo em que o Resend não duplica.
 * É mensagem da transação: não leva descadastro nem oferta, e a saída dos lembretes não a bloqueia.
 * Nenhum dado pessoal vai para o log.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { esc, umaLinha, curto, semLink } from "@/lib/avisos/email-de-lembrete";
import { remetenteDaLoja } from "@/lib/avisos/email-de-lembrete.server";
import {
  lerComprovanteDoBanco,
  textoDoComprovante,
  type Comprovante,
} from "@/lib/cliente/comprovante-conteudo";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { sendEmail } from "@/lib/email/send.server";
import { logger } from "@/lib/infra/logger";

const POR_VEZ = 10;
/** Teto da rodada: o que sobrar volta quando a reserva vencer (a rota não pode morrer no meio). */
const TEMPO_DA_RODADA_MS = 20_000;

type Mensagem = { to: string; from: string; subject: string; html: string; text: string };
type Item = {
  id: string;
  atualizado: boolean;
  mensagem: Mensagem | null;
  destino: string | null;
  comprovante: unknown;
};

export function montarEmailDoComprovante(c: Comprovante, atualizado: boolean) {
  // nomes vêm de cadastro livre: uma linha, sem link clicável
  const limpo = (v: string) => semLink(curto(umaLinha(v), 80));
  const seguro: Comprovante = {
    ...c,
    estabelecimento: limpo(c.estabelecimento),
    razaoSocial: c.razaoSocial ? limpo(c.razaoSocial) : null,
    servico: c.servico ? limpo(c.servico) : null,
  };
  const text = textoDoComprovante([seguro]);
  return {
    subject: `${atualizado ? "Comprovante atualizado" : "Comprovante"} ${seguro.numero} - ${seguro.estabelecimento}`,
    text,
    html: `<div style="font-family:sans-serif;font-size:14px;line-height:1.5">${text
      .split("\n")
      .map((l) => (l ? `<div>${esc(l)}</div>` : "<br>"))
      .join("")}</div>`,
  };
}

async function registrar(
  id: string,
  resultado: "tentando" | "enviado" | "desistido",
  extra: { mensagem?: Mensagem; motivo?: string } = {},
): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("brizu_registrar_envio_do_comprovante", {
    _id: id,
    _resultado: resultado,
    _mensagem: extra.mensagem,
    _motivo: extra.motivo,
  });
  if (error) throw new Error("receipt_email_record_failed");
  return data === true;
}

/** Quem pode tentar de novo: configuração, limite, pedido em andamento, erro do provedor ou rede. */
const repete = (status: number | undefined) =>
  status === undefined || status >= 500 || [401, 403, 409, 429].includes(status);

async function enviarUm(item: Item): Promise<"enviado" | "desistido" | "depois"> {
  let mensagem = item.mensagem;
  if (!mensagem) {
    const c = lerComprovanteDoBanco(item.comprovante);
    if (!item.destino || !c) {
      await registrar(item.id, "desistido", {
        motivo: c ? "sem_destinatario" : "sem_comprovante",
      });
      return "desistido";
    }
    const from = remetenteDaLoja(c.estabelecimento, lerAmbiente("EMAIL_FROM"));
    if (!from) {
      logger.warn("[comprovante-email] EMAIL_FROM ausente ou inválido: nada enviado");
      return "depois";
    }
    mensagem = { to: item.destino, from, ...montarEmailDoComprovante(c, item.atualizado) };
  }
  if (!(await registrar(item.id, "tentando", { mensagem }))) return "desistido";
  const r = await sendEmail({
    ...mensagem,
    semResposta: true,
    chaveDeIdempotencia: `comprovante/${item.id}`,
    tags: [{ name: "tipo", value: "comprovante" }],
  });
  if (r.ok) {
    await registrar(item.id, "enviado");
    return "enviado";
  }
  if (r.semEnvio || repete(r.status)) return "depois";
  await registrar(item.id, "desistido", { motivo: `recusado_${r.status}` });
  return "desistido";
}

export async function enviarComprovantesPendentes() {
  const { data, error } = await supabaseAdmin.rpc("brizu_comprovantes_a_enviar", {
    _limite: POR_VEZ,
  });
  if (error || !Array.isArray(data)) throw new Error("receipt_email_queue_read_failed");
  const resumo = { enviados: 0, desistidos: 0, depois: 0 };
  const limite = Date.now() + TEMPO_DA_RODADA_MS;
  for (const item of data as unknown as Item[]) {
    if (Date.now() >= limite) {
      resumo.depois++;
      continue;
    }
    try {
      const r = await enviarUm(item);
      if (r === "enviado") resumo.enviados++;
      else if (r === "desistido") resumo.desistidos++;
      else resumo.depois++;
    } catch (erro) {
      // um item com problema não segura os outros; volta quando a reserva vencer
      logger.error("[comprovante-email] item falhou", { erro: (erro as Error).message });
      resumo.depois++;
    }
  }
  return resumo;
}
