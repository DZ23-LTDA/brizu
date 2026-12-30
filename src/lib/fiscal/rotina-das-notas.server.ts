/**
 * A rotina das notas fiscais (R66, fatia 3), a cada minuto: envia as que estão na fila, confere as que ficaram em
 * dúvida, guarda XML e PDF das emitidas, cancela as que a dona pediu (20261124003604) e avisa das presas. Uma nota com
 * problema não impede as outras.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { abrirChave } from "@/lib/fiscal/cofre-do-emissor.server";
import { EMISSOR_DO_BRIZU } from "@/lib/fiscal/emissor";
import {
  baixarPdfDoMotor,
  baixarXmlDoMotor,
  cancelarNoMotor,
  emitirNoMotor,
  numeroDaNota,
  type DesfechoDaNota,
  type DesfechoDoCancelamento,
} from "@/lib/fiscal/motor-brizu-nota.server";
import { enderecoDoMotor } from "@/lib/fiscal/motor-brizu.server";
import type { RazaoDoCancelamento } from "@/lib/fiscal/nota";
import { logger } from "@/lib/infra/logger";

/**
 * Notas por chamada da rotina, que roda uma vez por minuto para a plataforma inteira. É aqui, e só aqui, que se aumenta;
 * o banco não entrega mais que 20 por vez.
 * Quando aumentar: roteiro de deploy, 1.169. Cada pedido ao emissor pode levar 30 s, todos ao mesmo tempo, e a rotina tem
 * 55. As que sobram esperam na fila, sem prazo para vencer.
 */
const NOTAS_POR_VEZ = 5;

type Endereco = {
  id: string;
  shop_id: string;
  emissor: string;
  ambiente: string;
  /** a chave com que a nota saiu (20261124003607) */
  chave_cifrada: string;
  /** a de hoje, se for outra e do mesmo CNPJ */
  chave_atual: string | null;
};

/** As chaves que atendem a nota, a dela primeiro. Vazia: nenhuma abriu. */
async function chavesDe(n: Endereco): Promise<string[]> {
  if (n.emissor !== EMISSOR_DO_BRIZU) return [];
  const endereco = { loja: n.shop_id, emissor: n.emissor, ambiente: n.ambiente };
  const abertas = await Promise.all(
    [n.chave_cifrada, n.chave_atual].map((c) => (c ? abrirChave(endereco, c) : null)),
  );
  const chaves = abertas.filter((c) => c !== null);
  if (!chaves.length) logger.error("[nota-fiscal] a chave do emissor não abriu", { id: n.id });
  return chaves;
}

/**
 * Pergunta com a chave da nota. A de hoje só entra se a primeira não abrir ou se o emissor a recusar, antes de olhar o
 * pedido: com outra chave ele pode não reconhecer a referência da nota, e ela sairia em dobro.
 */
async function comAChaveDaNota<T extends { motivo: string | null }>(
  n: Endereco,
  semChave: T,
  perguntar: (chave: string) => Promise<T>,
): Promise<T> {
  let d = semChave;
  for (const chave of await chavesDe(n)) {
    d = await perguntar(chave);
    if (d.motivo !== "chave_recusada") break;
  }
  return d;
}

const sem = (motivo: DesfechoDaNota["motivo"]): DesfechoDaNota => ({
  resposta: "repetir",
  motivo,
  detalhe: null,
  idNoEmissor: null,
  esperaSegundos: 0,
});

async function enviarAsDaVez(origem: string): Promise<{ feitas: number; falhas: number }> {
  const { data, error } = await supabaseAdmin.rpc("brizu_notas_reservar", {
    _limite: NOTAS_POR_VEZ,
  });
  if (error) {
    logger.error("[nota-fiscal] fila não lida", { codigo: error.code });
    return { feitas: 0, falhas: 1 };
  }
  const resultados = await Promise.all(
    (data ?? []).map(async (n) => {
      // sem chave, o cofre pode estar só fora do ar: repete, e o prazo de 24 h decide
      const d = await comAChaveDaNota(n, sem("sem_resposta"), (chave) =>
        emitirNoMotor(origem, chave, {
          id: n.id,
          valorCentavos: n.valor_centavos,
          descricao: n.descricao,
          dia: n.dia_do_servico,
          documento: n.cpf_ou_cnpj,
          nome: n.nome_na_nota,
          idNoEmissor: n.id_no_emissor,
        }),
      );
      const { error: erro } = await supabaseAdmin.rpc("brizu_nota_resultado", {
        _id: n.id,
        _reserva: n.reserva,
        _resposta: d.resposta,
        _motivo: d.motivo,
        _detalhe: d.detalhe,
        _id_no_emissor: d.idNoEmissor,
        _espera_segundos: d.esperaSegundos,
      });
      // sem gravar, a reserva vence e a nota volta como "conferindo": nada se perde
      if (erro) logger.error("[nota-fiscal] resultado não gravado", { codigo: erro.code });
      return !erro;
    }),
  );
  return {
    feitas: resultados.filter(Boolean).length,
    falhas: resultados.filter((ok) => !ok).length,
  };
}

