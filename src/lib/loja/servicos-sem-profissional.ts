/**
 * SERVIÇO QUE NINGUÉM ATENDE: o serviço ativo e visível no link público que não está ligado a nenhum
 * profissional ATIVO some do /agendar e da Sofia ("ninguém atende"), e a dona não ficava sabendo: o aviso de
 * prontidão do Início só dizia `no_bookable_service_professional` quando NENHUM serviço da loja tinha vínculo
 * (regra em shop_ready_for_bookings). Aqui a conta é por serviço, a partir de três leituras da própria loja.
 *
 * Funções puras (sem rede): as telas leem, estas decidem.
 */

export type ServicoParaVinculo = {
  id: string;
  name: string;
  active: boolean;
  public_visible: boolean;
};
export type ProfissionalParaVinculo = {
  id: string;
  name: string;
  active: boolean;
};
export type VinculoDeServico = { service_id: string; professional_id: string };

/** O retrato da loja: tudo o que a conta precisa. */
export type SituacaoDeVinculos = {
  servicos: readonly ServicoParaVinculo[];
  profissionais: readonly ProfissionalParaVinculo[];
  vinculos: readonly VinculoDeServico[];
};

/** O serviço entra no agendamento online (ativo e visível no link público). */
export function servicoAgendavel(
  s: Pick<ServicoParaVinculo, "active" | "public_visible">,
): boolean {
  return s.active && s.public_visible;
}

/**
 * Serviços ativos e visíveis sem NENHUM profissional ativo ligado, na ordem recebida. Vínculo com profissional
 * inativo ou de outro serviço não conta: é o que o motor de horários exige.
 */
export function servicosSemProfissional(s: SituacaoDeVinculos): ServicoParaVinculo[] {
  const ativos = new Set(s.profissionais.filter((p) => p.active).map((p) => p.id));
  const atendidos = new Set<string>();
  for (const v of s.vinculos) if (ativos.has(v.professional_id)) atendidos.add(v.service_id);
  return s.servicos.filter((sv) => servicoAgendavel(sv) && !atendidos.has(sv.id));
}

/** A linha do aviso do Início: o nome com 1, a contagem com 2 ou mais. Lista vazia: null (nada a dizer). */
export function textoDosServicosSoltos(soltos: readonly ServicoParaVinculo[]): string | null {
  if (soltos.length === 0) return null;
  if (soltos.length === 1) return `${soltos[0]!.name} não tem ninguém para atender`;
  return `${soltos.length} serviços não têm ninguém para atender`;
}

/**
 * O que MUDA se este profissional passar a ter `novosServicos` e ficar `novoAtivo`: os serviços que hoje têm
 * quem atenda e deixariam de ter. Os que já estavam soltos não entram (não é culpa desta gravação).
 */
export function servicosQueFicariamSoltos(
  situacao: SituacaoDeVinculos,
  profissionalId: string,
  novoAtivo: boolean,
  novosServicos: readonly string[],
): ServicoParaVinculo[] {
  const antes = new Set(servicosSemProfissional(situacao).map((sv) => sv.id));
  const depois = servicosSemProfissional({
    servicos: situacao.servicos,
    profissionais: situacao.profissionais.map((p) =>
      p.id === profissionalId ? { ...p, active: novoAtivo } : p,
    ),
    vinculos: [
      ...situacao.vinculos.filter((v) => v.professional_id !== profissionalId),
      ...novosServicos.map((service_id) => ({
        service_id,
        professional_id: profissionalId,
      })),
    ],
  });
  return depois.filter((sv) => !antes.has(sv.id));
}

/** A frase de confirmação ao salvar/desativar que deixaria serviços sem ninguém. */
export function avisoDeServicosQueSomem(soltos: readonly ServicoParaVinculo[]): string {
  const nomes = soltos.map((s) => s.name).join(", ");
  return soltos.length === 1
    ? `Sem este vínculo, ${nomes} fica sem ninguém para atender e some do agendamento online e da Sofia.`
    : `Sem estes vínculos, ${soltos.length} serviços (${nomes}) ficam sem ninguém para atender e somem do agendamento online e da Sofia.`;
}

/** Quando a conferência falhou: pergunta sem afirmar nada sobre os serviços. */
export const AVISO_DE_CONFERENCIA_FALHOU =
  "Não foi possível conferir se algum serviço vai ficar sem ninguém para atender (ele sumiria do agendamento online e da Sofia).";
