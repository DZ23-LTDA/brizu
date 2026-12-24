/**
 * Prova de posse em lote (B2, migração 20261124003122).
 *
 * A migração deixa toda linha de WhatsApp da Meta que já existe "a confirmar", e o webhook só entrega
 * mensagem para linha com posse provada. Esta rotina, chamada pelo operador logo depois da migração
 * (roteiro de deploy, item 1.36), prova de uma vez as linhas que já têm token salvo: para cada linha
 * "a confirmar", usa o token da PRÓPRIA loja e pergunta à Meta, com a mesma função do salvar
 * (provarPosseDoNumeroMeta), se aquele phone_number_id está no WABA do token. Se está, grava a posse
 * como o salvar grava. Se não, a linha continua "a confirmar" e entra no relatório com o motivo.
 *
 * - Reexecutável e idempotente: só lê linhas sem posse; a gravação só vale se a linha não mudou desde a
 *   leitura (updated_at) e ainda está sem posse, então rodar duas vezes, ou junto com uma dona salvando,
 *   não cobre nada.
 * - Ritmo: uma loja por vez, com pausa entre as chamadas, e um lote por chamada (o operador segue o
 *   cursor `proximo`). Três respostas seguidas sem conclusão da Meta (fora do ar ou limite estourado)
 *   param o lote, com o cursor no ponto de retomada.
 * - Sigilo: o relatório e o log levam a loja, o motivo e só os 4 últimos dígitos do número; o token
 *   nunca sai daqui (vai só no cabeçalho da chamada à Meta, dentro da função de prova).
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import { decryptSecret } from "@/lib/infra/secrets.server";
import { provarPosseDoNumeroMeta, type MotivoSemPosse } from "./posse-do-numero-meta.server";

export type MotivoDaLinhaAConfirmar =
  | MotivoSemPosse
  /** há envelope cifrado, mas ele não decifra (chave de segredos trocada ou perdida) */
  | "token_ilegivel"
  /** a linha mudou (ou foi provada por outro caminho) enquanto a Meta respondia: nada foi gravado */
  | "mudou_durante";

export type LinhaAConfirmar = { shopId: string; numero: string; motivo: MotivoDaLinhaAConfirmar };

export type RelatorioDaProvaEmLote = {
  /** linhas lidas neste lote */
  conferidas: number;
  provadas: number;
  /** as que continuam "a confirmar", com o motivo (sem token, número só com os 4 últimos dígitos) */
  aConfirmar: LinhaAConfirmar[];
  /**
   * cursor para a próxima chamada. Lote completo: null quando não há mais linhas. Lote interrompido
   * pela Meta: o ponto de retomada (null = do começo), para chamar de novo depois de alguns minutos.
   */
  proximo: string | null;
  /** o lote parou cedo porque a Meta deixou de responder (fora do ar ou limite estourado) */
  interrompidaPelaMeta: boolean;
  /**
   * alguma loja desta chamada ficou a confirmar por falha passageira (indisponivel ou mudou_durante): o
   * cursor segue adiante, então quem chama faz uma nova passada do começo ao terminar a varredura,
   * para essas lojas terem nova tentativa antes de a prova ser dada por concluída
   */
  voltarDoComeco: boolean;
  /**
   * Pendência conhecida, não tratada aqui: quantas linhas de WhatsApp da Meta ainda guardam o token em
   * texto puro em secret_refs (linha antiga, até a dona salvar de novo). Só a contagem; null se a
   * contagem falhou. A prova não move credencial de lugar.
   */
  comTokenEmTextoPuro: number | null;
};

type LinhaLida = {
  id: string;
  shop_id: string;
  config: unknown;
  secret_refs: unknown;
  credentials_enc: unknown;
  updated_at: string | null;
};

export const LIMITE_PADRAO = 25;
export const LIMITE_MAXIMO = 25;
/**
 * Tempo de uma chamada: passou disso, nenhuma consulta nova à Meta começa (só a que já estava no ar
 * termina, em até 10 s) e o lote devolve o cursor; a requisição fica perto de 50 s, sem estourar o
 * tempo do proxy.
 */
export const ORCAMENTO_PADRAO_MS = 40_000;

