/**
 * A entrada do suporte na conta de outra pessoa (item 1.165, migração 20261124003453).
 *
 * O servidor gera o link, consome ele mesmo e registra o session_id: o link nunca vai para a tela, e o banco
 * reconhece a sessão em toda chamada. Se o registro não fechar, a sessão obtida é encerrada e nada é entregue.
 */
import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { origemDoSite } from "@/lib/config/publico";
import { gerarLinkDoServidor } from "@/lib/conta/link-do-servidor.server";
import { conteudoDoToken } from "@/lib/conta/login-recente";
import { sendEmail } from "@/lib/email/send.server";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { origemDoPedido } from "@/lib/plataforma/origem-do-pedido.server";

type Admin = SupabaseClient<Database>;

const MENSAGENS: Array<[string, string]> = [
  [
    "suporte_sem_trava",
    "A entrada na conta está fechada: falta uma trava de segurança no banco. Nada foi aberto. Avise quem cuida do servidor (roteiro de deploy, 1.165).",
  ],
  ["suporte_sem_papel", "Sua conta não pode mais entrar como suporte. Nada foi aberto."],
  [
    "suporte_conta_indisponivel",
    "Esta conta está bloqueada, foi excluída ou não confirmou o e-mail. Não dá para entrar nela.",
  ],
  ["suporte_conta_da_plataforma", "Contas da equipe do Brizu não podem ser abertas pelo suporte."],
  [
    "suporte_escolha_a_loja",
    "Esta pessoa trabalha em um estabelecimento. Escolha em qual você vai entrar.",
  ],
  ["suporte_loja_de_outra_pessoa", "Esta pessoa não faz parte do estabelecimento escolhido."],
  [
    "suporte_ja_aberto",
    "Já existe um acesso do suporte aberto nesta conta. Espere ele terminar (no máximo 30 minutos) ou encerre na aba em que foi aberto.",
  ],
];
const NAO_ABRIU = "Não foi possível entrar na conta. Nenhum acesso ficou aberto. Tente de novo.";

const RECUPERANDO =
  "A pessoa está recuperando a senha agora. Nenhum acesso ficou aberto. Tente de novo em 30 minutos.";

const mensagemDaRecusa = (causa: string | undefined) =>
  MENSAGENS.find(([codigo]) => causa?.includes(codigo))?.[1] ?? NAO_ABRIU;

export async function abrirSuporte(
  admin: Admin,
  pedido: {
    ator: string;
    atorSessao: string;
    usuario: string;
    loja: string | null;
    motivo: string;
  },
) {
  const { ip, navegador } = origemDoPedido();
  const { data: preparo, error } = await admin.rpc("brizu_suporte_preparar", {
    _ator: pedido.ator,
    _ator_sessao: pedido.atorSessao,
    _usuario: pedido.usuario,
    _loja: pedido.loja,
    _motivo: pedido.motivo,
    _ip: ip ?? undefined,
    _navegador: navegador ?? undefined,
  });
  const feito = preparo as { id?: string; email?: string } | null;
  if (error || !feito?.id || !feito.email) {
    logger.warn("[suporte] entrada recusada", {
      causa: error ? resumoDoErro(error) : "sem resposta",
    });
    throw new Error(mensagemDaRecusa(error?.message));
  }

  const auth = createClient(
    lerAmbiente("SUPABASE_URL")!,
    lerAmbiente("SUPABASE_PUBLISHABLE_KEY")!,
    {
      auth: { persistSession: false, autoRefreshToken: false },
    },
  ).auth;
  let recuperando = false;
  try {
    const link = await gerarLinkDoServidor(admin, feito.email);
    recuperando = link === "recuperando";
    if (!link || link === "recuperando") throw new Error("sem link");
    const entrada = await auth.verifyOtp({ type: "magiclink", token_hash: link.token });
    const sessao = entrada.data.session;
    if (entrada.error || !sessao) throw new Error(entrada.error?.message ?? "sem sessão");
    const idDaSessao = conteudoDoToken(sessao.access_token).session_id;
    const ligada = await admin.rpc("brizu_suporte_ligar", {
      _id: feito.id,
      _sessao: String(idDaSessao),
    });
    if (ligada.error || !ligada.data) throw new Error(ligada.error?.message ?? "não ligou");
    return {
      id: feito.id,
      access_token: sessao.access_token,
      refresh_token: sessao.refresh_token,
      vale_ate: ligada.data,
      avisada: await avisarAPessoa(feito.id, feito.email, pedido.motivo),
    };
  } catch (causa) {
    logger.error("[suporte] a entrada não abriu", causa, { suporte: feito.id });
    // a ordem importa: a sessão que nasceu sem registro sai antes de o registro fechar
    await auth.signOut({ scope: "local" }).catch(() => undefined);
    const { error: aberto } = await admin.rpc("brizu_suporte_encerrar", {
      _id: feito.id,
      _quem: pedido.ator,
    });
    if (aberto) logger.error("[suporte] registro ficou aberto até vencer", { suporte: feito.id });
    throw new Error(recuperando ? RECUPERANDO : NAO_ABRIU);
  }
}

/** Avisa por e-mail. Se não sair, quem é da equipe fica sabendo; a tela da pessoa mostra do mesmo jeito. */
async function avisarAPessoa(id: string, email: string, motivo: string): Promise<boolean> {
  const endereco = `${origemDoSite()}/conta/suporte`;
  const enviado = await sendEmail({
    to: email,
    subject: "A equipe do Brizu entrou na sua conta",
    text: [
      "A equipe do Brizu entrou na sua conta para dar suporte.",
      `Motivo informado: ${motivo}`,
      "O acesso termina sozinho em até 30 minutos. Nesse tempo não dá para trocar a senha, o e-mail nem o telefone.",
      `Para ver ou encerrar agora: ${endereco}`,
      "Se você tinha pedido um link para entrar ou trocar a senha, ele pode ter parado de valer. É só pedir outro.",
    ].join("\n\n"),
    semResposta: true,
    chaveDeIdempotencia: `suporte-aberto-${id}`,
  }).catch((erro: unknown) => {
    logger.error("[suporte] aviso não enviado", erro, { suporte: id });
    return { ok: false };
  });
  return enviado.ok;
}
