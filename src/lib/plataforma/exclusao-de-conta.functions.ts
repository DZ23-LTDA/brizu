/**
 * Exclusão da própria conta, iniciada dentro do app (Apple 5.1.1(v), Google
 * Play "Account deletion", LGPD art. 18 VI). Regras e tabela em
 * supabase/migrations/20261124001460_brizu_exclusao_de_conta.sql.
 *
 *  - Exige login recente (até 15 min): é uma ação irreversível.
 *  - Cliente sem nenhum outro vínculo: apagada na hora, numa transação que
 *    confere os vínculos e apaga (excluir_conta_de_cliente). O pedido é
 *    registrado ANTES; se a exclusão não acontecer, ele continua aberto.
 *  - Dona de loja, equipe, profissional, assinatura própria ou qualquer papel
 *    que não seja de cliente: pedido PENDENTE, concluído pela equipe em até 15
 *    dias (docs/lojas/exclusao-de-conta-runbook.md, tela /platform/exclusoes).
 *    A conta segue ativa no prazo (carência; decisão em exclusao-de-conta.server.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import { LOGIN_RECENTE_SEGUNDOS, ultimoLogin } from "@/lib/conta/login-recente";
import { liberarPeloNumero } from "@/lib/conta/pedido-do-numero.server";
import { adiantarAvisosDeExclusao } from "@/lib/plataforma/avisos-de-exclusao.server";
import { pedidosDeExclusao, tabela } from "@/lib/plataforma/exclusao-de-conta.server";
import {
  cancelarLimpezaDeFotos,
  limparFotosPendentes,
  liberarFotos,
  prorrogarFotos,
  registrarLimpezaDeFotos,
  reservarFotos,
} from "@/lib/conta/foto-de-perfil.server";

/** Prazo informado para pedidos que não são atendidos na hora (LGPD). */
export const PRAZO_EXCLUSAO_DIAS = 15;

/** Ação irreversível: só com login recente (regra comum em login-recente.ts). */
export { LOGIN_RECENTE_SEGUNDOS, ultimoLogin } from "@/lib/conta/login-recente";

export type ResultadoExclusao =
  | { resultado: "excluida" }
  | { resultado: "reautenticar" }
  /** conta só de WhatsApp em aparelho a confirmar (20261124003497): nada foi pedido nem apagado */
  | { resultado: "a_confirmar" }
  | { resultado: "aparelho_desconhecido" }
  | { resultado: "suporte_aberto" }
  | {
      resultado: "pendente";
      prazoDias: number;
      /** vinculo: conta ligada a loja/equipe/assinatura; falha: erro técnico */
      porque: "vinculo" | "falha";
    };

