/**
 * Botão "Emitir convite" do painel de ativações (/platform/activations): qual
 * ação cada pré-cadastro permite e o texto de cada erro da emissão
 * (issuePreRegistrationInvite e brizu_emitir_convite_pre_cadastro, migração
 * 20261124002050). Pendência da auditoria da 002050.
 */
export type AcaoDeConvite =
  | { tipo: "emitir" }
  | { tipo: "reemitir" }
  | { tipo: "link_aberto" }
  | { tipo: "indisponivel" };

/** O banco é a autoridade; aqui só decide o que a tela oferece. */
export function acaoDeConvite(cadastro: { status: string; readiness: string }): AcaoDeConvite {
  if (cadastro.status === "LINK_OPENED" || cadastro.status === "CLAIM_STARTED") {
    return { tipo: "link_aberto" };
  }
  if (cadastro.readiness !== "READY") return { tipo: "indisponivel" };
  if (cadastro.status === "READY_FOR_INVITE") return { tipo: "emitir" };
  if (cadastro.status === "INVITED") return { tipo: "reemitir" };
  return { tipo: "indisponivel" };
}

export function textoDaEmissaoDeConvite(mensagem: string | null | undefined): string {
  // o transporte da server function pode embrulhar a mensagem ("Error: x"):
  // compara o código, não o texto inteiro
  const m = (mensagem ?? "").replace(/^(?:[A-Za-z]*Error:\s*)+/, "").trim();
  // códigos exatos (do assertSuperAdmin e do banco), não substring: uma falha de
  // infraestrutura com "forbidden" no texto não vira "sem permissão"
  if (m === "forbidden" || m.startsWith("Forbidden: super_admin")) {
    return "Só a equipe da plataforma (super_admin) pode emitir convites.";
  }
  if (m === "mfa_required") {
    return "Confirme o segundo fator (código do app autenticador) para emitir convites: saia e entre de novo no painel.";
  }
  if (m.includes("invite_already_opened")) {
    return "O dono já abriu o link deste convite. Peça para ele continuar pelo link que já abriu; gerar outro link exige a reemissão com confirmação, que ainda não está disponível.";
  }
  if (m.includes("pre_registration_not_ready")) {
    return "Este cadastro não está pronto para convite. Ele precisa estar pronto (READY) e ainda não reivindicado.";
  }
  if (m === "invite_state_changed") {
    return "Este cadastro mudou desde que a lista foi carregada (outra pessoa pode ter emitido o convite). Feche e confira a lista antes de emitir de novo.";
  }
  if (m === "pre_registration_lookup_failed") {
    return "Não conseguimos consultar este cadastro agora. Tente de novo em alguns instantes.";
  }
  if (m.includes("pre_registration_not_found")) {
    return "Este cadastro não existe mais. Atualize a lista.";
  }
  // sem afirmar que o link anterior vale: se a resposta se perdeu depois do
  // commit, ele já foi trocado; tentar de novo gera um link válido (rotação)
  return "Não foi possível emitir o convite. Tente de novo para gerar um link válido.";
}
