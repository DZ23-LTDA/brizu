import { isNotFound, isRedirect } from "@tanstack/react-router";

import {
  ehTextoDoBrizu,
  ERRO_PADRAO,
  lojaSoLeitura,
  mensagemDeErroParaTela,
} from "@/lib/comum/mensagem-de-erro";
import { logger } from "@/lib/infra/logger";

/**
 * O TanStack Start manda ao navegador o erro que a server function lançou, também em produção: do `Error`, a
 * mensagem; do objeto do Supabase, tudo, com `details` ("Key (phone)=(...)"). A tela limpa o texto, a resposta de
 * rede não. Aqui, num ponto só, passam as nossas frases e os nossos códigos; o resto vira a frase que a tela já
 * mostraria, e o original fica no log do servidor, com máscara.
 */

/** Recusa curta em inglês que o navegador reconhece: a do servidor e a de assumir ou devolver conversa, do banco. */
const RECUSA_CONHECIDA =
  /^((unauthorized|unavailable|forbidden)(: [a-z ,_-]{1,80})?|not authenticated|conversation (already assigned|is closed|not found|is assigned to another user))$/i;
/** "comissoes_mudaram", "JA_RECORRENTE", "rate_limited:30": nome nosso, sem número que possa ser dado de alguém. */
const CODIGO =
  /^(?=.{3,60}$)(?!.*\d{5})([A-Z]+|[a-z]+(_[a-z0-9]+)+|[A-Z][A-Z0-9]*(_[A-Z0-9]+)+)(:\d{1,4})?$/;

/** Nome de índice ou regra do banco parece código nosso, mas conta como é a tabela. */
const DO_BANCO = /_(uniq|pkey|fkey|idx|check)$/i;
/** SQLSTATE ("23505"), PostgREST ("PGRST116") ou código nosso. O resto do campo `code` não sai. */
const codigoConhecido = (codigo: string | undefined) =>
  codigo !== undefined &&
  (/^([A-Z0-9]{5}|PGRST\d{3})$/.test(codigo) || (CODIGO.test(codigo) && !DO_BANCO.test(codigo)));

/** Data, hora e valor em reais têm muitos algarismos e não são de ninguém. */
const DATA_HORA_OU_VALOR =
  /\d{2}\/\d{2}(\/\d{4})?|\d{4}-\d{2}-\d{2}|\d{1,2}[:h]\d{2}|R\$\s?[\d.,]+/g;
function temDadoPessoal(texto: string): boolean {
  const resto = texto.replace(DATA_HORA_OU_VALOR, "x");
  return semDadoPessoal(resto) !== resto;
}

function podeIr(mensagem: string): boolean {
  if (mensagem.length > 500 || temDadoPessoal(mensagem)) return false;
  if (CODIGO.test(mensagem)) return !DO_BANCO.test(mensagem);
  return RECUSA_CONHECIDA.test(mensagem) || ehTextoDoBrizu(mensagem);
}

/** A validação da entrada (Zod) vem como uma lista em JSON: vale a frase do primeiro campo. */
function fraseDaValidacao(mensagem: string): string | null {
  if (!mensagem.startsWith("[")) return null;
  try {
    const primeira = (JSON.parse(mensagem) as Array<{ message?: unknown }>)[0]?.message;
    return typeof primeira === "string" ? primeira : null;
  } catch {
    return null;
  }
}

/**
 * Onde o banco e o leitor de JSON repetem o que a pessoa escreveu, nome inclusive: a linha recusada, o valor que não
 * serve para o tipo e o trecho que não é JSON. Corta até o fim: o texto da pessoa pode ter aspas no meio.
 */
const VALOR_REPETIDO_NO_ERRO: Array<[RegExp, string]> = [
  [/(failing row contains )\(.*/is, "$1(•••)"],
  [
    /((?:input syntax|input value|out of range|malformed)\b[^"]{0,80}(?:"[^"]+"\.?)*: )".*/is,
    '$1"•••"',
  ],
  [/((?:value|token) )".*"( is (?:out of range|invalid))/is, '$1"•••"$2'],
  [/(unexpected [^"]{0,40}, )(?:\.\.\.)?".*/is, '$1"•••"'],
];

/**
 * Tira do texto o que dá para reconhecer: valor de coluna, o que o banco repete da pessoa, e-mail, número comprido,
 * chave e token. Nome solto numa frase não dá: o log do servidor continua sendo lugar restrito.
 */
export function semDadoPessoal(texto: string): string {
  return VALOR_REPETIDO_NO_ERRO.reduce(
    (t, [achar, por]) => t.replace(achar, por),
    texto.slice(0, 2000),
  )
    .replace(/\)=\((.*\)|.*)/s, ")=(•••)")
    .replace(/\b(sk|rk|pk|whsec|sb_secret)_[\w-]+|\beyJ[\w.-]+|\bbearer\s+\S+/gi, "•••")
    .replace(/[^\s"'<>(),;:]+@[^\s"'<>(),;:]+/g, "•••@•••")
    .replace(/\d(?:[^\p{L}\d]{0,3}\d){7,}/gu, "•••")
    .slice(0, 1000); // depois das trocas: o corte não parte um e-mail ao meio
}

function campo(erro: unknown, nome: string): string | undefined {
  const valor = erro !== null && typeof erro === "object" ? Reflect.get(erro, nome) : undefined;
  return typeof valor === "string" ? valor : undefined;
}

/** O texto que pode ir na resposta. Para a server function que devolve o erro no resultado, em vez de lançar. */
export function mensagemParaONavegador(erro: unknown): string {
  const original = typeof erro === "string" ? erro : (campo(erro, "message") ?? "");
  const mensagem = (fraseDaValidacao(original) ?? original).trim();
  // "forbidden" com a marca da loja em modo de leitura só no detalhe: o detalhe não vai, então a marca vai no lugar
  const soLeitura = lojaSoLeitura(erro) && !lojaSoLeitura(mensagem);
  if (podeIr(mensagem) && !soLeitura) return mensagem;
  logger.error("[server-fn] erro trocado antes de ir ao navegador", {
    tipo: erro instanceof Error ? erro.name : typeof erro,
    codigo: semDadoPessoal(campo(erro, "code") ?? ""),
    mensagem: semDadoPessoal(original),
    detalhe: semDadoPessoal(campo(erro, "details") ?? ""),
    dica: semDadoPessoal(campo(erro, "hint") ?? ""),
  });
  // a frase da equipe e a do cliente são diferentes: quem sabe qual usar é a tela
  if (lojaSoLeitura(erro)) return "shop_is_read_only";
  const frase = mensagemDeErroParaTela(erro);
  return frase === mensagem ? ERRO_PADRAO : frase;
}

/** O que uma server function lançou, limpo para a resposta. Chamado num ponto só, em src/start.ts. */
export function erroParaONavegador(erro: unknown): unknown {
  // não são erro: é assim que o roteador recebe a ida a outra página e o "não encontrado"
  if (erro instanceof Response || isRedirect(erro) || isNotFound(erro)) return erro;

  const message = mensagemParaONavegador(erro);
  // o código segue junto: há quem decida por ele. O que mais vier no erro (details, hint, causa) fica
  const codigo = campo(erro, "code");
  const limpo = codigoConhecido(codigo) ? { message, code: codigo } : { message };
  return erro instanceof Error || erro === null || typeof erro !== "object"
    ? Object.assign(new Error(message), limpo)
    : limpo;
}