const entrada = z.object({
  // a pessoa digita a palavra: confirmação explícita, não um clique solto
  confirmacao: z.literal("EXCLUIR"),
  motivo: z.string().trim().max(500).optional(),
  aparelho: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
const doAparelho = entrada.pick({ aparelho: true });

/** Conta só de WhatsApp em aparelho que não basta: nada dela é pedido, mostrado nem cancelado. */
export type NumeroQueImpede = "a_confirmar" | "aparelho_desconhecido";

/** Nulo: liberado. Sem conseguir conferir, lança. */
async function numeroQueImpede(
  userId: string,
  aparelho: string | undefined,
): Promise<NumeroQueImpede | null> {
  const { situacao } = await liberarPeloNumero(userId, aparelho, "exclusao");
  if (situacao === "liberado") return null;
  if (situacao === "falha") throw new Error(TENTE_DE_NOVO);
  return situacao;
}

/**
 * Vínculos que tiram a conta do caminho imediato. Apagar na hora deixaria loja
 * sem dona, assinatura cobrando ou registros da equipe órfãos.
 */
export const VINCULOS_QUE_ADIAM: ReadonlyArray<readonly [tabela: string, coluna: string]> = [
  ["shops", "owner_id"],
  ["shop_members", "user_id"],
  ["professionals", "user_id"],
  ["stripe_subscriptions", "user_id"],
  // concessão de assinatura feita por admin da plataforma (coluna obrigatória)
  ["subscription_overrides", "granted_by"],
];

/**
 * Únicos papéis de cliente comum. QUALQUER outro papel (equipe, plataforma ou
 * um papel novo que ainda não esteja aqui) adia a exclusão: na dúvida, não
 * apaga na hora.
 */
const PAPEIS_DE_CLIENTE: ReadonlyArray<string> = ["customer", "user"];

const TENTE_DE_NOVO = "Não conseguimos conferir sua conta agora. Tente de novo em instantes.";

/** Algum vínculo impede a exclusão imediata? Erro de leitura lança (nada é apagado). */
async function temVinculo(userId: string): Promise<boolean> {
  const achados = await Promise.all(
    VINCULOS_QUE_ADIAM.map(async ([nome, coluna]) => {
      const { data, error } = await tabela(nome)
        .select(coluna)
        .eq(coluna, userId)
        .limit(1)
        .maybeSingle();
      if (error) {
        logger.error("[exclusao-de-conta] não conferiu vínculo", {
          tabela: nome,
          erro: error.message,
        });
        throw new Error(TENTE_DE_NOVO);
      }
      return data !== null;
    }),
  );
  if (achados.some(Boolean)) return true;

  const { data: papeis, error: erroPapeis } = (await tabela("user_roles")
    .select("role")
    .eq("user_id", userId)) as {
    data: Array<{ role?: unknown }> | null;
    error: { message: string } | null;
  };
  if (erroPapeis) {
    logger.error("[exclusao-de-conta] não conferiu os papéis", { erro: erroPapeis.message });
    throw new Error(TENTE_DE_NOVO);
  }
  return (papeis ?? []).some((p) => !PAPEIS_DE_CLIENTE.includes(String(p.role)));
}

/** Abre (ou reaproveita) o pedido pendente da conta. Devolve o id. */
async function abrirPedido(
  userId: string,
  email: string | null,
  tipo: "imediata" | "pendente",
  motivo: string | undefined,
): Promise<string> {
  const { data: novo, error } = await pedidosDeExclusao()
    .insert({ user_id: userId, email, tipo, motivo: motivo || null })
    .select("id")
    .maybeSingle();
  if (!error && novo?.id) return String(novo.id);
  // 23505: já existe um pedido aberto desta conta — reaproveita
  if (error?.code === "23505") {
    const { data: aberto, error: erroLeitura } = await pedidosDeExclusao()
      .select("id")
      .eq("user_id", userId)
      .eq("status", "pendente")
      .limit(1)
      .maybeSingle();
    if (!erroLeitura && aberto?.id) return String(aberto.id);
  }
  throw new Error("Não conseguimos registrar o pedido agora. Tente de novo em instantes.");
}

export const excluirMinhaConta = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => entrada.parse(d))
  .handler(async ({ data, context }): Promise<ResultadoExclusao> => {
    const userId = context.userId;
    const claims = context.claims as Record<string, unknown>;
    const email = typeof claims.email === "string" ? claims.email : null;

    // ação irreversível: token antigo ou roubado não basta — pede login recente
    const login = ultimoLogin(claims);
    if (login === null || Date.now() / 1000 - login > LOGIN_RECENTE_SEGUNDOS) {
      return { resultado: "reautenticar" };
    }

    const resultado = await excluirOuRegistrar(userId, email, data.motivo, data.aparelho);
    // recusa (suporte na conta, aparelho a confirmar) não é pedido: não há aviso a adiantar
    if (resultado.resultado === "excluida" || resultado.resultado === "pendente") {
      await adiantarAvisosDeExclusao();
    }
    return resultado;
  });

/**
 * O pedido ainda aberto da própria conta, para a tela oferecer a desistência. Ver e desistir exigem o mesmo que pedir: quem
 * herdou o número não fica sabendo se há pedido, nem desfaz a vontade da dona da conta.
 */
export const meuPedidoDeExclusao = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => doAparelho.parse(d))
  .handler(
    async ({ data: pedida, context }): Promise<{ pendente: boolean; numero?: NumeroQueImpede }> => {
      const numero = await numeroQueImpede(context.userId, pedida.aparelho);
      if (numero) return { pendente: false, numero };
      const { data, error } = await pedidosDeExclusao()
        .select("id")
        .eq("user_id", context.userId)
        .eq("status", "pendente")
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(TENTE_DE_NOVO);
      return { pendente: data !== null };
    },
  );

