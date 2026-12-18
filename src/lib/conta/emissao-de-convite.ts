/**
 * Botão "Emitir convite" do painel de ativações (/platform/activations): qual
 * ação cada pré-cadastro permite e o texto de cada erro da emissão
 * (issuePreRegistrationInvite e brizu_emitir_convite_pre_cadastro, migrações
 * 20261124002050 e 20261124002080).
 */
export type AcaoDeConvite =
  | { tipo: "emitir" }
  | { tipo: "reemitir" }
  /** link já aberto: só a reemissão forçada, com motivo (auditada) */
  | { tipo: "forcar" }
  /** nada a oferecer, mas a tela diz por quê */
  | { tipo: "aviso"; texto: string }
  | { tipo: "indisponivel" };

/** O banco é a autoridade; aqui só decide o que a tela oferece. */
export function acaoDeConvite(cadastro: { status: string; readiness: string }): AcaoDeConvite {
  // reivindicação começada: nada a oferecer, nem forçada
  if (cadastro.status === "CLAIM_STARTED") {
    return { tipo: "aviso", texto: "Reivindicação em andamento" };
  }
  if (cadastro.readiness !== "READY") {
    // link aberto num cadastro que voltou para revisão: o operador vê o motivo
    return cadastro.status === "LINK_OPENED"
      ? { tipo: "aviso", texto: "Link já aberto pelo dono (cadastro em revisão)" }
      : { tipo: "indisponivel" };
  }
  if (cadastro.status === "READY_FOR_INVITE") return { tipo: "emitir" };
  if (cadastro.status === "INVITED") return { tipo: "reemitir" };
  if (cadastro.status === "LINK_OPENED") return { tipo: "forcar" };
  return { tipo: "indisponivel" };
}

/** O status que a tela viu, como o banco espera (o banco recusa se mudou). */
export function statusEsperadoDoConvite(
  status: string,
): "READY_FOR_INVITE" | "INVITED" | "LINK_OPENED" {
  if (status === "INVITED" || status === "LINK_OPENED") return status;
  return "READY_FOR_INVITE";
}

/** O motivo da reemissão forçada: de 5 a 500 caracteres, sem as pontas. */
export function motivoValido(motivo: string): boolean {
  const m = motivo.trim();
  return m.length >= 5 && m.length <= 500;
}

/** Códigos que a emissão conhece (do servidor, do banco e da própria tela). */
const CODIGOS = [
  "mfa_required",
  "emissao_sem_resposta",
  "invite_already_opened",
  "invite_claim_in_progress",
  "motivo_obrigatorio",
  "pre_registration_not_ready",
  "invite_state_changed",
  "pre_registration_not_found",
  "convite_invalido",
  "forcar_inaplicavel",
] as const;
export type CodigoDaEmissao = (typeof CODIGOS)[number] | "forbidden" | null;

/**
 * O código de um erro da emissão. O transporte pode embrulhar a mensagem
 * ("Error: x", ou o JSON do validador): o código é achado dentro dela. A falta
 * de permissão só pelo código exato (do assertSuperAdmin ou do banco): uma falha
 * de infraestrutura com "forbidden" no texto não vira "sem permissão".
 * O texto e o botão "Reemitir com motivo" usam este mesmo código.
 */
export function codigoDaEmissaoDeConvite(mensagem: string | null | undefined): CodigoDaEmissao {
  const m = (mensagem ?? "").replace(/^(?:[A-Za-z]*Error:\s*)+/, "").trim();
  if (m === "forbidden" || m.startsWith("Forbidden: super_admin")) return "forbidden";
  return CODIGOS.find((c) => m.includes(c)) ?? null;
}

const TEXTOS: Record<Exclude<CodigoDaEmissao, null>, string> = {
  forbidden: "Só a equipe da plataforma (super_admin) pode emitir convites.",
  mfa_required:
    "Confirme o segundo fator (código do app autenticador) para emitir convites: saia e entre de novo no painel.",
  // a resposta atrasada é descartada (pode ser de um link já revogado por outro
  // operador): o caminho seguro é conferir a lista e gerar outro link
  emissao_sem_resposta:
    "A emissão não respondeu a tempo. Feche e confira a lista: se o convite aparecer como emitido, gere outro link (o anterior deixa de valer).",
  invite_already_opened:
    "O dono já abriu o link deste convite. Se ele perdeu o link, use “Reemitir link” e informe o motivo: o link aberto deixa de valer.",
  invite_claim_in_progress:
    "O dono já começou a reivindicação deste negócio. Aguarde a verificação de posse: reemitir agora interromperia o processo dele.",
  motivo_obrigatorio: "Escreva o motivo da reemissão (de 5 a 500 caracteres).",
  pre_registration_not_ready:
    "Este cadastro não está pronto para convite. Ele precisa estar pronto (READY) e ainda não reivindicado.",
  invite_state_changed:
    "Este cadastro mudou desde que a lista foi carregada (outra pessoa pode ter emitido o convite, ou o dono abriu o link). Feche e confira a lista antes de emitir de novo.",
  pre_registration_not_found: "Este cadastro não existe mais. Atualize a lista.",
  convite_invalido:
    "O pedido do convite saiu com dados inválidos. Feche, atualize a lista e tente de novo.",
  forcar_inaplicavel:
    "O link deste convite ainda não foi aberto: não precisa de reemissão forçada. Feche, atualize a lista e use “Gerar novo link”.",
};

export function textoDaEmissaoDeConvite(mensagem: string | null | undefined): string {
  const codigo = codigoDaEmissaoDeConvite(mensagem);
  if (codigo) return TEXTOS[codigo];
  // sem afirmar que o link anterior vale: se a resposta se perdeu depois do
  // commit, ele já foi trocado; tentar de novo gera um link válido (rotação)
  return "Não foi possível emitir o convite. Tente de novo para gerar um link válido.";
}
