/**
 * E-mails e códigos do segundo fator (20261124003414 e 20261124003415). O banco guarda só resumos feitos com o segredo do
 * servidor; o código em si existe no e-mail, ou na tela uma única vez.
 */
import { novoCodigo, resumoDoCodigo } from "@/lib/conta/codigo-com-segredo.server";
import { configuracaoPasskey } from "@/lib/conta/passkeys-config";
import { ambienteDoProcesso } from "@/lib/config/ambiente.server";
import { blocoDeLink, layoutDoEmail, linhaDeLinkEmTexto } from "@/lib/email/layout";
import { sendEmail } from "@/lib/email/send.server";
import { logger } from "@/lib/infra/logger";

/** Sem 0, O, 1, I e L: a pessoa copia do papel. */
const LETRAS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const TAMANHO = 12;
export const QUANTOS_CODIGOS = 10;

/** Doze letras em três grupos: "K7QF-9M2X-RT4H". */
export function novoCodigoDeRecuperacao(): string {
  let codigo = "";
  while (codigo.length < TAMANHO) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    // descarta a sobra: senão as primeiras letras sairiam mais que as outras
    if (byte! < 256 - (256 % LETRAS.length)) codigo += LETRAS[byte! % LETRAS.length];
  }
  return codigo.match(/.{4}/g)!.join("-");
}

/** O que a pessoa digitou, sem traço, espaço nem diferença de maiúscula; nulo se não tem a forma de um código. */
export function limparCodigoDeRecuperacao(digitado: string): string | null {
  const limpo = digitado.toUpperCase().replace(/[^0-9A-Z]/g, "");
  return limpo.length === TAMANHO ? limpo : null;
}

export async function resumoDeRecuperacao(codigo: string, userId: string): Promise<string> {
  return resumoDoCodigo(limparCodigoDeRecuperacao(codigo) ?? "", `recuperacao:${userId}`);
}

export async function resumoDoSegundoFator(codigo: string, sessao: string): Promise<string> {
  return resumoDoCodigo(codigo, `segundo-fator:${sessao}`);
}

export async function gerarCodigosDeRecuperacao(userId: string) {
  const codigos = new Set<string>();
  while (codigos.size < QUANTOS_CODIGOS) codigos.add(novoCodigoDeRecuperacao());
  const resumos: string[] = [];
  for (const codigo of codigos) resumos.push(await resumoDeRecuperacao(codigo, userId));
  return { codigos: [...codigos], resumos };
}

export function montarEmailDoSegundoFator(codigo: string) {
  const titulo = "Seu código do Brizu";
  const cuidado =
    "Ele vale por 10 minutos. Se você não está entrando agora, alguém sabe a sua senha: troque-a. Não passe o código a ninguém.";
  return {
    // o código não vai no assunto: ele aparece na tela bloqueada
    subject: titulo,
    html: layoutDoEmail({
      titulo,
      corpo: `<p>Use este código para confirmar que é você:</p>
    <p style="font-size:28px;font-weight:700;letter-spacing:4px;margin:16px 0;">${codigo}</p>
    <p>${cuidado}</p>`,
    }),
    text: [titulo, `Use este código para confirmar que é você: ${codigo}`, cuidado].join("\n\n"),
  };
}

export async function enviarCodigoDoSegundoFator(para: string, codigo: string): Promise<boolean> {
  return (await sendEmail({ to: para, ...montarEmailDoSegundoFator(codigo) })).ok;
}

export { novoCodigo };

const AVISOS = {
  codigos_gerados: {
    titulo: "Códigos de recuperação novos na sua conta",
    texto:
      "Foram gerados dez códigos de recuperação novos na sua conta do Brizu. Os anteriores pararam de valer.",
  },
  codigo_usado: {
    titulo: "Um código de recuperação foi usado na sua conta",
    texto:
      "Alguém entrou na sua conta do Brizu com um código de recuperação no lugar do segundo fator.",
  },
  fator_desligado: {
    titulo: "O segundo fator da sua conta foi desligado",
    texto:
      "O segundo fator da sua conta do Brizu foi desligado. Agora ela abre só com a senha ou com uma chave de acesso.",
  },
  fator_ligado: {
    titulo: "O segundo fator da sua conta foi ligado",
    texto: "A sua conta do Brizu agora pede um segundo fator em toda entrada.",
  },
} as const;
export type AvisoDoSegundoFator = keyof typeof AVISOS;

export function montarAvisoDoSegundoFator(aviso: AvisoDoSegundoFator, origem: string) {
  const { titulo, texto } = AVISOS[aviso];
  const trocar = `${origem}/reset-password`;
  const naoFui = "Se não foi você, troque a senha agora: isso tira os outros aparelhos da conta.";
  return {
    subject: titulo,
    html: layoutDoEmail({
      titulo,
      corpo: `<p>${texto}</p>
    <p>Se foi você, não precisa fazer nada.</p>
    <p>${naoFui}</p>
    ${blocoDeLink(trocar, "Trocar a senha")}`,
    }),
    text: [
      titulo,
      texto,
      "Se foi você, não precisa fazer nada.",
      naoFui,
      linhaDeLinkEmTexto(trocar, "Trocar a senha"),
    ].join("\n\n"),
  };
}

/** Quanto a resposta espera pelo aviso: um provedor lento não pode parecer que a mudança falhou. */
const PRAZO_DO_AVISO_MS = 3000;

/** Avisa a dona da conta. A mudança já aconteceu: falha no envio fica no log. */
export async function avisarSegundoFator(userId: string, aviso: AvisoDoSegundoFator) {
  let prazo: ReturnType<typeof setTimeout> | undefined;
  const enviar = async () => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data } = await supabaseAdmin.auth.admin.getUserById(userId);
    const para = data?.user?.email;
    if (!para) return;
    const { origem } = configuracaoPasskey(ambienteDoProcesso());
    const r = await sendEmail({ to: para, ...montarAvisoDoSegundoFator(aviso, origem) });
    if (!r.ok) logger.warn("[segundo-fator] aviso não enviado", { aviso, motivo: r.error });
  };
  try {
    await Promise.race([
      enviar(),
      new Promise((pronto) => {
        prazo = setTimeout(() => pronto(undefined), PRAZO_DO_AVISO_MS);
      }),
    ]);
  } catch {
    logger.warn("[segundo-fator] aviso não enviado", { aviso });
  } finally {
    clearTimeout(prazo);
  }
}