/**
 * Desistir: só a própria pessoa, só pedido ainda pendente, na mesma escrita que
 * grava a desistência. Sem linha alterada, a equipe já tinha decidido o pedido.
 */
export const desistirDaExclusao = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => doAparelho.parse(d))
  .handler(
    async ({ data: pedida, context }): Promise<{ desistiu: boolean; numero?: NumeroQueImpede }> => {
      const numero = await numeroQueImpede(context.userId, pedida.aparelho);
      if (numero) return { desistiu: false, numero };
      const { data, error } = await pedidosDeExclusao()
        .update({
          status: "cancelada",
          desistencia: "Desistência pela própria pessoa, no aplicativo.",
          email: null,
          motivo: null,
        })
        .eq("user_id", context.userId)
        .eq("status", "pendente")
        .select("id")
        .maybeSingle();
      if (error) {
        logger.error("[exclusao-de-conta] desistência não gravada", { code: error.code });
        throw new Error("Não conseguimos cancelar o pedido agora. Tente de novo em instantes.");
      }
      return { desistiu: data !== null };
    },
  );

/** Apaga na hora ou deixa o pedido para a equipe. */
async function excluirOuRegistrar(
  userId: string,
  email: string | null,
  motivo: string | undefined,
  aparelho: string | undefined,
): Promise<ResultadoExclusao> {
  // com a equipe do Brizu dentro da conta o banco recusa a exclusão: diz por quê antes de registrar o pedido
  const acessos = await supabaseAdmin.rpc("brizu_suporte_da_conta", { _quem: userId });
  if (acessos.error) {
    logger.error("[exclusao-de-conta] não conferiu o suporte", { code: acessos.error.code });
    throw new Error(TENTE_DE_NOVO);
  }
  if (acessos.data?.some((a) => a.aberta && a.na_minha_conta)) {
    return { resultado: "suporte_aberto" };
  }

  // quem herdou o número não apaga a conta da pessoa de antes, nem deixa pedido para a equipe apagar: só aparelho confirmado
  const numero = await numeroQueImpede(userId, aparelho);
  if (numero) return { resultado: numero };

  // vínculo (loja, equipe, profissional, assinatura, papel): pedido pendente
  if (await temVinculo(userId)) {
    await abrirPedido(userId, email, "pendente", motivo);
    return { resultado: "pendente", prazoDias: PRAZO_EXCLUSAO_DIAS, porque: "vinculo" };
  }

  // cliente: registra o pedido e apaga NA MESMA TRANSAÇÃO em que confere os
  // vínculos (excluir_conta_de_cliente trava a linha do usuário: um vínculo
  // criado no meio ou é visto, ou falha depois). Apagar a conta leva junto as
  // sessões e os tokens de renovação; tokens de acesso já emitidos expiram
  // sozinhos (até 1 h).
  const pedidoId = await abrirPedido(userId, email, "imediata", motivo);
  // LGPD (migração 20261124002010, itens 8 e 10): as fotos de perfil ficam no
  // Storage e não saem pelo CASCADE. 1) a função do banco CONFERE os
  // impedimentos com as mesmas regras, sem apagar nada; 2) com impedimento,
  // nada é tocado; 3) livre: registra a limpeza pendente das fotos, apaga a
  // conta e SÓ ENTÃO apaga as fotos. Se a conta não sair (vínculo criado no
  // meio, falha), o registro é cancelado e as fotos ficam como estavam.
  // .bind: a função solta perde o this do cliente (supabase-js usa this.rest)
  const rpc = (
    supabaseAdmin.rpc as unknown as (
      nome: string,
      args: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { message: string } | null }>
  ).bind(supabaseAdmin);
  // a reserva das fotos vale da conferência até a conta sair: nenhum envio
  // de foto entra no meio (uma foto nova ficaria no ar com a conta apagada)
  const reserva = await reservarFotos(userId);
  if (!reserva) {
    // sem reserva: ou outra troca de foto está em andamento, ou a conta já
    // não existe (nova tentativa depois de uma exclusão que deu certo; a
    // reserva cai na chave estrangeira). No segundo caso a função do banco
    // só fecha o pedido; as fotos já foram registradas pelo gatilho.
    const { data: conta, error: erroConta } = await supabaseAdmin.auth.admin.getUserById(userId);
    const naoExiste = (erroConta as { status?: number } | null)?.status === 404;
    if (!conta?.user && naoExiste) {
      const fechou = await rpc("excluir_conta_de_cliente", {
        _user_id: userId,
        _pedido_id: pedidoId,
      });
      if (!fechou.error && fechou.data === "excluida") return { resultado: "excluida" };
    }
    logger.error("[exclusao-de-conta] fotos em uso; nada apagado", { pedidoId });
    return { resultado: "pendente", prazoDias: PRAZO_EXCLUSAO_DIAS, porque: "falha" };
  }
  try {
    return await excluirComFotos(rpc, userId, pedidoId, reserva);
  } finally {
    // conta apagada: a linha saiu junto e isto não faz nada
    await liberarFotos(userId, reserva);
  }
}