/** Consulta à Meta recusada antes de sair porque o orçamento da chamada acabou. */
class OrcamentoEsgotado extends Error {}
export const PAUSA_PADRAO_MS = 500;
/** respostas seguidas sem conclusão da Meta que param o lote */
const SEGUIDAS_SEM_RESPOSTA = 3;

const texto = (valor: unknown, chave: string): string | null => {
  if (typeof valor !== "object" || valor === null || Array.isArray(valor)) return null;
  const campo = (valor as Record<string, unknown>)[chave];
  return typeof campo === "string" && campo.length > 0 ? campo : null;
};

/** só os 4 últimos dígitos: dá para a equipe achar a linha sem expor o número no relatório */
export const numeroMascarado = (id: string | null) => (id ? `…${id.slice(-4)}` : "…");

/** O token da própria loja: o cifrado (credentials_enc) ou, na linha antiga, o de secret_refs. */
async function tokenDaLoja(
  linha: LinhaLida,
): Promise<{ token: string | null } | { ilegivel: true }> {
  const envelope = texto(linha.credentials_enc, "accessToken");
  if (envelope) {
    const token = await decryptSecret(envelope).catch(() => null);
    return token ? { token } : { ilegivel: true };
  }
  return { token: texto(linha.secret_refs, "access_token") };
}