async function guardarArquivos(origem: string): Promise<number> {
  const { data, error } = await supabaseAdmin.rpc("brizu_notas_a_baixar", {
    _limite: NOTAS_POR_VEZ,
  });
  if (error) {
    logger.error("[nota-fiscal] arquivos a baixar não lidos", { codigo: error.code });
    return 1;
  }
  const falhas = await Promise.all(
    (data ?? []).map(async (n) => {
      const chaves = await chavesDe(n);
      if (!chaves.length) return true;
      // só leitura: tenta com as duas ao mesmo tempo, para caber no minuto da rotina
      const primeiro = async (
        baixar: (origem: string, chave: string, id: string) => Promise<string | null>,
      ) => {
        const vieram = await Promise.all(chaves.map((c) => baixar(origem, c, n.id_no_emissor)));
        return vieram.find((a) => a !== null) ?? null;
      };
      const [xml, pdf] = await Promise.all([
        n.falta_xml ? primeiro(baixarXmlDoMotor) : null,
        n.falta_pdf ? primeiro(baixarPdfDoMotor) : null,
      ]);
      if (xml === null && pdf === null) return false;
      const { error: erro } = await supabaseAdmin.rpc("brizu_nota_guardar", {
        _id: n.id,
        _xml: xml,
        _pdf_base64: pdf,
        _numero: xml && numeroDaNota(xml),
      });
      if (erro) logger.error("[nota-fiscal] arquivo não guardado", { codigo: erro.code });
      return !!erro;
    }),
  );
  return falhas.filter(Boolean).length;
}

const CHAVE_NAO_ABRE: DesfechoDoCancelamento = {
  resposta: "incerta",
  motivo: "sem_resposta",
  detalhe: null,
  codigos: [],
  esperaSegundos: 0,
};

async function cancelarAsDaVez(origem: string): Promise<number> {
  const { data, error } = await supabaseAdmin.rpc("brizu_cancelamentos_reservar", {
    _limite: NOTAS_POR_VEZ,
  });
  if (error) {
    logger.error("[nota-fiscal] cancelamentos não lidos", { codigo: error.code });
    return 1;
  }
  const falhas = await Promise.all(
    (data ?? []).map(async (c) => {
      const d = await comAChaveDaNota(c, CHAVE_NAO_ABRE, (chave) =>
        cancelarNoMotor(origem, chave, {
          idNoEmissor: c.id_no_emissor,
          razao: c.razao as RazaoDoCancelamento,
          explicacao: c.explicacao,
        }),
      );
      if (d.codigos.length)
        logger.warn("[nota-fiscal] o emissor não cancelou", { id: c.id, codigos: d.codigos });
      const { data: valeu, error: erro } = await supabaseAdmin.rpc("brizu_cancelamento_resultado", {
        _id: c.id,
        _reserva: c.reserva,
        _resposta: d.resposta,
        _motivo: d.motivo,
        _detalhe: d.detalhe,
        _espera_segundos: d.esperaSegundos,
      });
      // sem gravar, a reserva vence e o pedido volta: a próxima volta pergunta ao emissor
      if (erro) logger.error("[nota-fiscal] cancelamento não gravado", { codigo: erro.code });
      // a reserva venceu antes da resposta: outra volta, ou "Conferir de novo", pergunta ao emissor
      else if (!valeu)
        logger.warn("[nota-fiscal] resposta do cancelamento chegou tarde", {
          id: c.id,
          resposta: d.resposta,
        });
      return !!erro;
    }),
  );
  return falhas.filter(Boolean).length;
}

/** Lê o que ficou parado e escreve à dona. O e-mail que não saiu volta daqui a uma hora. */
async function avisarDosParados(
  ler: "brizu_notas_presas" | "brizu_cancelamentos_sem_definicao",
  anotar: "brizu_nota_presa_avisada" | "brizu_cancelamento_avisado",
  assunto: "nota" | "cancelamento",
): Promise<{ quantas: number; falhas: number }> {
  const { data, error } = await supabaseAdmin.rpc(ler);
  if (error) {
    logger.error("[nota-fiscal] pedidos parados não lidos", { assunto, codigo: error.code });
    return { quantas: 0, falhas: 1 };
  }
  const parados = (data ?? { quantas: 0, avisar: [] }) as { quantas: number; avisar: string[] };
  if (parados.avisar.length) {
    const { avisarDonaDoParado } = await import("@/lib/fiscal/aviso-da-chave.server");
    await Promise.all(
      parados.avisar.map(async (loja) => {
        if (!(await avisarDonaDoParado(loja, assunto))) return;
        const { error: erro } = await supabaseAdmin.rpc(anotar, { _shop_id: loja });
        if (erro) logger.error("[nota-fiscal] aviso não anotado", { codigo: erro.code });
      }),
    );
  }
  return { quantas: parados.quantas, falhas: 0 };
}

export type VoltaDasNotas = {
  feitas: number;
  falhas: number;
  presas: number;
  cancelamentosSemDefinicao: number;
};

export async function rodarNotasFiscais(): Promise<VoltaDasNotas> {
  const origem = enderecoDoMotor();
  // sem o motor ligado não há o que enviar; a nota pedida espera
  const [envio, cancelamentos] = origem
    ? await Promise.all([enviarAsDaVez(origem), cancelarAsDaVez(origem)])
    : [{ feitas: 0, falhas: 0 }, 0];
  const arquivos = origem ? await guardarArquivos(origem) : 0;
  const presas = await avisarDosParados("brizu_notas_presas", "brizu_nota_presa_avisada", "nota");
  const semDefinicao = await avisarDosParados(
    "brizu_cancelamentos_sem_definicao",
    "brizu_cancelamento_avisado",
    "cancelamento",
  );
  return {
    feitas: envio.feitas,
    falhas: envio.falhas + cancelamentos + arquivos + presas.falhas + semDefinicao.falhas,
    presas: presas.quantas,
    cancelamentosSemDefinicao: semDefinicao.quantas,
  };
}