/** Conferência, conta e depois fotos; quem chama segura a reserva das fotos. */
async function excluirComFotos(
  rpc: (
    nome: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string } | null }>,
  userId: string,
  pedidoId: string,
  reserva: string,
): Promise<ResultadoExclusao> {
  const conferencia = await rpc("excluir_conta_de_cliente", {
    _user_id: userId,
    _pedido_id: pedidoId,
    _so_conferir: true,
  });
  if (conferencia.error || conferencia.data !== "livre") {
    logger.error("[exclusao-de-conta] conferência antes de apagar não liberou; nada apagado", {
      pedidoId,
      resultado: typeof conferencia.data === "string" ? conferencia.data : null,
      erro: conferencia.error?.message ?? null,
    });
    return {
      resultado: "pendente",
      prazoDias: PRAZO_EXCLUSAO_DIAS,
      porque: conferencia.data === "vinculo" ? "vinculo" : "falha",
    };
  }
  // registra a limpeza (pasta e caminhos, que somem com a conta) e confere
  // que a reserva ainda é desta operação: nenhum envio de foto entrou no meio
  if (!(await registrarLimpezaDeFotos(userId)) || !(await prorrogarFotos(userId, reserva))) {
    await cancelarLimpezaDeFotos(userId);
    logger.error("[exclusao-de-conta] limpeza das fotos não registrada; nada apagado", {
      pedidoId,
    });
    return { resultado: "pendente", prazoDias: PRAZO_EXCLUSAO_DIAS, porque: "falha" };
  }
  const { data: resultado, error: erroExclusao } = await rpc("excluir_conta_de_cliente", {
    _user_id: userId,
    _pedido_id: pedidoId,
  });
  if (erroExclusao || resultado !== "excluida") {
    // a conta ficou: as fotos também (só o registro sai)
    await cancelarLimpezaDeFotos(userId);
    // vínculo criado no meio, ou falha: o pedido segue aberto para a equipe
    logger.error("[exclusao-de-conta] exclusão imediata não concluída; pedido segue aberto", {
      pedidoId,
      resultado: typeof resultado === "string" ? resultado : null,
      erro: erroExclusao?.message ?? null,
    });
    return {
      resultado: "pendente",
      prazoDias: PRAZO_EXCLUSAO_DIAS,
      porque: resultado === "vinculo" ? "vinculo" : "falha",
    };
  }
  // conta apagada: agora as fotos (e qualquer limpeza que tenha ficado de
  // antes). Falha do Storage aqui não desfaz a exclusão: o registro fica e a
  // rotina agendada (hook limpeza-fotos-perfil) refaz.
  // a conta já saiu: nada aqui muda a resposta (o gatilho registrou a
  // limpeza e a rotina agendada refaz)
  await limparFotosPendentes(userId).catch(() => undefined);
  return { resultado: "excluida" };
}