const esperarDeVerdade = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function provarPosseEmLote(opcoes: {
  /** usuário da plataforma que pediu (fica em phone_ownership_verified_by); null = rotina do serviço */
  executadoPor: string | null;
  /** cursor devolvido pela chamada anterior (id da linha); ausente = do começo */
  depois?: string | null;
  limite?: number;
  pausaMs?: number;
  fetchImpl?: typeof fetch;
  esperar?: (ms: number) => Promise<void>;
  orcamentoMs?: number;
  agora?: () => number;
}): Promise<RelatorioDaProvaEmLote> {
  const limite = Math.min(Math.max(Math.trunc(opcoes.limite ?? LIMITE_PADRAO), 1), LIMITE_MAXIMO);
  const pausaMs = Math.max(opcoes.pausaMs ?? PAUSA_PADRAO_MS, 0);
  const esperar = opcoes.esperar ?? esperarDeVerdade;
  const agora = opcoes.agora ?? Date.now;
  const inicio = agora();
  const orcamentoMs = opcoes.orcamentoMs ?? ORCAMENTO_PADRAO_MS;

  let consulta = supabaseAdmin
    .from("integration_providers")
    .select("id, shop_id, config, secret_refs, credentials_enc, updated_at")
    .eq("kind", "whatsapp")
    .eq("provider", "cloud_api")
    // só as ligadas (as que o webhook entrega); a desligada prova ao ser salva de novo
    .eq("enabled", true)
    .is("phone_ownership_verified_at", null)
    .neq("config->>phone_number_id", "");
  if (opcoes.depois) consulta = consulta.gt("id", opcoes.depois);
  const { data, error } = await consulta.order("id").limit(limite);
  if (error) throw new Error(`prova_em_lote_leitura: ${error.message}`);
  const linhas = (data ?? []) as LinhaLida[];

  const relatorio: RelatorioDaProvaEmLote = {
    conferidas: 0,
    provadas: 0,
    aConfirmar: [],
    proximo: null,
    interrompidaPelaMeta: false,
    voltarDoComeco: false,
    comTokenEmTextoPuro: null,
  };
  // ponto de retomada: a última linha antes da sequência de respostas sem conclusão
  let retomarDepois: string | null = opcoes.depois ?? null;
  let seguidasSemResposta = 0;
  let parouPeloTempo = false;

  for (const [i, linha] of linhas.entries()) {
    if (i > 0 && agora() - inicio >= orcamentoMs) {
      // passou do tempo: o cursor é a última linha lida; as sem resposta já estão no relatório
      parouPeloTempo = true;
      relatorio.proximo = i > 0 ? linhas[i - 1]!.id : (opcoes.depois ?? null);
      break;
    }
    if (i > 0 && pausaMs > 0) await esperar(pausaMs);
    relatorio.conferidas++;
    const phoneNumberId = texto(linha.config, "phone_number_id");
    const numero = numeroMascarado(phoneNumberId);
    const pendente = (motivo: MotivoDaLinhaAConfirmar) => {
      relatorio.aConfirmar.push({ shopId: linha.shop_id, numero, motivo });
      if (motivo === "indisponivel" || motivo === "mudou_durante") relatorio.voltarDoComeco = true;
      logger.warn("[meta-posse-lote] linha continua a confirmar", {
        shopId: linha.shop_id,
        numero,
        motivo,
      });
    };

    const lido = await tokenDaLoja(linha);
    if ("ilegivel" in lido) {
      pendente("token_ilegivel");
      seguidasSemResposta = 0;
      retomarDepois = linha.id;
      continue;
    }
    // da segunda loja em diante, página nova da Meta não começa depois do orçamento: a loja fica
    // para a próxima chamada (o cursor volta para a anterior), sem entrar no relatório
    let estourou = false;
    const fetchBase = opcoes.fetchImpl ?? fetch;
    const fetchNoOrcamento: typeof fetch = (url, init) => {
      if (i > 0 && agora() - inicio >= orcamentoMs) {
        estourou = true;
        return Promise.reject(new OrcamentoEsgotado());
      }
      return fetchBase(url, init);
    };
    const prova = await provarPosseDoNumeroMeta(
      {
        phoneNumberId: phoneNumberId ?? "",
        wabaId: texto(linha.config, "waba_id"),
        accessToken: lido.token,
      },
      fetchNoOrcamento,
    );
    if (estourou) {
      parouPeloTempo = true;
      relatorio.conferidas--;
      relatorio.proximo = i > 0 ? linhas[i - 1]!.id : (opcoes.depois ?? null);
      break;
    }

    if (!prova.ok) {
      pendente(prova.motivo);
      if (prova.motivo === "indisponivel") {
        seguidasSemResposta++;
        if (seguidasSemResposta >= SEGUIDAS_SEM_RESPOSTA) {
          relatorio.interrompidaPelaMeta = true;
          break;
        }
      } else {
        seguidasSemResposta = 0;
        retomarDepois = linha.id;
      }
      continue;
    }

    seguidasSemResposta = 0;
    retomarDepois = linha.id;
    const filtro = supabaseAdmin
      .from("integration_providers")
      .update({
        phone_ownership_verified_at: new Date().toISOString(),
        phone_ownership_waba_id: prova.wabaId,
        phone_ownership_verified_by: opcoes.executadoPor,
      })
      .eq("id", linha.id)
      .is("phone_ownership_verified_at", null);
    const gravacao = await (
      linha.updated_at === null
        ? filtro.is("updated_at", null)
        : filtro.eq("updated_at", linha.updated_at)
    ).select("id");
    if (gravacao.error) throw new Error(`prova_em_lote_gravacao: ${gravacao.error.message}`);
    if ((gravacao.data ?? []).length === 0) pendente("mudou_durante");
    else relatorio.provadas++;
  }

  // interrompido: o cursor é o ponto de retomada (null = do começo); quem chama espera alguns minutos
  // e chama de novo com ele
  if (!parouPeloTempo) {
    relatorio.proximo = relatorio.interrompidaPelaMeta
      ? retomarDepois
      : linhas.length === limite
        ? linhas[linhas.length - 1]!.id
        : null;
  }
  const legado = await supabaseAdmin
    .from("integration_providers")
    .select("id", { count: "exact", head: true })
    .eq("kind", "whatsapp")
    .eq("provider", "cloud_api")
    // token vazio ou ausente não conta (no PostgREST, neq também deixa o nulo de fora)
    .neq("secret_refs->>access_token", "");
  relatorio.comTokenEmTextoPuro = legado.error ? null : (legado.count ?? 0);
  logger.info("[meta-posse-lote] lote concluído", {
    comTokenEmTextoPuro: relatorio.comTokenEmTextoPuro,
    conferidas: relatorio.conferidas,
    provadas: relatorio.provadas,
    aConfirmar: relatorio.aConfirmar.length,
    interrompidaPelaMeta: relatorio.interrompidaPelaMeta,
    temProximo: relatorio.proximo !== null,
  });
  return relatorio;
}
