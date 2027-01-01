/**
 * Ficha do cliente editada pela EQUIPE da loja (PLANO-BRIZU R62, onda 1).
 *
 * A equipe (dona, administração, gerência, recepção) muda nome, e-mail,
 * aniversário e observações. Telefone e conta ficam de fora: a troca de
 * telefone tem fluxo próprio (`brizu_ficha_corrigir_telefone`) e o vínculo com
 * a conta é só do servidor (gatilho `a0_brizu_ficha_telefone_e_conta`). Em ficha
 * COM conta o e-mail também não muda por aqui: é o canal do titular. Em ficha sem
 * conta a equipe anota o e-mail, mas ele não liga a ficha a conta nenhuma
 * (`clients.email_informado_pelo_cliente`, migração 20261124003143).
 *
 * A observação mora em `brizu_observacoes_da_ficha`, que só a equipe lê: o cliente
 * com conta enxerga a própria linha de `clients`.
 *
 * Quem pode: a política "Cli: staff write" (`is_shop_staff`) e a trava do plano
 * (`dz23_write_gate_update`). O profissional não lê nem grava a tabela.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/integrations/supabase/types";
import { dataValida } from "@/lib/shop-clock";

type Banco = SupabaseClient<Database>;

/**
 * Ano gravado quando a pessoa informa só dia e mês: a coluna é `date` e não
 * guarda data sem ano. 1904 é bissexto (aceita 29/02) e nunca é o ano de
 * nascimento de quem agenda hoje. A tela nunca mostra este ano.
 */
export const ANO_NAO_INFORMADO = 1904;

export const LIMITE_DO_NOME = 120;
export const LIMITE_DO_EMAIL = 254;
export const LIMITE_DAS_OBSERVACOES = 1000;
const TAMANHO_DA_PAGINA_DO_HISTORICO = 20;

export type FichaCompleta = {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  birthday: string | null;
  notes: string | null;
  /** o cliente tem conta no Brizu ligada a esta ficha */
  temConta: boolean;
  /**
   * o contato (telefone/e-mail/aniversário) NÃO foi lido: a função de contato falhou ou o teto recusou.
   * Diferente de "sem contato" (leitura OK, ficha sem contato). Com isto `true`, phone/email/birthday vêm
   * vazios por não terem sido lidos — NÃO se pode gravar a ficha (gravaria vazio por cima), só reler.
   */
  contatoNaoLido: boolean;
  /** `updated_at` da leitura, como veio do banco: a gravação só vale sobre esta versão */
  versao: string;
};

export type FormularioDaFicha = {
  nome: string;
  email: string;
  dia: string;
  mes: string;
  ano: string;
  observacoes: string;
};

export type CampoDaFicha = "nome" | "email" | "aniversario" | "observacoes";
export type ErrosDaFicha = Partial<Record<CampoDaFicha, string>>;

export const ERRO_NOME_VAZIO = "Informe o nome.";
export const ERRO_EMAIL_INVALIDO = "E-mail inválido.";
export const ERRO_DATA_INEXISTENTE = "Essa data não existe.";
export const ERRO_DIA_E_MES = "Informe o dia e o mês, ou deixe os dois em branco.";
export const ERRO_ANO = "O ano precisa ter 4 números e não pode ser no futuro.";
export const ERRO_SEM_PERMISSAO_NA_FICHA = "Você não tem permissão para editar esta ficha.";
export const ERRO_FICHA_MUDOU =
  "Esta ficha mudou enquanto você editava. Nada foi salvo: feche e abra de novo para ver como ela está.";

/** Do banco (`AAAA-MM-DD`) para os três campos da tela; o ano "não informado" fica em branco. */
export function lerAniversario(birthday: string | null): { dia: string; mes: string; ano: string } {
  const partes = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthday ?? "");
  if (!partes) return { dia: "", mes: "", ano: "" };
  const ano = Number(partes[1]);
  return {
    dia: String(Number(partes[3])),
    mes: String(Number(partes[2])),
    ano: ano === ANO_NAO_INFORMADO ? "" : String(ano),
  };
}

type Aniversario = { ok: true; valor: string | null } | { ok: false; erro: string };

/**
 * Dos três campos da tela para o banco. Tudo em branco limpa o aniversário;
 * dia e mês sem ano gravam `ANO_NAO_INFORMADO`. `anoAtual` é o da loja.
 */
