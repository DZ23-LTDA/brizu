/**
 * Texto de erro para a TELA. O erro do banco (PostgREST/Postgres) chega em
 * inglês e técnico ("new row violates row-level security policy …") e não deve
 * aparecer para quem usa o Brizu: esta função devolve sempre português.
 *
 * Regras, nesta ordem:
 * 1. marcadores estáveis de loja sem escrita (política `dz23_write_gate`,
 *    exceções `shop_read_only`, `plano_sem_escrita`…) viram o aviso do modo de
 *    leitura — casa o marcador, nunca a prosa do banco, que muda com a versão e
 *    o idioma (`lc_messages`);
 *    e a recusa do limite do plano (`limite_de_profissionais`) e a da conta sem e-mail viram os avisos próprios delas;
 * 2. sessão vencida vira "entre de novo";
 * 3. falta de permissão (42501 ou RLS sem marcador) vira "sem permissão";
 * 4. queda de rede vira "sem conexão";
 * 5. texto técnico do banco (nas duas línguas), inglês ou código cru vira o
 *    `padrao` da tela;
 * 6. o que sobra é mensagem escrita pelo próprio Brizu, em português: passa como está.
 *
 * Erro do Supabase Auth com código conhecido usa a frase de
 * `erro-de-autenticacao` ("E-mail ou senha incorretos.", "Senha fraca…").
 *
 * Só muda o texto mostrado. Quem decide pelo código do erro (marcadores
 * conferidos antes, como em `agenda-acoes`) continua lendo o erro original.
 */

import { MENSAGEM_DURACAO_ZERO } from "@/lib/agenda/expediente/horario-valido";
import {
  AVISO_RESGATE_EM_ANDAMENTO,
  AVISO_SAIDA_EM_ANDAMENTO,
  RECUSA_POR_RESGATE,
  RECUSA_POR_SAIDA,
} from "@/lib/conta/aviso-de-resgate";
import { AVISO_CONTA_SEM_EMAIL, RECUSA_SEM_EMAIL } from "@/lib/conta/email-verdadeiro";
import { mensagemConhecidaDeAuth } from "@/lib/conta/erro-de-autenticacao";

/** vale para a dona e para a equipe: diz o motivo e quem resolve; o botão vem de regularizar-nos-avisos */
export const AVISO_CONTA_SO_LEITURA =
  "O plano precisa ser regularizado pela dona. Até lá, só dá para encerrar o que já existe.";
/** a mesma recusa, para quem não é da loja (cliente no agendamento e no check-in) */
const AVISO_LOJA_SEM_ALTERACOES_PUBLICO =
  "O estabelecimento não está aceitando agendamentos nem alterações pelo site agora. Fale com o estabelecimento.";
export const AVISO_SESSAO_VENCIDA = "Sua sessão expirou. Entre de novo para continuar.";
export const AVISO_SEM_PERMISSAO = "Você não tem permissão para fazer isso neste estabelecimento.";
/** a equipe do Brizu dentro da conta de outra pessoa (item 1.165) */
const AVISO_SUPORTE_NAO_PODE =
  "O acesso do suporte não permite fazer isso. Só a própria pessoa pode, na conta dela.";
/** a trava das credenciais enquanto o suporte está dentro da conta (item 1.165) */
const AVISO_SUPORTE_ABERTO =
  "A equipe do Brizu está na sua conta agora. Encerre o acesso em Acessos do suporte e tente de novo.";
export const AVISO_LIMITE_DE_PROFISSIONAIS =
  "Seu plano não permite mais um profissional ativo. Desative alguém ou mude de plano.";
export const AVISO_SEM_CONEXAO = "Sem conexão com o servidor. Confira a internet e tente de novo.";
export const ERRO_PADRAO = "Não foi possível concluir. Tente de novo.";

const MARCAS_SO_LEITURA =
  /dz23_write_gate|shop_read_only|shop_is_read_only|plano_sem_escrita|LOJA_SOMENTE_LEITURA/i;
const MARCAS_LIMITE_DE_PROFISSIONAIS = /\blimite_de_profissionais\b/;
const MARCAS_DURACAO_ZERO =
  /business_hours_duracao_check|expediente_duracao_zero|(^|\s)BH422(\s|$)/i;
const MARCAS_SESSAO =
  /(^|\s)Unauthorized|JWT expired|invalid JWT|nao_autenticado|SEM_SESSAO|SESSAO_EXPIRADA|sessão guardada sem token/i;
// o banco pode responder em português (`lc_messages`): as duas línguas
const MARCAS_SEM_PERMISSAO =
  /row-level security|permission denied|^forbidden\b|segurança (a nível )?de linha|permissão negada/i;
const MARCAS_REDE = /Failed to fetch|NetworkError|Load failed|fetch failed|ERR_NETWORK/i;
const TEXTO_TECNICO =
  /violates|duplicate key|null value in column|does not exist|invalid input|PGRST\d+|Could not find|out of range|value too long|syntax error|schema cache|relation "|column "|constraint|timeout|\[object Object\]|Internal Server Error|Supabase|JSON|rows? returned|deadlock|connection refused|ECONN[A-Z]+|viola a restrição|chave duplicada|valor nulo na coluna|erro de sintaxe|valor muito longo|character varying|divisão por zero|fora do intervalo|tabela "|relação "|coluna "/i;
