/**
 * Situação dos Contatos do Google da loja, vista pelo painel (cartão "Google Contatos" em Integrações).
 *
 * Os clientes vão para o Google do DONO da loja (o profissional ligado ao dono, ver
 * `google-contatos.server.ts`). A situação sai do que o servidor já sabe do token desse profissional e
 * nunca afirma o que não leu: erro de leitura NÃO é "não conectado" (a função de servidor devolve
 * "indisponível" e o cartão diz que não verificou).
 */

/** Mesmo escopo que `GOOGLE_CONTACTS_SCOPE` em google-calendar-api.server.ts (um teste confere). */
export const ESCOPO_DE_CONTATOS = "https://www.googleapis.com/auth/contacts";

export type SituacaoDosContatos =
  /** conectado, com renovação e com a permissão de Contatos: cada cliente novo vira contato */
  | "ativo"
  /** conectado, mas a conta não deu a permissão de Contatos: nada é enviado até reconectar */
  | "sem_permissao"
  /** a conexão venceu, foi revogada ou ficou sem renovação: é preciso reconectar */
  | "reconectar"
  /** o dono ainda não conectou o Google */
  | "nao_conectado"
  /** o dono não está cadastrado como profissional: não há onde conectar o Google */
  | "sem_profissional"
  /** um estado que esta regra não conhece (ou transitório, como SYNCING): não afirma nada */
  | "indeterminado";

export type LinhaDoToken = {
  state: string | null;
  scope: string | null;
  /** só se existe, nunca o valor */
  temRenovacao: boolean;
};

// A sincronização só envia contatos com o token em CONNECTED (google-contatos.server.ts): SYNCING e qualquer
// estado novo NÃO contam como ativo nem como "não conectado": ficam "indeterminado".
const CONECTADO = new Set(["CONNECTED"]);
const PROBLEMA = new Set(["TOKEN_EXPIRED", "ERROR", "ATTENTION_REQUIRED"]);
const SEM_CONEXAO = new Set(["NOT_CONNECTED", "CONNECTING", "DISCONNECTING", "DISCONNECTED"]);

const PRECEDENCIA: Record<SituacaoDosContatos, number> = {
  ativo: 6,
  sem_permissao: 5,
  reconectar: 4,
  indeterminado: 3,
  nao_conectado: 2,
  sem_profissional: 1,
};

function daLinha(l: LinhaDoToken): SituacaoDosContatos {
  const estado = l.state ?? "";
  if (CONECTADO.has(estado)) {
    // sem renovação a conexão não se mantém (o acesso vence em 1 h): precisa reconectar
    if (!l.temRenovacao) return "reconectar";
    return (l.scope ?? "").split(/\s+/).includes(ESCOPO_DE_CONTATOS) ? "ativo" : "sem_permissao";
  }
  if (PROBLEMA.has(estado)) return "reconectar";
  if (SEM_CONEXAO.has(estado)) return "nao_conectado";
  return "indeterminado";
}

/**
 * `profissionaisDoDono`: quantos profissionais da loja são o dono. As linhas são os tokens Google desses
 * profissionais. Havendo vários, vale a melhor situação (a sincronização usa o mais antigo que serve).
 */
export function situacaoDosContatos(
  profissionaisDoDono: number,
  linhas: readonly LinhaDoToken[],
): SituacaoDosContatos {
  if (profissionaisDoDono <= 0) return "sem_profissional";
  let melhor: SituacaoDosContatos = "nao_conectado";
  for (const l of linhas) {
    const s = daLinha(l);
    if (PRECEDENCIA[s] > PRECEDENCIA[melhor]) melhor = s;
  }
  return melhor;
}
