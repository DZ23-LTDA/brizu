import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";

import { telefoneLoginBR } from "@/lib/comum/phone";
import { senhaNova } from "@/lib/conta/senha-nova";
import { MENSAGEM_SENHA_VAZADA, senhaVazada } from "@/lib/conta/senha-vazada";
import { logger } from "@/lib/infra/logger";

/**
 * Resgate de conta, a parte pública (migração 20261124003445). Nada aqui olha se a conta existe: a pessoa lê o mesmo
 * texto, no mesmo tempo, e quem procura a conta é a tela da plataforma.
 */
type Falha = { ok: false; mensagem: string };

const FALHA: Falha = { ok: false, mensagem: "Não foi possível agora. Tente de novo." };
const MUITAS: Falha = { ok: false, mensagem: "Muitas tentativas. Aguarde um pouco." };

/** Sem o contador, não segue: são telas abertas a qualquer um. */
async function dentroDoLimite(chave: string, limite: number, segundos: number): Promise<boolean> {
  try {
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    return (await checkRateLimit(chave, limite, segundos)).allowed;
  } catch {
    return false;
  }
}

async function dentroDoLimitePorEndereco(acao: string, limite: number): Promise<boolean> {
  const { getClientIp } = await import("@/lib/infra/rate-limit.server");
  return dentroDoLimite(`resgate:${acao}:ip:${getClientIp(getRequest())}`, limite, 3600);
}

const Pedido = z.object({
  informado: z.string().trim().min(5).max(254),
  estabelecimento: z.string().trim().min(2).max(120),
  emailNovo: z.string().trim().toLowerCase().email().max(254),
  contato: z.string().trim().min(8).max(30),
});

export const pedirResgate = createServerFn({ method: "POST" })
  .validator((d: unknown) => Pedido.parse(d))
  .handler(async ({ data }): Promise<{ ok: true; id: string } | Falha> => {
    if (
      !(await dentroDoLimitePorEndereco("pedir", 10)) ||
      !(await dentroDoLimite(`resgate:caixa:${data.emailNovo}`, 3, 3600))
    ) {
      return MUITAS;
    }
    const { novoCodigo, resumoDoCodigo } = await import("@/lib/conta/codigo-com-segredo.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const id = crypto.randomUUID();
    const codigo = novoCodigo();
    const { data: aceito, error } = await supabaseAdmin.rpc("brizu_abrir_pedido_de_resgate", {
      _id: id,
      // telefone guardado como a conta guarda, para a plataforma achar
      _informado: data.informado.includes("@")
        ? data.informado
        : (telefoneLoginBR(data.informado) ?? data.informado),
      _estabelecimento: data.estabelecimento,
      _email_novo: data.emailNovo,
      _contato: data.contato,
      _codigo_hash: await resumoDoCodigo(codigo, id),
    });
    if (error) {
      logger.error("[resgate] pedido falhou", { codigo: error.code });
      return FALHA;
    }
    if (!aceito) return MUITAS;
    const { montarCodigoDoPedido } = await import("@/lib/conta/resgate.server");
    const { sendEmail } = await import("@/lib/email/send.server");
    const r = await sendEmail({
      to: data.emailNovo,
      ...montarCodigoDoPedido(codigo),
      semResposta: true,
    });
    if (!r.ok) {
      return { ok: false, mensagem: "Não conseguimos enviar o e-mail agora. Tente mais tarde." };
    }
    return { ok: true, id };
  });

export const confirmarPedidoDeResgate = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    z.object({ id: z.string().uuid(), codigo: z.string().regex(/^\d{6}$/) }).parse(d),
  )
  .handler(async ({ data }): Promise<{ ok: true } | Falha> => {
    if (!(await dentroDoLimitePorEndereco("confirmar", 30))) return MUITAS;
    const { resumoDoCodigo } = await import("@/lib/conta/codigo-com-segredo.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: certo, error } = await supabaseAdmin.rpc("brizu_confirmar_pedido_de_resgate", {
      _id: data.id,
      _codigo_hash: await resumoDoCodigo(data.codigo, data.id),
    });
    if (error) {
      logger.error("[resgate] confirmação falhou", { codigo: error.code });
      return FALHA;
    }
    return certo
      ? { ok: true }
      : { ok: false, mensagem: "Código errado ou vencido. Confira o e-mail ou recomece o pedido." };
  });

