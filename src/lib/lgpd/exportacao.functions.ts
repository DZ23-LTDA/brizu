/**
 * Exportação dos dados do titular (LGPD art. 18, II e V: acesso e
 * portabilidade). Regras, conteúdo e limite em
 * supabase/migrations/20261124002480_brizu_exportacao_dados_do_titular.sql e,
 * no formato 2 (anamnese, fichas técnicas, fotos, conversas e Sofia),
 * 20261124002590_brizu_exportacao_completa_do_titular.sql.
 *
 *  - Fotos de antes e depois: o banco devolve o caminho no bucket privado em
 *    "arquivo_interno"; aqui ele vira link assinado de 24 horas e o caminho
 *    nunca sai (trocarArquivosPorLinks).
 *  - Não recebe parâmetro nenhum: o titular é SEMPRE a conta do JWT verificado
 *    (context.userId). Ninguém pede os dados de outra pessoa.
 *  - A função do banco só roda com service_role; ela aplica o limite (3 por
 *    hora) e registra o pedido em platform_audit_log (sem o conteúdo) na mesma
 *    transação. Falhou qualquer passo: nada sai.
 *  - O conteúdo nunca vai para o log.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";
import { MARCA } from "@/lib/infra/marca";
import { getClientIp } from "@/lib/infra/rate-limit.server";
import type { ArquivoDoTitular } from "@/lib/lgpd/arquivo-do-titular";

type ResultadoExportacao =
  | { resultado: "ok"; arquivo: ArquivoDoTitular }
  | { resultado: "limite"; tentarEmSegundos: number };

export const FALHA_EXPORTACAO =
  "Não conseguimos gerar seu arquivo agora. Tente de novo em instantes.";

function ehObjeto(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Lê a resposta da função do banco; formato inesperado lança (nada sai pela metade). */
export function lerResposta(resposta: unknown): ResultadoExportacao {
  if (!ehObjeto(resposta)) throw new Error(FALHA_EXPORTACAO);
  if (resposta.situacao === "limite") {
    const s = Number(resposta.tentar_em_segundos);
    return {
      resultado: "limite",
      tentarEmSegundos: Number.isFinite(s) && s > 0 ? Math.ceil(s) : 3600,
    };
  }
  if (
    resposta.situacao === "ok" &&
    ehObjeto(resposta.arquivo) &&
    ehObjeto(resposta.arquivo.sobre)
  ) {
    const arquivo = resposta.arquivo as ArquivoDoTitular;
    const sobre = resposta.arquivo.sobre as ArquivoDoTitular;
    // contato do Brizu: uma fonte só (marca.ts), para quem precisar pedir algo
    return {
      resultado: "ok",
      arquivo: { ...arquivo, sobre: { ...sobre, contato_brizu: MARCA.emailContato } },
    };
  }
  throw new Error(FALHA_EXPORTACAO);
}

/** Validade dos links das fotos (o arquivo avisa quando expiram). */
export const VALIDADE_DO_LINK_SEGUNDOS = 24 * 60 * 60;
const BUCKET_DAS_FOTOS = "before-after";
const SEM_LINK_AGORA =
  "Não foi possível gerar o link desta foto agora. Gere um arquivo novo mais tarde ou peça a foto à loja.";
const FORA_DA_PASTA_DA_LOJA =
  "O arquivo desta foto não está guardado na pasta da loja no Brizu: peça a foto à loja.";

/** <loja>/<ficha da própria foto>/...: o banco confere a loja e a ficha; aqui de novo a ficha. */
function caminhoDaFicha(caminho: unknown, fichaId: unknown): caminho is string {
  if (!caminhoValido(caminho) || typeof fichaId !== "string") return false;
  const partes = caminho.split("/");
  // <loja>/<ficha>/<arquivo>: a pasta da ficha e um nome de arquivo
  return partes.length >= 3 && partes[1] === fichaId && partes[partes.length - 1] !== "";
}

/** Assina caminhos de um bucket privado; devolve um link por caminho (ou null). */
type CriarLinks = (caminhos: string[]) => Promise<(string | null)[]>;

/** Pasta da loja (uuid) + resto só com [A-Za-z0-9._/-], sem subir de pasta nem barra dupla. */
function caminhoValido(caminho: unknown): caminho is string {
  return (
    typeof caminho === "string" &&
    caminho.length <= 1024 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[A-Za-z0-9._/-]+$/i.test(
      caminho,
    ) &&
    !caminho.includes("..") &&
    !caminho.includes("//")
  );
}

