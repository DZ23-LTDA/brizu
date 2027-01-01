/**
 * Assina e confere o link "Continuar por aqui". Ele prova a caixa para quem o abre: o servidor nunca liga o link ao pedido nem à
 * sessão de quem mandou o e-mail. Vale para um fluxo e um endereço, por 24 horas, uma vez.
 * O segredo é o mesmo dos códigos (OTP_HMAC_SECRET). O link não vai a log, erro nem auditoria.
 */
import { resumoDoCodigo } from "@/lib/conta/codigo-com-segredo.server";
import { type ConteudoDoLink, lerLinkDaCaixa, venceu } from "@/lib/conta/link-da-caixa";
import { logger } from "@/lib/infra/logger";
import { PUBLIC_APP_URL } from "@/lib/infra/public-url";

type Fluxo = "resgate" | "primeiro_email";
const PAGINA: Record<Fluxo, string> = {
  resgate: "/auth/recuperar-conta",
  primeiro_email: "/auth/email-da-conta",
};
const UM_DIA = 86_400;
const usoDoLink = (c: ConteudoDoLink) => `link-da-caixa:${c.id}`;

const assinar = (fluxo: Fluxo, c: ConteudoDoLink) =>
  resumoDoCodigo(JSON.stringify([fluxo, c.email, c.vence, c.id]), "link-da-caixa");

/** O endereço inteiro. O que prova vai depois do #, que o navegador não manda a servidor nenhum. */
export async function criarLinkDaCaixa(fluxo: Fluxo, email: string): Promise<string> {
  const c = { email, vence: Math.floor(Date.now() / 1000) + UM_DIA, id: crypto.randomUUID() };
  const base = Buffer.from(JSON.stringify(c)).toString("base64url");
  return `${PUBLIC_APP_URL}${PAGINA[fluxo]}#${base}.${await assinar(fluxo, c)}`;
}

/** Gasta o link e devolve o endereço provado; null = adulterado, de outro fluxo, vencido ou já usado. */
export async function usarLinkDaCaixa(fluxo: Fluxo, link: string): Promise<string | null> {
  const c = lerLinkDaCaixa(link);
  if (!c || venceu(c)) return null;
  // resumo do resumo: o tempo da resposta não conta quantas letras bateram
  const [veio, certo] = await Promise.all([
    resumoDoCodigo(link.split(".").slice(1).join("."), "comparar"),
    resumoDoCodigo(await assinar(fluxo, c), "comparar"),
  ]);
  if (veio !== certo) return null;
  // o contador soma e responde num comando só: de dois usos ao mesmo tempo, um passa. Ele dura mais que o link
  const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
  return (await checkRateLimit(usoDoLink(c), 1, 2 * UM_DIA)).allowed ? c.email : null;
}

/** O que vinha depois falhou e nada mudou: a pessoa pode tentar de novo com o mesmo link. */
export async function devolverLinkDaCaixa(link: string): Promise<void> {
  const c = lerLinkDaCaixa(link);
  if (c) await devolverTentativa(usoDoLink(c));
}

/** Devolve uma vez ao contador. Sem o banco, ela fica gasta: o erro é para o lado seguro. */
export async function devolverTentativa(chave: string): Promise<void> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { error } = await supabaseAdmin.rpc("brizu_devolver_tentativa", { _chaves: [chave] });
  if (error) logger.error("[link-da-caixa] não devolveu a tentativa", { codigo: error.code });
}
