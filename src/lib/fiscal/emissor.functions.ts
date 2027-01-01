/**
 * Configurar o emissor de nota fiscal do estabelecimento (R66, migração 20261124003600).
 *
 *  - Quem pode: dona, sócia e administração; remover, só dona e sócia. Decide o banco, em cada função, com a conta da
 *    sessão: o navegador só diz o estabelecimento.
 *  - A chave entra e não volta: a tela recebe os 4 últimos caracteres. Ela não vai para erro nem registro.
 *  - Mexer na chave pede a confirmação extra (confirmacao-extra.server.ts). Sem ela, recusa.
 *  - A sessão que o suporte do Brizu abre na conta da dona não vê nem configura nada (20261124003453). Quem entra por link
 *    ou código usa normalmente.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { ambienteFiscal } from "@/lib/config/ambiente.server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  EMISSOR_DO_BRIZU,
  MOTIVOS_DA_CHAVE,
  TEXTO_NA_NOTA_MAX,
  type EmissorNaTela,
  type FalhaDoTeste,
  type MotivoDaChave,
  type Recusa,
} from "@/lib/fiscal/emissor";
import { SITUACOES_DA_NOTA, type SituacaoDaNota } from "@/lib/fiscal/nota";
import { logger } from "@/lib/infra/logger";

const MUDANCAS_POR_HORA = 10;
const TESTES_POR_HORA = 20;
const uuid = z.string().uuid();

type Recusado = { ok: false; porque: Recusa };
const recusar = (porque: Recusa): Recusado => ({ ok: false, porque });

function falhaDoBanco(onde: string, codigo: string | undefined): Error {
  logger.error(`[nota-fiscal] ${onde}`, { codigo });
  return new Error("Não foi possível concluir. Tente de novo em instantes.");
}

const guarda = () => import("@/lib/fiscal/guarda-da-nota.server");

type Linha = {
  pode_remover: boolean;
  tem_cnpj: boolean;
  emissor: null | {
    final: string;
    versao: string;
    testada_em: string | null;
    motivo: string | null;
    codigo: string | null;
    cnpj_mudou: boolean;
  };
  historico: EmissorNaTela["historico"];
  servicos: EmissorNaTela["servicos"];
};

function situacaoDaChave(e: NonNullable<Linha["emissor"]>) {
  if (!e.testada_em) return "sem_teste" as const;
  if (e.motivo) return "com_problema" as const;
  return e.cnpj_mudou ? ("cnpj_mudou" as const) : ("certa" as const);
}

export const verEmissorDeNota = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string }) => z.object({ shopId: uuid }).parse(d))
  .handler(async ({ data, context }): Promise<{ ok: true; emissor: EmissorNaTela } | Recusado> => {
    const sessao = await (await guarda()).sessaoRecusada(context.supabase);
    if (sessao) return recusar(sessao);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: lido, error } = await supabaseAdmin.rpc("brizu_emissor_ver", {
      _shop_id: data.shopId,
      _quem: context.userId,
    });
    if (error) throw falhaDoBanco("não leu a configuração", error.code);
    if (!lido) return recusar("sem_permissao");
    const l = lido as unknown as Linha;
    return {
      ok: true,
      emissor: {
        aberto: (await (await guarda()).motorAberto()) !== null,
        podeRemover: l.pode_remover,
        temCnpj: l.tem_cnpj,
        chave: l.emissor && {
          final: l.emissor.final,
          versao: l.emissor.versao,
          situacao: situacaoDaChave(l.emissor),
          motivo:
            l.emissor.motivo && Object.hasOwn(MOTIVOS_DA_CHAVE, l.emissor.motivo)
              ? (l.emissor.motivo as MotivoDaChave)
              : null,
          testadaEm: l.emissor.testada_em,
          codigo: l.emissor.codigo,
        },
        historico: l.historico,
        servicos: l.servicos,
      },
    };
  });

/** Cadastra (versao nula) ou troca a chave. A chave nova nasce sem teste. */
export const gravarChaveDoEmissor = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; chave: string; versao: string | null }) =>
    z
      .object({
        shopId: uuid,
        // só ASCII visível: o que quebraria o cabeçalho do pedido ao emissor não entra
        chave: z
          .string()
          .trim()
          .regex(/^[\x21-\x7e]{16,512}$/, "Chave fora do formato."),
        versao: uuid.nullable(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }): Promise<{ ok: true; avisou: boolean } | Recusado> => {
    const { acaoRecusada, motorAberto } = await guarda();
    const barrado = await acaoRecusada(context, { nome: "chave", porHora: MUDANCAS_POR_HORA });
    if (barrado) return recusar(barrado);
    if (!(await motorAberto())) return recusar("indisponivel");

    const { fecharChave } = await import("@/lib/fiscal/cofre-do-emissor.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: r, error } = await supabaseAdmin.rpc("brizu_emissor_gravar", {
      _shop_id: data.shopId,
      _quem: context.userId,
      _emissor: EMISSOR_DO_BRIZU,
      // O ambiente entra no cofre e tem de bater com o guardado no banco ao abrir (cofre-do-emissor). Hoje a tabela só
      // aceita homologação (migração 20261124003600); o de produção abre em migração própria, na fase de servidor.
      _chave_cifrada: await fecharChave(
        { loja: data.shopId, emissor: EMISSOR_DO_BRIZU, ambiente: ambienteFiscal() },
        data.chave,
      ),
      _final: data.chave.slice(-4),
      _versao: data.versao,
    });
    if (error) throw falhaDoBanco("não gravou a chave", error.code);
    if (r !== "ok") return recusar(r === "mudou" ? "mudou" : "sem_permissao");
    const { avisarDonaDaChave } = await import("@/lib/fiscal/aviso-da-chave.server");
    return { ok: true, avisou: await avisarDonaDaChave(data.shopId, context.userId, "gravou") };
  });

