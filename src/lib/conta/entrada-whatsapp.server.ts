/**
 * O que vem depois do código do WhatsApp certo (migração 20261124003447). Conta com e-mail verdadeiro, em aparelho que ela
 * não conhece, ainda pede o código do e-mail: o número pode ser de outra pessoa agora.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { montarTexto } from "@/lib/avisos/texto-de-aviso";
import { AVISO_ENTRE_COM_EMAIL } from "@/lib/conta/email-verdadeiro";
import { novoCodigo, resumoDoCodigo } from "@/lib/conta/codigo-com-segredo.server";
import { AVISO_RECUPERACAO } from "@/lib/conta/erro-de-autenticacao";
import { gerarLinkDoServidor } from "@/lib/conta/link-do-servidor.server";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { sendEmail } from "@/lib/email/send.server";
import { logger } from "@/lib/infra/logger";
import { sendPushToUser } from "@/lib/infra/push.server";
import { PUBLIC_APP_URL } from "@/lib/infra/public-url";

/** Só depois do código certo: antes dele a resposta é a mesma para todos, e ninguém descobre quem administra o quê. */
export const RECUSA_DE_QUEM_ADMINISTRA = {
  ok: false,
  code: "CONTA_COM_PAPEL",
  error: AVISO_ENTRE_COM_EMAIL,
} as const;
const SEM_SESSAO = { ok: false, error: "falha ao criar sessão" } as const;

export type Entrada =
  | { ok: true; access_token: string; refresh_token: string; conta: string }
  | { ok: false; code: "CONFIRME_O_EMAIL"; error: string; pedido: string; email: string }
  | typeof RECUSA_DE_QUEM_ADMINISTRA
  | { ok: false; code: "ENTRE_DE_NOVO"; error: string }
  | { ok: false; error: string };

/** Quem já é da conta reconhece o endereço; quem só tem o número não o descobre. */
export function mascararEmail(email: string): string {
  const [nome = "", dominio = ""] = email.split("@");
  return `${nome.slice(0, 1)}•••@${dominio.slice(0, 1)}•••.${dominio.split(".").at(-1)}`;
}

export function montarCodigoDaEntrada(codigo: string) {
  return montarTexto(
    "Seu código do Brizu",
    [
      `Use este código para terminar de entrar: ${codigo}`,
      "Ele vale por 10 minutos. Pedimos porque a entrada pelo WhatsApp veio de um aparelho que a sua conta ainda não usou.",
      "Se não foi você, alguém está com o seu número: não passe o código a ninguém, entre com este e-mail e troque o telefone no Perfil.",
    ],
    `${PUBLIC_APP_URL}/login`,
    "Abrir a tela de entrada",
  );
}

/** A conta que o código deste número abre, ou o pedido do código do e-mail. */
export async function entrarPeloWhatsapp(
  phone: string,
  aparelho: string | undefined,
): Promise<Entrada> {
  const pedido = crypto.randomUUID();
  const codigo = novoCodigo();
  const { data, error } = await supabaseAdmin.rpc("brizu_entrada_whatsapp", {
    _fone: phone,
    _segredo: aparelho ?? "",
    _pedido: pedido,
    _codigo_hash: await resumoDoCodigo(codigo, pedido),
  });
  const r = data as { situacao?: string; email?: string; conta?: string } | null;
  if (error || !r?.email) {
    logger.error("[otp] escolha da conta falhou", { codigo: error?.code });
    return SEM_SESSAO;
  }
  if (r.situacao === "abre") {
    const entrada = await abrirSessaoDoWhatsapp(phone, r.email);
    if (entrada.ok) await perguntarSeFoiEla(entrada.conta, aparelho);
    return entrada;
  }
  if (r.situacao !== "confirma" || !r.conta) return SEM_SESSAO;

  const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
  // por conta: quem está com o número não enche a caixa da pessoa
  const pode = await checkRateLimit(`otp:email:conta:${r.conta}`, 5, 3600).catch(() => null);
  if (!pode?.allowed) {
    return {
      ok: false,
      error: "Muitas tentativas. Entre com o e-mail e a senha, ou volte daqui a uma hora.",
    };
  }
  const envio = await sendEmail({
    to: r.email,
    ...montarCodigoDaEntrada(codigo),
    semResposta: true,
    tags: [{ name: "tipo", value: "aviso_de_seguranca" }],
  });
  if (!envio.ok) {
    logger.error("[otp] código do e-mail não saiu", { status: envio.status });
    return { ok: false, error: "Não conseguimos enviar o código ao seu e-mail. Tente de novo." };
  }
  return {
    ok: false,
    code: "CONFIRME_O_EMAIL",
    error: "Confirme também pelo e-mail.",
    pedido,
    email: mascararEmail(r.email),
  };
}