const HOSTS_DO_PC = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * O link é o que o Storage do PRÓPRIO projeto assina para ESTE caminho:
 * mesma origem do SUPABASE_URL configurado, rota de assinatura do bucket das
 * fotos com exatamente este caminho, com token e sem credencial na URL. Só
 * HTTPS (o token não viaja aberto); HTTP só quando o Supabase é o do PC.
 * Qualquer outra coisa (host de terceiro, outra foto, outro bucket) é recusada.
 */
export function linkSeguro(
  link: unknown,
  origemDoStorage: string,
  caminho: string,
): link is string {
  if (typeof link !== "string") return false;
  try {
    const u = new URL(link);
    const origem = new URL(origemDoStorage);
    const local = HOSTS_DO_PC.has(u.hostname) || u.hostname.endsWith(".localhost");
    return (
      (u.protocol === "https:" || (u.protocol === "http:" && local)) &&
      u.origin === origem.origin &&
      u.username === "" &&
      u.password === "" &&
      decodeURIComponent(u.pathname) ===
        `${origem.pathname.replace(/\/+$/, "")}/storage/v1/object/sign/${BUCKET_DAS_FOTOS}/${caminho}` &&
      !!u.searchParams.get("token")
    );
  } catch {
    return false;
  }
}

const TETO_DE_NOS_POR_FOTO = 10_000;

/**
 * Há "arquivo_interno" em qualquer nível deste valor? Busca iterativa (sem
 * recursão: JSON muito aninhado não estoura a pilha) e com teto de nós; passou
 * do teto, responde "sim" e a exportação falha fechada, sem expor nada. As
 * fotos que o banco monta são rasas: o teto só pega dado fora do formato.
 */
function temCaminhoInterno(v: unknown): boolean {
  const pilha: unknown[] = [v];
  let empilhados = 1;
  // conta cada filho AO empilhar (sem spread): nem array largo nem objeto
  // largo passam do teto antes de serem contados
  const empilhar = (filho: unknown): boolean => {
    if (++empilhados > TETO_DE_NOS_POR_FOTO) return false;
    pilha.push(filho);
    return true;
  };
  while (pilha.length > 0) {
    const atual = pilha.pop();
    if (Array.isArray(atual)) {
      for (const filho of atual) if (!empilhar(filho)) return true;
    } else if (ehObjeto(atual)) {
      if (Object.hasOwn(atual, "arquivo_interno")) return true;
      for (const chave in atual) {
        if (Object.hasOwn(atual, chave) && !empilhar(atual[chave])) return true;
      }
    }
  }
  return false;
}

/**
 * Troca o "arquivo_interno" de cada foto (caminho no bucket privado, vindo do
 * banco) por um link assinado de 24 horas. O caminho NUNCA sai: a foto sem
 * link recebe um aviso. Arquivo no formato 1 (sem "fotos") volta igual.
 */
