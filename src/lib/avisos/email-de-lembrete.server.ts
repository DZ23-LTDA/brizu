/**
 * Envio do e-mail de lembrete (R62, F2 da 3275). Só monta e entrega: QUEM recebe, em que ordem e com que
 * escolha do cliente é da cascata (F4), que lê brizu_aviso_do_cliente e relê imediatamente antes de chamar
 * esta função. Aqui entram o remetente com o nome do estabelecimento, os links absolutos e os cabeçalhos de
 * saída em um toque (RFC 8058): List-Unsubscribe e List-Unsubscribe-Post apontam para a MESMA página de
 * saída, que aceita o POST do botão do e-mail e o da própria página.
 */
import { origemDoSite } from "@/lib/config/publico";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { sendEmail } from "@/lib/email/send.server";
import { criarLinkDoHorario } from "@/lib/link-do-horario.server";
import { logger } from "@/lib/infra/logger";
import {
  curto,
  montarEmailDeLembrete,
  umaLinha,
  type DadosDoLembrete,
} from "@/lib/avisos/email-de-lembrete";

/**
 * O endereço puro de um "Nome <endereco>" ou de um endereço solto; null quando EMAIL_FROM falta ou não é
 * um endereço (o lembrete então NÃO sai: nunca por um domínio alheio).
 */
export function enderecoDoRemetente(de: string | undefined): string | null {
  const bruto = (de ?? "").trim();
  const dentro = /<([^<>\s]+@[^<>\s]+)>/.exec(bruto);
  if (dentro) return dentro[1]!;
  return /^[^<>\s"]+@[^<>\s"]+$/.test(bruto) ? bruto : null;
}

/** "<Estabelecimento> via Brizu <endereço>": o nome sai de cadastro livre, então só texto simples e curto. */
export function remetenteDaLoja(estabelecimento: string, de: string | undefined): string | null {
  const endereco = enderecoDoRemetente(de);
  if (!endereco) return null;
  const nome = curto(
    umaLinha(estabelecimento)
      .replace(/["<>@\\,;:()[\]]/g, "")
      .replace(/\.(?=\S)/g, ". ")
      .trim(),
    60,
  );
  return nome ? `${nome} via Brizu <${endereco}>` : `Brizu <${endereco}>`;
}

export function urlDeSaida(token: string): string {
  return `${origemDoSite()}/lembretes/sair/${encodeURIComponent(token)}`;
}

export type EntradaDoEmailDeLembrete = Omit<DadosDoLembrete, "linkSair" | "linkGerir"> & {
  /** o e-mail de brizu_aviso_do_atendimento (nunca o digitado pela equipe) */
  para: string;
  /** o token de brizu_link_de_saida_do_atendimento (do MESMO destinatário) */
  token: string;
  /** quem recebe tem conta (/app serve); sem conta, vai o link seguro do horário */
  temConta: boolean;
  appointmentId: string;
};

export async function enviarEmailDeLembrete(
  entrada: EntradaDoEmailDeLembrete,
): Promise<{ ok: boolean; id?: string; error?: string; status?: number; semEnvio?: boolean }> {
  const { para, token, temConta, appointmentId, ...dados } = entrada;
  const remetente = remetenteDaLoja(dados.estabelecimento, lerAmbiente("EMAIL_FROM"));
  if (!remetente) {
    logger.warn("[lembrete por e-mail] EMAIL_FROM ausente ou inválido: e-mail não enviado");
    return { ok: false, error: "EMAIL_FROM não configurado", semEnvio: true };
  }
  const origem = origemDoSite();
  const linkGerir = temConta ? `${origem}/app` : await criarLinkDoHorario(appointmentId, origem);
  const linkSair = urlDeSaida(token);
  const email = montarEmailDeLembrete({ ...dados, linkSair, linkGerir });
  return sendEmail({
    to: para,
    subject: email.subject,
    html: email.html,
    text: email.text,
    from: remetente,
    semResposta: true,
    headers: {
      "List-Unsubscribe": `<${linkSair}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
    tags: [{ name: "tipo", value: "lembrete_de_agendamento" }],
  });
}