/** Quem ainda tem o aparelho antigo responde na hora se o novo é seu (20261124003497). Falha aqui não impede a entrada. */
async function perguntarSeFoiEla(conta: string, aparelho: string | undefined): Promise<void> {
  const { data, error } = await supabaseAdmin.rpc("brizu_aparelho_novo_na_conta", {
    _user_id: conta,
    _segredo: aparelho ?? "",
  });
  if (error) logger.error("[otp] não conferiu se o aparelho é novo", { codigo: error.code });
  if (data !== true) return;
  await sendPushToUser(conta, {
    title: "Foi você?",
    body: "Um aparelho novo entrou na sua conta do Brizu. Abra para responder.",
    url: "/app",
  }).catch((e: unknown) =>
    logger.error("[otp] aviso no aparelho falhou", { erro: (e as Error).name }),
  );
}

export async function confirmarEntrada(pedido: string, codigo: string): Promise<Entrada> {
  const { data, error } = await supabaseAdmin.rpc("brizu_confirmar_entrada", {
    _pedido: pedido,
    _codigo_hash: await resumoDoCodigo(codigo, pedido),
  });
  if (error) {
    logger.error("[otp] conferência do código do e-mail falhou", { codigo: error.code });
    return SEM_SESSAO;
  }
  const r = data as { email: string; telefone: string } | null;
  if (!r) {
    return { ok: false, error: "Código errado ou vencido. Confira o e-mail ou recomece." };
  }
  return abrirSessaoDoWhatsapp(r.telefone, r.email);
}

export const LIMITE_DE_TROCAS =
  "Este número já trocou de conta duas vezes neste mês. Fale com o Brizu para continuar.";

/** "Este e-mail não é meu": o número sai da conta antiga, e quem está com ele começa uma vazia. */
export async function comecarContaVazia(pedido: string): Promise<Entrada> {
  const { data, error } = await supabaseAdmin.rpc("brizu_comecar_conta_vazia", { _pedido: pedido });
  if (error) {
    logger.error("[otp] conta vazia falhou", { codigo: error.code });
    return SEM_SESSAO;
  }
  const r = data as { situacao: string; telefone?: string } | null;
  if (r?.situacao === "limite") {
    return { ok: false, error: LIMITE_DE_TROCAS };
  }
  if (r?.situacao !== "solto" || !r.telefone) {
    return { ok: false, error: "Este pedido venceu. Peça outro código pelo WhatsApp." };
  }
  return abrirContaDoNumero(r.telefone);
}

/** Depois de o número sair da conta antiga: a conta que ele abre agora, nova. */
export async function abrirContaDoNumero(telefone: string): Promise<Entrada> {
  const nova = await supabaseAdmin.rpc("brizu_conta_do_whatsapp", { _fone: telefone });
  if (nova.error || !nova.data) {
    logger.error("[otp] escolha da conta falhou", { codigo: nova.error?.code });
    return SEM_SESSAO;
  }
  return abrirSessaoDoWhatsapp(telefone, nova.data);
}

async function abrirSessaoDoWhatsapp(phone: string, email: string): Promise<Entrada> {
  if (email === `wa_${phone}@dz23.local`) {
    // Garante usuário de forma idempotente (createUser conflita se já existe).
    const created = await supabaseAdmin.auth.admin.createUser({
      email,
      email_confirm: true,
      // sem `phone` aqui: se outra conta segurar o número, a criação falharia; o
      // banco grava o telefone junto com a prova, logo abaixo
      user_metadata: { phone, source: "whatsapp_otp" },
    });
    if (created.error && !/already|exists|registered/i.test(created.error.message)) {
      logger.error("[otp] createUser falhou", created.error);
      return SEM_SESSAO;
    }
  }

  const link = await gerarLinkDoServidor(supabaseAdmin, email);
  if (!link) return SEM_SESSAO;
  if (link === "recuperando") return { ok: false, error: AVISO_RECUPERACAO };

  // O código provou o número: grava a prova e liga a ficha ANTES de existir
  // sessão (na 1ª vez, o que outra pessoa tenha deixado na conta cai). Sem
  // isso ter dado certo, não há sessão.
  const { data: prova, error: erroProva } = await supabaseAdmin.rpc(
    "brizu_confirmar_telefone_whatsapp",
    { _user_id: link.conta, _fone: phone },
  );
  // ganhou o papel no meio deste login
  if (prova === "conta_com_papel") return RECUSA_DE_QUEM_ADMINISTRA;
  if (erroProva || !prova || prova === "sem_desarme") {
    logger.error("[otp] prova do telefone falhou", { codigo: erroProva?.code, prova });
    return SEM_SESSAO;
  }

  // Troca o link por uma sessão no servidor e devolve apenas os tokens ao
  // cliente: nada de e-mail interno nem de link reutilizável.
  const { createClient } = await import("@supabase/supabase-js");
  const anon = createClient(
    lerAmbiente("SUPABASE_URL")!,
    lerAmbiente("SUPABASE_PUBLISHABLE_KEY")!,
    {
      auth: { persistSession: false, autoRefreshToken: false, storage: undefined },
    },
  );
  const { data: session, error: vErr } = await anon.auth.verifyOtp({
    type: "magiclink",
    token_hash: link.token,
  });
  if (vErr || !session?.session) {
    logger.error("[otp] verifyOtp server falhou", vErr);
    return SEM_SESSAO;
  }
  return {
    ok: true,
    access_token: session.session.access_token,
    refresh_token: session.session.refresh_token,
    conta: link.conta,
  };
}