/**
 * Palavras de mensagem em inglês (biblioteca, provedor, runtime). Com alguma
 * delas e nenhuma marca de português, o texto vira o `padrao`.
 */
const INGLES =
  /\b(the|is|are|was|not|failed|failure|error|invalid|cannot|unable|could|must|required|missing|unexpected|denied|forbidden|found|already|request|requests|response|with|for|too|many|limit|exceeded|unavailable|service|timed|out|defined|undefined|null|try|again|please|unknown|server|network|abort|aborted|has|have|expired|token|session|user|password|email|code|exists|does|did|was|were|be|been|wrong|bad|denied|allowed|only|you|your|this|that|of|to|in|on|at|an)\b/i;
const PORTUGUES =
  /[ãõáéíóúâêôçà]|\b(nao|de|da|das|dos|para|uma|esse|essa|este|esta|pelo|pela|seu|sua|foi|mais|sem|tempo|resgate|pagamento|recusad[oa]|bloquead[oa]|arquivo|cliente|loja|agendamento|convite|expirad[oa]|tente|novamente)\b/i;
/** código cru: "internal_error", "42501", "invite_not_found" */
const CODIGO_CRU = /^(\d+|[a-z0-9]+(_[a-z0-9]+)+)$/i;

type Desmontado = { texto: string; codigo: string; extra: string };

function desmontar(erro: unknown): Desmontado {
  if (typeof erro === "string") return { texto: erro, codigo: "", extra: "" };
  if (erro !== null && typeof erro === "object") {
    const o = erro as { message?: unknown; code?: unknown; details?: unknown; hint?: unknown };
    const texto = typeof o.message === "string" ? o.message : "";
    const codigo = typeof o.code === "string" ? o.code : "";
    const extra = [o.details, o.hint].filter((v) => typeof v === "string").join(" ");
    return { texto, codigo, extra };
  }
  return { texto: "", codigo: "", extra: "" };
}

/** Frase escrita pelo próprio Brizu, em português e sem texto técnico? */
export function ehTextoDoBrizu(texto: string): boolean {
  if (TEXTO_TECNICO.test(texto) || CODIGO_CRU.test(texto)) return false;
  // sem palavra que marque o português ("Muitas tentativas. Aguarde um instante."): frase inteira, sem dado
  return PORTUGUES.test(texto) || (!INGLES.test(texto) && /^[A-ZÀ-Ú][^\d@"'=]*[.!?]$/.test(texto));
}

/** O erro é a recusa de loja em modo de leitura? */
export function lojaSoLeitura(erro: unknown): boolean {
  const { texto, codigo, extra } = desmontar(erro);
  return MARCAS_SO_LEITURA.test(`${codigo} ${texto} ${extra}`);
}

export function mensagemDeErroParaTela(
  erro: unknown,
  padrao: string = ERRO_PADRAO,
  opcoes: { publico?: boolean } = {},
): string {
  const { texto, codigo, extra } = desmontar(erro);
  const tudo = `${texto} ${extra}`;
  const deAuth = mensagemConhecidaDeAuth(codigo);
  if (deAuth) return deAuth;
  // F20: horário de funcionamento com abertura igual ao fechamento (CHECK do banco ou a recusa da RPC)
  if (MARCAS_DURACAO_ZERO.test(`${codigo} ${tudo}`)) return MENSAGEM_DURACAO_ZERO;
  if (MARCAS_SO_LEITURA.test(`${codigo} ${tudo}`))
    return opcoes.publico ? AVISO_LOJA_SEM_ALTERACOES_PUBLICO : AVISO_CONTA_SO_LEITURA;
  if (texto.includes(RECUSA_SEM_EMAIL)) return AVISO_CONTA_SEM_EMAIL;
  if (texto.includes(RECUSA_POR_RESGATE)) return AVISO_RESGATE_EM_ANDAMENTO;
  if (texto.includes(RECUSA_POR_SAIDA)) return AVISO_SAIDA_EM_ANDAMENTO;
  if (/\bsuporte_nao_pode\b/.test(texto)) return AVISO_SUPORTE_NAO_PODE;
  if (/\bsuporte_aberto\b/.test(texto)) return AVISO_SUPORTE_ABERTO;
  if (MARCAS_LIMITE_DE_PROFISSIONAIS.test(texto)) return AVISO_LIMITE_DE_PROFISSIONAIS;
  if (MARCAS_SESSAO.test(`${codigo} ${texto}`) || codigo === "PGRST301" || codigo === "PGRST303")
    return AVISO_SESSAO_VENCIDA;
  if (codigo === "42501" || MARCAS_SEM_PERMISSAO.test(tudo)) return AVISO_SEM_PERMISSAO;
  if (MARCAS_REDE.test(texto)) return AVISO_SEM_CONEXAO;
  const limpo = texto.trim();
  // a frase geral do servidor (erro-para-o-navegador) não diz mais que a da tela
  if (!limpo || limpo === ERRO_PADRAO) return padrao;
  if (TEXTO_TECNICO.test(limpo) || CODIGO_CRU.test(limpo)) return padrao;
  if (INGLES.test(limpo) && !PORTUGUES.test(limpo)) return padrao;
  return limpo;
}
