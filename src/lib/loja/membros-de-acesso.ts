/** Dados da pessoa como o servidor devolve (já lidos com permissão da dona). */
export type PessoaDoAcesso = {
  nome: string | null;
  email: string | null;
  telefone: string | null;
};

type MembroApresentado = {
  /** a linha de cima: o nome, ou o e-mail mascarado quando a pessoa não tem nome */
  titulo: string;
  /** a linha de baixo: o contato de verdade, ou o motivo de não haver nome */
  contato: string;
  /** iniciais do círculo */
  iniciais: string;
};

/** Máscara do e-mail (primeira letra do usuário e do domínio, mais o final): reconhece sem expor o endereço. */
export function mascararEmail(email: string): string {
  const [local = "", dominio = ""] = email.trim().split("@");
  if (!local || !dominio) return "e-mail não informado";
  const ponto = dominio.lastIndexOf(".");
  const nome = ponto > 0 ? dominio.slice(0, ponto) : dominio;
  const fim = ponto > 0 ? dominio.slice(ponto) : "";
  return `${local[0]}***@${nome[0] ?? ""}***${fim}`;
}

const SINTETICO = /^wa_(\d+)@dz23\.local$/i;

/** O e-mail que o sistema inventa para quem entra por WhatsApp não é e-mail: é o telefone da pessoa. */
export function normalizarPessoa(p: PessoaDoAcesso): PessoaDoAcesso {
  const m = p.email ? SINTETICO.exec(p.email.trim()) : null;
  return m ? { ...p, email: null, telefone: p.telefone?.trim() || m[1]! } : p;
}

/** Há ao menos um dado (nome, e-mail ou telefone) para dizer QUEM é a pessoa? */
export function pessoaIdentificavel(pessoa: PessoaDoAcesso | null | undefined): boolean {
  if (!pessoa) return false;
  const p = normalizarPessoa(pessoa);
  return Boolean(p.nome?.trim() || p.email?.trim() || p.telefone?.trim());
}

const AVISO_SEM_PERMISSAO = "Só quem administra a empresa vê nome e contato.";
const AVISO_FALHOU = "Não foi possível carregar o nome agora. Atualize a página.";

/** Por que o servidor não devolveu a pessoa: não deixou ler, ou a leitura falhou. */
export type MotivoSemLeitura = "sem-permissao" | "falhou";

/**
 * O que a lista de Acessos mostra por membro. `pessoa` é null quando o servidor não deixou ler (sem
 * permissão ou falha): nunca inventa nome, e diz por que não há.
 */
export function apresentarMembro(
  pessoa: PessoaDoAcesso | null | undefined,
  motivo: MotivoSemLeitura = "sem-permissao",
): MembroApresentado {
  if (!pessoa) {
    return {
      titulo: "Pessoa sem nome visível",
      contato: motivo === "falhou" ? AVISO_FALHOU : AVISO_SEM_PERMISSAO,
      iniciais: "?",
    };
  }
  const p = normalizarPessoa(pessoa);
  const nome = p.nome?.trim() || null;
  if (nome) {
    return {
      titulo: nome,
      contato: p.email?.trim() || p.telefone?.trim() || "Sem contato cadastrado",
      iniciais: nome.slice(0, 2).toUpperCase(),
    };
  }
  const base = p.email?.trim()
    ? mascararEmail(p.email)
    : p.telefone?.trim()
      ? `Telefone final ${p.telefone.trim().slice(-4)}`
      : null;
  return {
    titulo: base ?? "Pessoa sem nome cadastrado",
    contato: "Nome não informado: a pessoa ainda não preencheu o perfil.",
    iniciais: p.email?.trim() ? p.email.trim()[0]!.toUpperCase() : "#",
  };
}

/** Um convite por pessoa: durante um reenvio, o que já foi enviado; o novo só o substitui quando o e-mail sai. */
export function umConvitePorPessoa<T extends { email: string; enviado_em: string | null }>(
  convites: T[],
): T[] {
  const porEmail = new Map<string, T>();
  for (const c of convites)
    if (c.enviado_em || !porEmail.has(c.email)) porEmail.set(c.email, c);
  return [...porEmail.values()];
}