export type ResultadoDoTeste = { ok: true; motivo: null | MotivoDaChave | FalhaDoTeste } | Recusado;

/** Pergunta ao emissor se a chave guardada serve. Só o que o emissor respondeu fica gravado; ele fora do ar, não. */
export const testarChaveDoEmissor = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string }) => z.object({ shopId: uuid }).parse(d))
  .handler(async ({ data, context }): Promise<ResultadoDoTeste> => {
    const { acaoRecusada, motorAberto } = await guarda();
    const barrado = await acaoRecusada(context, { nome: "teste", porHora: TESTES_POR_HORA });
    if (barrado) return recusar(barrado);
    const origem = await motorAberto();
    if (!origem) return recusar("indisponivel");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: linhas, error } = await supabaseAdmin.rpc("brizu_emissor_para_testar", {
      _shop_id: data.shopId,
      _quem: context.userId,
    });
    if (error) throw falhaDoBanco("não leu a chave para o teste", error.code);
    const guardada = linhas?.[0];
    if (!guardada || guardada.emissor !== EMISSOR_DO_BRIZU) return recusar("sem_permissao");
    if (!guardada.cnpj) return { ok: true, motivo: "falta_cnpj" };

    const { abrirChave } = await import("@/lib/fiscal/cofre-do-emissor.server");
    const chave = await abrirChave(
      { loja: data.shopId, emissor: guardada.emissor, ambiente: guardada.ambiente },
      guardada.chave_cifrada,
    );
    if (!chave) return { ok: true, motivo: "chave_ilegivel" };

    const { conferirChaveNoMotor } = await import("@/lib/fiscal/motor-brizu.server");
    const c = await conferirChaveNoMotor(origem, chave, guardada.cnpj);
    if (!c.ok && c.motivo === "emissor_fora") return { ok: true, motivo: "emissor_fora" };
    const motivo = c.ok ? null : c.motivo;
    const { data: valeu, error: erroAoGravar } = await supabaseAdmin.rpc("brizu_emissor_testado", {
      _shop_id: data.shopId,
      _quem: context.userId,
      _versao: guardada.versao,
      _motivo: motivo,
      _cnpj: c.ok ? c.cnpj : null,
      _codigo: c.ok ? c.codigo : null,
      _conta: c.ok ? c.conta : null,
    });
    if (erroAoGravar) throw falhaDoBanco("não gravou o teste", erroAoGravar.code);
    if (valeu !== true) return recusar("mudou");
    if (c.ok) {
      const { cadastrarAvisoNoEmissor } = await import("@/lib/fiscal/aviso-do-emissor.server");
      await cadastrarAvisoNoEmissor({
        origem,
        chave,
        loja: data.shopId,
        quem: context.userId,
        emissor: guardada.emissor,
        ambiente: guardada.ambiente,
        versao: guardada.versao,
      });
    }
    return { ok: true, motivo };
  });

export const removerChaveDoEmissor = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; versao: string }) =>
    z.object({ shopId: uuid, versao: uuid }).parse(d),
  )
  .handler(async ({ data, context }): Promise<{ ok: true; avisou: boolean } | Recusado> => {
    const { acaoRecusada } = await guarda();
    const barrado = await acaoRecusada(context, { nome: "chave", porHora: MUDANCAS_POR_HORA });
    if (barrado) return recusar(barrado);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: r, error } = await supabaseAdmin.rpc("brizu_emissor_remover", {
      _shop_id: data.shopId,
      _quem: context.userId,
      _versao: data.versao,
    });
    if (error) throw falhaDoBanco("não removeu a chave", error.code);
    if (r !== "ok") return recusar(r === "mudou" ? "mudou" : "sem_permissao");
    const { avisarDonaDaChave } = await import("@/lib/fiscal/aviso-da-chave.server");
    return { ok: true, avisou: await avisarDonaDaChave(data.shopId, context.userId, "removeu") };
  });