export async function trocarArquivosPorLinks(
  arquivo: ArquivoDoTitular,
  criarLinks: CriarLinks,
  origemDoStorage: string | undefined,
  agora: Date = new Date(),
): Promise<ArquivoDoTitular> {
  const fotos = arquivo.fotos;
  if (!Array.isArray(fotos)) return arquivo;

  const caminhos: string[] = [];
  for (const f of fotos) {
    if (!ehObjeto(f) || !ehObjeto(f.arquivo_interno)) continue;
    const { bucket, caminho } = f.arquivo_interno;
    if (bucket === BUCKET_DAS_FOTOS && caminhoDaFicha(caminho, f.ficha_id)) caminhos.push(caminho);
  }

  const links = new Map<string, string>();
  // sem a origem configurada não há como conferir o link: nenhuma foto ganha link
  if (caminhos.length > 0 && !origemDoStorage) {
    logger.error("[lgpd-exportacao] SUPABASE_URL ausente: fotos sem link", {
      fotos: caminhos.length,
    });
  }
  if (caminhos.length > 0 && origemDoStorage) {
    try {
      const unicos = [...new Set(caminhos)];
      const assinados = await criarLinks(unicos);
      unicos.forEach((c, i) => {
        const link = assinados[i];
        if (linkSeguro(link, origemDoStorage, c)) links.set(c, link);
      });
      const recusados = assinados.filter((l) => typeof l === "string").length - links.size;
      if (recusados > 0) {
        // sem o caminho nem o link: só a contagem (configuração do Storage a conferir)
        logger.error("[lgpd-exportacao] links recusados pela conferência", { recusados });
      }
    } catch {
      // sem link: cada foto recebe o aviso; o resto do arquivo sai igual
      logger.error("[lgpd-exportacao] links das fotos falharam", { fotos: caminhos.length });
    }
  }
  const expira = new Date(agora.getTime() + VALIDADE_DO_LINK_SEGUNDOS * 1000).toISOString();

  const novas = fotos.map((f) => {
    if (!ehObjeto(f) || !("arquivo_interno" in f)) return f;
    const { arquivo_interno: interno, ...resto } = f;
    if (interno === null) {
      return resto.origem === "antes_e_depois"
        ? { ...resto, arquivo: FORA_DA_PASTA_DA_LOJA }
        : resto;
    }
    const caminho = ehObjeto(interno) ? interno.caminho : undefined;
    const valido =
      ehObjeto(interno) &&
      interno.bucket === BUCKET_DAS_FOTOS &&
      caminhoDaFicha(caminho, f.ficha_id);
    const link = valido ? links.get(caminho) : undefined;
    return link
      ? { ...resto, link, link_expira_em: expira }
      : { ...resto, arquivo: valido ? SEM_LINK_AGORA : FORA_DA_PASTA_DA_LOJA };
  });

  const resultado: ArquivoDoTitular = { ...arquivo, fotos: novas };
  // trava final: nenhuma foto sai com o caminho interno, em nenhum nível (um
  // formato futuro do banco que o aninhe não passa). Só as fotos: um
  // "arquivo_interno" digitado em outro campo livre não derruba a exportação.
  if (novas.some(temCaminhoInterno)) throw new Error(FALHA_EXPORTACAO);
  return resultado;
}

const O_QUE_FOI_USADO: Record<string, string> = {
  conta: "sua conta",
  email: "seu e-mail confirmado",
  telefone: "seu telefone confirmado",
};

/** O registro do teste grátis entra no arquivo dizendo que existe e até quando, nunca o resumo guardado. */
export function comRegistroDoTeste(
  arquivo: ArquivoDoTitular,
  registros: { dado: string; usado_em: string; guardado_ate: string }[],
): ArquivoDoTitular {
  return {
    ...arquivo,
    teste_gratis: {
      o_que_e:
        "O teste grátis vale uma vez por responsável. Para conferir isso, o Brizu guarda por 24 meses um código que não permite recuperar o dado original. Aqui aparece só o que esta conta registrou; sobre outro registro ligado ao seu e-mail, telefone ou documento, fale com a equipe do Brizu. Se a contestação de um pagamento do plano for perdida, guarda também, por 24 meses, um código do documento e do cartão, do mesmo tipo.",
      registros: registros.map((r) => ({
        feito_com: O_QUE_FOI_USADO[r.dado] ?? r.dado,
        usado_em: r.usado_em,
        guardado_ate: r.guardado_ate,
      })),
    },
  };
}

type NotasLidas = {
  ok: boolean;
  notas: {
    estabelecimento: string;
    numero: string | null;
    emitida_em: string;
    dia_do_servico: string;
    valor_centavos: number;
    estado: string;
    nome_na_nota: string | null;
    cpf_ou_cnpj: string | null;
  }[];
  downloads: string[];
};

/** As notas de verdade (as de teste não saem do banco) e quando esta conta baixou arquivos de nota. */
export function comNotasFiscais(arquivo: ArquivoDoTitular, lidas: NotasLidas): ArquivoDoTitular {
  return {
    ...arquivo,
    notas_fiscais: {
      o_que_e:
        "Notas fiscais dos seus atendimentos. O XML e o PDF você baixa no Brizu, em Histórico. O registro de quem baixou arquivos de nota é guardado por 12 meses; aqui aparecem só os downloads feitos por esta conta.",
      notas: lidas.notas.map((n) => ({
        loja: n.estabelecimento,
        numero: n.numero ?? "número não disponível",
        emitida_em: n.emitida_em,
        dia_do_servico: n.dia_do_servico,
        valor_centavos: n.valor_centavos,
        situacao: n.estado,
        nome_na_nota: n.nome_na_nota ?? "não informado",
        cpf_ou_cnpj_na_nota: n.cpf_ou_cnpj ?? "não informado",
      })),
      downloads_feitos_por_voce: { quantos: lidas.downloads.length, quando: lidas.downloads },
    },
  };
}

