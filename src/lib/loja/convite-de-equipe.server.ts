/**
 * Convite de equipe (20261124003370), o mesmo caminho para a tela Acessos e para a ficha do profissional: grava o
 * convite, manda o e-mail com o link e não diz a ninguém se o endereço tem conta no Brizu. Nenhuma conta é criada
 * nem alterada aqui; a pessoa entra na equipe quando aceita, com a conta dela.
 *
 * Reenviar não perde o convite que a pessoa já tem: ele só deixa de valer quando o provedor aceita o e-mail do novo
 * (20261124003375).
 */
import { AVISO_CONTA_SO_LEITURA } from "@/lib/comum/mensagem-de-erro";
import type { Database } from "@/integrations/supabase/types";
import { origemDoSite } from "@/lib/config/publico";
import { blocoDeLink, escapeHtml, layoutDoEmail, linhaDeLinkEmTexto } from "@/lib/email/layout";
import { sendEmail } from "@/lib/email/send.server";
import { logger } from "@/lib/infra/logger";
import {
  devolverVezDoEndereco,
  exigirLimiteDeConvites,
} from "@/lib/loja/limite-de-convites.server";
import { sha256Hex, tokenAleatorioHex } from "@/lib/seguranca/hash-de-token";

const VALIDADE_DIAS = 7;

type Papel = Exclude<Database["public"]["Enums"]["member_role"], "owner">;

type PedidoDeConvite = {
  shopId: string;
  email: string;
  papel: Papel;
  /** convite para ligar a conta a esta ficha; ausente = convite da tela Acessos */
  professionalId?: string;
  ator: string;
};

type RespostaDaEmissao =
  | { situacao: "emitido"; convite_id: string }
  | { situacao: "ja_e_da_equipe"; papel: string }
  | {
      situacao:
        | "propria_conta"
        | "ficha_indisponivel"
        | "conta_em_outra_ficha"
        | "estabelecimento_suspenso";
    };

/** Assunto, texto e HTML do convite (puro: testado sem envio). */
export function montarConviteDeEquipe(nomeDaEmpresa: string | null, link: string) {
  // vai também para o assunto: uma linha só, e curta
  const empresa = nomeDaEmpresa?.replace(/\s+/g, " ").trim().slice(0, 80) || "uma empresa";
  const titulo = "Você recebeu um convite";
  const pedido = "no Brizu. Você só entra na equipe se aceitar.";
  const comoEntrar = `Entre, ou crie sua conta, com este mesmo e-mail. O convite vale por ${VALIDADE_DIAS} dias.`;
  const ignorar = "Se você não conhece a empresa, ignore este e-mail: nada muda na sua conta.";
  return {
    assunto: `Convite para a equipe de ${empresa}`,
    texto: [
      titulo,
      `Convidaram você para a equipe de ${empresa} ${pedido}`,
      comoEntrar,
      linhaDeLinkEmTexto(link, "Ver o convite"),
      ignorar,
    ].join("\n\n"),
    html: layoutDoEmail({
      titulo,
      corpo: `<p>Convidaram você para a equipe de <strong>${escapeHtml(empresa)}</strong> ${pedido}</p>
    <p>${comoEntrar}</p>
    ${blocoDeLink(link, "Ver o convite")}
    <p>${ignorar}</p>`,
    }),
  };
}

/** "email_nao_saiu": o provedor recusou o e-mail, e o convite anterior da mesma pessoa continua valendo. */
type ResultadoDoConvite = RespostaDaEmissao | { situacao: "email_nao_saiu" };

export async function emitirConviteDeEquipe(pedido: PedidoDeConvite): Promise<ResultadoDoConvite> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: loja } = await supabaseAdmin
    .from("shops")
    .select("name, owner_id")
    .eq("id", pedido.shopId)
    .maybeSingle();
  if (!loja) throw new Error("Não foi possível enviar o convite.");
  // a cota é da dona, seja quem for que convida: somar administradores não a multiplica
  await exigirLimiteDeConvites({
    quemConvida: loja.owner_id,
    shopId: pedido.shopId,
    email: pedido.email,
  });
  const token = tokenAleatorioHex();
  const { data, error } = await supabaseAdmin.rpc("brizu_emitir_convite_de_equipe", {
    _shop_id: pedido.shopId,
    _email: pedido.email,
    _papel: pedido.papel,
    _professional_id: (pedido.professionalId ?? null) as string,
    _token_hash: await sha256Hex(token),
    _expira_em: new Date(Date.now() + VALIDADE_DIAS * 86_400_000).toISOString(),
    _ator: pedido.ator,
  });
  if (error?.message.includes("shop_is_read_only")) throw new Error(AVISO_CONTA_SO_LEITURA);
  if (error) {
    logger.error("[convite-de-equipe] emissão falhou", { codigo: error.code });
    throw new Error("Não foi possível enviar o convite.");
  }
  const resposta = data as RespostaDaEmissao;
  if (resposta.situacao !== "emitido") return resposta;

  const mensagem = montarConviteDeEquipe(loja.name, `${origemDoSite()}/empresa/convite/${token}`);
  const envio = await sendEmail({
    to: pedido.email,
    subject: mensagem.assunto,
    text: mensagem.texto,
    html: mensagem.html,
  });
  if (!envio.ok) logger.error("[convite-de-equipe] e-mail não enviado", { motivo: envio.error });
  const { data: temConviteValendo, error: erroAoConcluir } = await supabaseAdmin.rpc(
    "brizu_concluir_envio_do_convite",
    { _convite_id: resposta.convite_id, _enviado: envio.ok },
  );
  // sem concluir, o link novo e o anterior valem os dois; cancelar ou aceitar encerra ambos
  if (erroAoConcluir)
    logger.error("[convite-de-equipe] envio não concluído", { codigo: erroAoConcluir.code });
  if (!envio.ok) await devolverVezDoEndereco(pedido.shopId, pedido.email);
  if (envio.ok && (erroAoConcluir || temConviteValendo)) return resposta;
  if (!envio.ok && temConviteValendo) return { situacao: "email_nao_saiu" };
  // sem convite valendo: o primeiro não saiu, ou tudo foi cancelado ou aceito durante o envio
  throw new Error("Não foi possível enviar o convite.");
}

/** true = cancelado; false = o convite já tinha sido aceito, trocado ou cancelado. */
export async function cancelarConviteDeEquipe(
  shopId: string,
  conviteId: string,
  ator: string,
): Promise<boolean> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.rpc("brizu_cancelar_convite_de_equipe", {
    _shop_id: shopId,
    _convite_id: conviteId,
    _ator: ator,
  });
  if (error) {
    logger.error("[convite-de-equipe] cancelamento falhou", { codigo: error.code });
    throw new Error("Não foi possível cancelar o convite.");
  }
  return data === true;
}