export function montarAniversario(
  campos: { dia: string; mes: string; ano: string },
  anoAtual: number,
): Aniversario {
  const dia = campos.dia.trim();
  const mes = campos.mes.trim();
  const ano = campos.ano.trim();
  if (!dia && !mes && !ano) return { ok: true, valor: null };
  if (!dia || !mes) return { ok: false, erro: ERRO_DIA_E_MES };
  if (!/^\d{1,2}$/.test(dia) || !/^\d{1,2}$/.test(mes)) {
    return { ok: false, erro: ERRO_DATA_INEXISTENTE };
  }
  if (ano && (!/^\d{4}$/.test(ano) || Number(ano) > anoAtual || Number(ano) < 1900)) {
    return { ok: false, erro: ERRO_ANO };
  }
  const iso = `${ano || ANO_NAO_INFORMADO}-${mes.padStart(2, "0")}-${dia.padStart(2, "0")}`;
  if (!dataValida(iso)) return { ok: false, erro: ERRO_DATA_INEXISTENTE };
  return { ok: true, valor: iso };
}

// um "@" com algo dos dois lados e um ponto no domínio: o banco não valida, e a
// tela só precisa barrar o que claramente não é e-mail
const FORMATO_DE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const emailValido = (email: string) =>
  FORMATO_DE_EMAIL.test(email) && email.length <= LIMITE_DO_EMAIL;

export type FichaParaGravar = {
  name: string;
  email: string | null;
  birthday: string | null;
  notes: string | null;
};

export function formularioDaFicha(ficha: FichaCompleta): FormularioDaFicha {
  return {
    nome: ficha.name,
    email: ficha.email ?? "",
    ...lerAniversario(ficha.birthday),
    observacoes: ficha.notes ?? "",
  };
}

/**
 * Confere o formulário e devolve o que gravar, ou os erros por campo. Em ficha
 * com conta o e-mail é só leitura e não é gravado: um e-mail antigo fora do
 * formato não pode impedir a equipe de salvar o resto.
 */
export function validarFicha(
  form: FormularioDaFicha,
  anoAtual: number,
  temConta: boolean,
): { ok: true; dados: FichaParaGravar } | { ok: false; erros: ErrosDaFicha } {
  const erros: ErrosDaFicha = {};
  const nome = form.nome.trim().replace(/\s+/g, " ");
  if (!nome) erros.nome = ERRO_NOME_VAZIO;
  const email = form.email.trim().toLowerCase();
  if (!temConta && email && !emailValido(email)) {
    erros.email = ERRO_EMAIL_INVALIDO;
  }
  const aniversario = montarAniversario(form, anoAtual);
  if (!aniversario.ok) erros.aniversario = aniversario.erro;
  const observacoes = form.observacoes.trim();
  if (Object.keys(erros).length > 0 || !aniversario.ok) return { ok: false, erros };
  return {
    ok: true,
    dados: {
      name: nome.slice(0, LIMITE_DO_NOME),
      email: email || null,
      birthday: aniversario.valor,
      notes: observacoes ? observacoes.slice(0, LIMITE_DAS_OBSERVACOES) : null,
    },
  };
}

