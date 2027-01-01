/**
 * E-mails da nota fiscal à dona do estabelecimento.
 *
 * A cada mudança na chave do emissor, também quando foi ela: se a conta dela foi tomada, é por aqui que ela fica
 * sabendo. Leva quem mexeu e o final da chave, nunca a chave. Falhar não desfaz a mudança, que já está no histórico da
 * tela; quem chama avisa que o e-mail não saiu.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { origemDoSite } from "@/lib/config/publico";
import { sendEmail } from "@/lib/email/send.server";
import { renderTemplate } from "@/lib/email/templates";
import { NOME_DO_EMISSOR } from "@/lib/fiscal/emissor";
import { logger } from "@/lib/infra/logger";
import { linkParaATelaDaLoja } from "@/lib/loja/link-para-a-tela";

const FEITO = { gravou: "foi cadastrada ou trocada", removeu: "foi removida" } as const;

type Email = { assunto: string; tipo: string; mensagem: string };

async function escreverParaDona(
  loja: string,
  montar: (shop: { name: string; owner_id: string }) => Email | Promise<Email>,
): Promise<boolean> {
  try {
    const { data: shop } = await supabaseAdmin
      .from("shops")
      .select("name, owner_id")
      .eq("id", loja)
      .maybeSingle();
    if (!shop) return false;
    const { data } = await supabaseAdmin.auth.admin.getUserById(shop.owner_id);
    const email = data?.user?.email;
    // quem entrou só pelo telefone tem um endereço interno, sem caixa
    if (!email || email.endsWith("@dz23.local")) return false;
    const { assunto, tipo, mensagem } = await montar(shop);
    const { html, text } = renderTemplate("notification", { message: mensagem });
    const envio = await sendEmail({
      to: email,
      subject: assunto,
      html,
      text,
      tags: [{ name: "tipo", value: tipo }],
    });
    if (!envio.ok) logger.warn("[nota-fiscal] e-mail à dona não saiu", { shop_id: loja });
    return envio.ok;
  } catch {
    logger.warn("[nota-fiscal] e-mail à dona não saiu", { shop_id: loja });
    return false;
  }
}

export function avisarDonaDaChave(
  loja: string,
  quem: string,
  oQue: keyof typeof FEITO,
): Promise<boolean> {
  return escreverParaDona(loja, async (shop) => {
    const { data: perfil } = await supabaseAdmin
      .from("profiles")
      .select("full_name")
      .eq("id", quem)
      .maybeSingle();
    const autor =
      quem === shop.owner_id ? "pela sua conta" : `por ${perfil?.full_name || "alguém da equipe"}`;
    return {
      assunto: "A chave da sua nota fiscal mudou",
      tipo: "chave_do_emissor",
      mensagem: `A chave do ${NOME_DO_EMISSOR} de ${shop.name} ${FEITO[oQue]} ${autor}. Se você não reconhece esta mudança, troque sua senha e confira quem tem acesso à equipe: ${origemDoSite()}${linkParaATelaDaLoja(loja, "acessos")}`,
    };
  });
}

const PARADO = {
  nota: {
    assunto: "Uma nota fiscal está sem resposta há mais de um dia",
    tipo: "nota_presa",
    mensagem: (loja: string) =>
      `Uma nota fiscal de ${loja} foi enviada ao emissor e ainda não sabemos se ela saiu. Não emita outra para a mesma comanda. Confira no emissor ou com o seu contador. O Brizu continua perguntando.`,
  },
  cancelamento: {
    assunto: "Não sabemos se a sua nota fiscal foi cancelada",
    tipo: "cancelamento_sem_definicao",
    mensagem: (loja: string) =>
      `Você pediu para cancelar uma nota fiscal de ${loja}, e em um dia não conseguimos confirmar com o emissor. Confira direto no emissor se ela foi cancelada. Depois, abra a comanda no Brizu e toque em Conferir de novo.`,
  },
} as const;

/** Nota, ou cancelamento, há mais de um dia sem resposta certa. Sem dado do cliente: diz só onde olhar. */
export function avisarDonaDoParado(loja: string, oQue: keyof typeof PARADO): Promise<boolean> {
  const { mensagem, ...resto } = PARADO[oQue];
  return escreverParaDona(loja, (shop) => ({ ...resto, mensagem: mensagem(shop.name) }));
}