/** Como um serviço aparece na nota. Não toca na chave: dispensa a confirmação extra, mas não a sessão própria. */
export const gravarServicoNaNota = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: { shopId: string; servicoId: string; texto: string | null; codigo: string | null }) =>
      z
        .object({
          shopId: uuid,
          servicoId: uuid,
          texto: z.string().trim().min(1).max(TEXTO_NA_NOTA_MAX).nullable(),
          codigo: z
            .string()
            .regex(/^[0-9]{6}$/)
            .nullable(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }): Promise<{ ok: true } | Recusado> => {
    const sessao = await (await guarda()).sessaoRecusada(context.supabase);
    if (sessao) return recusar(sessao);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: r, error } = await supabaseAdmin.rpc("brizu_servico_na_nota_gravar", {
      _shop_id: data.shopId,
      _quem: context.userId,
      _service_id: data.servicoId,
      _texto: data.texto,
      _codigo: data.codigo,
    });
    if (error) throw falhaDoBanco("não gravou o serviço", error.code);
    if (r === "ok") return { ok: true };
    return recusar(r === "nao_encontrado" ? "nao_encontrado" : "sem_permissao");
  });

export type RespostaSobreNota = {
  ok: true;
  situacao: SituacaoDaNota | null;
  parceiro: boolean | null;
  /** tem mais de um profissional e ainda não respondeu: a comanda não emite até responder */
  faltaParceiro: boolean;
  temEmitida: boolean;
  /** notas a caminho do emissor ou que ele já recebeu, ainda sem resposta: não dá para recolher */
  comOEmissor: number;
  /** com parceiro: as que saíram depois da resposta, porque a rotina já as tinha reservado */
  sairamDepois: Array<{ comandaId: string; emitidaEm: string }>;
};

export const verRespostaSobreNota = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string }) => z.object({ shopId: uuid }).parse(d))
  .handler(async ({ data, context }): Promise<RespostaSobreNota | Recusado> => {
    const sessao = await (await guarda()).sessaoRecusada(context.supabase);
    if (sessao) return recusar(sessao);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: lido, error } = await supabaseAdmin.rpc("brizu_nota_resposta_ver", {
      _shop_id: data.shopId,
      _quem: context.userId,
    });
    if (error) throw falhaDoBanco("não leu as respostas", error.code);
    if (!lido) return recusar("sem_permissao");
    const l = lido as unknown as {
      situacao: SituacaoDaNota | null;
      parceiro: boolean | null;
      falta_parceiro: boolean;
      tem_emitida: boolean;
      com_o_emissor: number;
      sairam_depois: Array<{ comanda_id: string; emitida_em: string }>;
    };
    return {
      ok: true,
      situacao: l.situacao,
      parceiro: l.parceiro,
      faltaParceiro: l.falta_parceiro,
      temEmitida: l.tem_emitida,
      comOEmissor: l.com_o_emissor,
      sairamDepois: l.sairam_depois.map((n) => ({
        comandaId: n.comanda_id,
        emitidaEm: n.emitida_em,
      })),
    };
  });

/** Grava uma resposta por vez; nulo deixa a outra como está. Não toca na chave: dispensa a confirmação extra. */
export const responderSobreNota = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; situacao: SituacaoDaNota | null; parceiro: boolean | null }) =>
    z
      .object({
        shopId: uuid,
        situacao: z
          .enum(Object.keys(SITUACOES_DA_NOTA) as [SituacaoDaNota, ...SituacaoDaNota[]])
          .nullable(),
        parceiro: z.boolean().nullable(),
      })
      .refine((r) => r.situacao !== null || r.parceiro !== null)
      .parse(d),
  )
  .handler(async ({ data, context }): Promise<{ ok: true } | Recusado> => {
    const sessao = await (await guarda()).sessaoRecusada(context.supabase);
    if (sessao) return recusar(sessao);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: r, error } = await supabaseAdmin.rpc("brizu_nota_resposta_gravar", {
      _shop_id: data.shopId,
      _quem: context.userId,
      _situacao: data.situacao,
      _parceiro: data.parceiro,
    });
    if (error) throw falhaDoBanco("não gravou a resposta", error.code);
    return r === true ? { ok: true } : recusar("sem_permissao");
  });