/** A ficha da loja, ou `null` quando ela não existe para quem pergunta (RLS ou id de outra loja). */
export async function lerFicha(
  banco: Banco,
  shopId: string,
  fichaId: string,
): Promise<FichaCompleta | null> {
  const { data, error } = await banco
    .from("clients")
    .select(
      "id, name, auth_user_id, user_id, updated_at, observacao:brizu_observacoes_da_ficha(texto)",
    )
    .eq("shop_id", shopId)
    .eq("id", fichaId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  // 3661: telefone, e-mail e aniversário não saem mais pela leitura direta; vêm pela função
  // de contato (da própria loja, com teto e registro). O nome e a observação seguem diretos.
  const { data: contatos, error: erroContato } = (await banco.rpc("brizu_contatos_das_fichas", {
    _shop_id: shopId,
    _ids: [fichaId],
  })) as unknown as {
    data: Array<{
      id: string;
      phone: string;
      email: string | null;
      birthday: string | null;
    }> | null;
    error: { message: string } | null;
  };
  // Só o contato da ficha pedida (nunca o de outra, mesmo que a função devolva algo inesperado).
  const contato = erroContato ? undefined : contatos?.find((c) => c.id === fichaId);
  // "contato NÃO lido" = a função recusou/falhou (erroContato) OU não devolveu a LINHA desta ficha (data nula,
  // lista vazia, teto, ficha filtrada, só outra ficha). A leitura direta desta ficha deu certo, então a linha
  // DEVERIA existir: ausência = não lido, não "sem contato". A tela avisa e NÃO deixa gravar — gravar escreveria
  // e-mail/aniversário vazios por cima. "Sem contato" é só a LINHA PRESENTE com os campos nulos (grava normal).
  const contatoNaoLido = Boolean(erroContato) || !contato;
  return {
    id: data.id,
    name: data.name,
    phone: contato?.phone ?? "",
    email: contato?.email ?? null,
    birthday: contato?.birthday ?? null,
    notes: data.observacao?.texto ?? null,
    temConta: data.auth_user_id !== null || data.user_id !== null,
    contatoNaoLido,
    versao: data.updated_at,
  };
}

/**
 * Grava a ficha e a observação numa transação só (`brizu_salvar_ficha`). Em ficha
 * com conta o e-mail não vai: o banco mantém o do titular. Só grava sobre a versão
 * lida: duas pessoas com a mesma ficha aberta não apagam o que a outra escreveu.
 */
export async function salvarFicha(
  banco: Banco,
  ficha: Pick<FichaCompleta, "id" | "temConta" | "versao">,
  dados: FichaParaGravar,
): Promise<void> {
  const { data, error } = await banco.rpc("brizu_salvar_ficha", {
    _ficha_id: ficha.id,
    _versao: ficha.versao,
    _nome: dados.name,
    _email: ficha.temConta ? undefined : (dados.email ?? undefined),
    _aniversario: dados.birthday ?? undefined,
    _observacao: dados.notes ?? undefined,
  });
  if (error) throw error;
  if (data === "ok") return;
  throw new Error(data === "mudou" ? ERRO_FICHA_MUDOU : ERRO_SEM_PERMISSAO_NA_FICHA);
}

export type AtendimentoDoHistorico = {
  id: string;
  starts_at: string;
  status: Database["public"]["Enums"]["appointment_status"];
  checked_in_at: string | null;
  servico: string | null;
  profissional: string | null;
};

export type PaginaDoHistorico = {
  atendimentos: AtendimentoDoHistorico[];
  /** quantos atendimentos pular para ler a próxima página; `null` = acabou */
  proximo: number | null;
};

/** Junta as páginas: atendimento novo empurra a lista, e o último de uma página volta na outra. */
export function juntarHistorico(paginas: PaginaDoHistorico[]): AtendimentoDoHistorico[] {
  const porId = new Map<string, AtendimentoDoHistorico>();
  for (const pagina of paginas) for (const a of pagina.atendimentos) porId.set(a.id, a);
  return [...porId.values()];
}

/** Atendimentos da ficha nesta loja, do mais recente para o mais antigo. */
export async function lerHistorico(
  banco: Banco,
  shopId: string,
  fichaId: string,
  pular: number,
): Promise<PaginaDoHistorico> {
  // por posição: o histórico de UMA ficha é curto e só cresce na ponta nova
  const { data, error } = await banco
    .from("appointments")
    .select(
      "id, starts_at, status, checked_in_at, service:services(name), professional:professionals(name)",
    )
    .eq("shop_id", shopId)
    .eq("client_id", fichaId)
    .order("starts_at", { ascending: false })
    .order("id", { ascending: false })
    .range(pular, pular + TAMANHO_DA_PAGINA_DO_HISTORICO);
  if (error) throw error;
  const linhas = data ?? [];
  const pagina = linhas.slice(0, TAMANHO_DA_PAGINA_DO_HISTORICO);
  return {
    atendimentos: pagina.map((a) => ({
      id: a.id,
      starts_at: a.starts_at,
      status: a.status,
      checked_in_at: a.checked_in_at,
      servico: a.service?.name ?? null,
      profissional: a.professional?.name ?? null,
    })),
    proximo:
      linhas.length > TAMANHO_DA_PAGINA_DO_HISTORICO
        ? pular + TAMANHO_DA_PAGINA_DO_HISTORICO
        : null,
  };
}

// passa pela palavra do ramo (numa clínica é "paciente"): o literal fica DENTRO de doRamo
export function avisoContatoNaoLido(doRamo: (texto: string) => string): string {
  return doRamo(
    "Não conseguimos carregar o telefone, o e-mail e o aniversário desta ficha agora. Entre de novo ou tente de novo antes de editar: salvar sem eles apagaria o e-mail e o aniversário do cliente.",
  );
}