/** Só depois do clique: leitor de e-mail que abre links sozinho não cancela nada. */
export const cancelarResgatePeloAviso = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ token: z.string().min(1).max(300) }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; cancelou: boolean } | Falha> => {
    if (!(await dentroDoLimitePorEndereco("cancelar", 30))) return MUITAS;
    const { lerTokenDeCancelar } = await import("@/lib/conta/resgate.server");
    const lido = await lerTokenDeCancelar(data.token);
    if (!lido) {
      return {
        ok: false,
        mensagem: "Este link não é válido. Abra de novo pelo aviso que recebeu.",
      };
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: cancelou, error } = await supabaseAdmin.rpc("brizu_cancelar_resgate_pelo_aviso", {
      _id: lido.resgate,
      _quem: lido.quem,
    });
    if (error) {
      logger.error("[resgate] cancelamento falhou", { codigo: error.code });
      return FALHA;
    }
    return { ok: true, cancelou: cancelou === true };
  });

export const concluirResgate = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    z.object({ token: z.string().regex(/^[0-9a-f]{64}$/), senha: senhaNova }).parse(d),
  )
  .handler(async ({ data }): Promise<{ ok: true } | (Falha & { linkMorto?: true })> => {
    if (!(await dentroDoLimitePorEndereco("concluir", 20))) return MUITAS;
    // aqui, e não na tela: quem chama a função direto também passa por ela
    if (await senhaVazada(data.senha)) return { ok: false, mensagem: MENSAGEM_SENHA_VAZADA };
    const { resumoDoLink } = await import("@/lib/conta/resgate.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: aberto, error } = await supabaseAdmin.rpc("brizu_abrir_conclusao_do_resgate", {
      _link_hash: await resumoDoLink(data.token),
    });
    if (error) {
      logger.error("[resgate] abertura da conclusão falhou", { codigo: error.code });
      return FALHA;
    }
    if (!aberto) {
      return {
        ok: false,
        linkMorto: true,
        mensagem: "Este link venceu, já foi usado ou o pedido foi cancelado.",
      };
    }
    const { id, conta, email_novo, segredo } = aberto as {
      id: string;
      conta: string;
      email_novo: string;
      segredo: string;
    };
    const { error: erroDoAuth } = await supabaseAdmin.auth.admin.updateUserById(conta, {
      email: email_novo,
      password: data.senha,
      email_confirm: true,
      // sem ele o banco desfaz a troca: a sessão aberta de quem invadiu não passa na frente (20261124003572)
      user_metadata: { brizu_liberacao: segredo },
    });
    if (erroDoAuth) {
      logger.error("[resgate] o Auth recusou", { codigo: erroDoAuth.code });
      if (erroDoAuth.code === "weak_password") {
        return { ok: false, mensagem: "Senha fraca. Escolha outra." };
      }
      if (erroDoAuth.code === "email_exists") {
        return {
          ok: false,
          mensagem: "Este e-mail passou a ser de outra conta. Fale com o Brizu para recomeçar.",
        };
      }
      return FALHA;
    }
    // aqui caem sessões, chaves e segundo fator, e entra na fila o aviso ao e-mail que saiu. Se falhar, a rotina de um minuto fecha em até seis
    const fim = await supabaseAdmin.rpc("brizu_fechar_resgate", { _id: id });
    if (fim.error || fim.data !== true) {
      logger.error("[resgate] fechamento ficou para a rotina", { codigo: fim.error?.code });
    }
    return { ok: true };
  });