const LOTE_DE_LINKS = 100;

/** Assina em lotes de 100: um lote que falha deixa só as fotos dele sem link. */
async function linksDoBucket(caminhos: string[]): Promise<(string | null)[]> {
  const porCaminho = new Map<string, string | null>();
  for (let i = 0; i < caminhos.length; i += LOTE_DE_LINKS) {
    const lote = caminhos.slice(i, i + LOTE_DE_LINKS);
    try {
      const { data, error } = await supabaseAdmin.storage
        .from(BUCKET_DAS_FOTOS)
        .createSignedUrls(lote, VALIDADE_DO_LINK_SEGUNDOS);
      if (error || !data) throw new Error("links");
      for (const d of data) if (d.path) porCaminho.set(d.path, d.error ? null : d.signedUrl);
    } catch {
      logger.error("[lgpd-exportacao] um lote de links das fotos falhou", { fotos: lote.length });
    }
  }
  return caminhos.map((c) => porCaminho.get(c) ?? null);
}

export const baixarMeusDados = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<ResultadoExportacao> => {
    const { userId, supabase } = context;
    // aparelho a confirmar (20261124003496): só o que ele enxerga, sem gastar os pedidos da pessoa. null = o arquivo inteiro
    const parcial = await supabaseAdmin.rpc("brizu_exportar_deste_aparelho", {
      _user_id: userId,
      _sessao: String(context.claims.session_id ?? ""),
    });
    if (parcial.error) {
      logger.error("[lgpd-exportacao] a função do aparelho falhou", { codigo: parcial.error.code });
      throw new Error(FALHA_EXPORTACAO);
    }
    if (parcial.data !== null) return lerResposta(parcial.data);

    let ip: string | undefined;
    let navegador: string | undefined;
    try {
      const req = getRequest();
      const v = getClientIp(req);
      ip = v === "unknown" ? undefined : v;
      navegador = req.headers.get("user-agent") ?? undefined;
    } catch {
      /* sem cabeçalhos: o registro sai sem IP e navegador */
    }

    // antes da exportação: se falhar, não gasta um dos pedidos da hora
    const teste = await supabaseAdmin.rpc("brizu_registro_do_teste_gratis", { _user_id: userId });
    if (teste.error) {
      logger.error("[lgpd-exportacao] registro do teste grátis falhou", {
        codigo: teste.error.code,
      });
      throw new Error(FALHA_EXPORTACAO);
    }
    // com a sessão da pessoa: a função não responde ao servidor nem ao suporte
    const notas = await supabase.rpc("brizu_minhas_notas", { _com_downloads: true });
    const lidas = notas.data as unknown as NotasLidas | null;
    if (notas.error || !lidas?.ok) {
      logger.error("[lgpd-exportacao] notas fiscais falharam", { codigo: notas.error?.code });
      throw new Error(FALHA_EXPORTACAO);
    }
    const { data, error } = await supabaseAdmin.rpc("exportar_dados_do_titular", {
      _user_id: userId,
      ...(ip ? { _ip: ip } : {}),
      ...(navegador ? { _user_agent: navegador } : {}),
    });
    if (error) {
      // só o código do banco: a mensagem pode ecoar valores (achado do DeepSeek)
      logger.error("[lgpd-exportacao] a função do banco falhou", { codigo: error.code });
      throw new Error(FALHA_EXPORTACAO);
    }
    let lida: ResultadoExportacao;
    try {
      lida = lerResposta(data);
    } catch (e) {
      logger.error("[lgpd-exportacao] resposta fora do formato");
      throw e;
    }
    if (lida.resultado !== "ok") return lida;
    return {
      resultado: "ok",
      arquivo: await trocarArquivosPorLinks(
        comNotasFiscais(comRegistroDoTeste(lida.arquivo, teste.data), lidas),
        linksDoBucket,
        lerAmbiente("SUPABASE_URL"),
      ),
    };
  });
