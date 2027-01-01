/**
 * Pacotes do próprio cliente em /app/pacotes (migração 20261124002720).
 *
 * O formato vem de public.brizu_meus_pacotes(): só os campos que a tela usa,
 * sem preço nem chaves internas. Aqui ficam as regras puras da tela, para
 * teste: quantas sessões sobram e se o pacote já venceu pela data (o banco só
 * troca o status no uso, então um pacote "active" pode estar vencido).
 */
export type MeuPacote = {
  id: string;
  status: string;
  total_sessoes: number;
  sessoes_usadas: number;
  comprado_em: string;
  vence_em: string | null;
  pacote: string;
  descricao: string | null;
  servicos: string[];
  loja: string;
  loja_slug: string;
  /** shops.timezone: a validade é o dia da loja */
  loja_fuso: string;
  /** o que o estabelecimento já devolveu deste pacote (migração 20261124003519) */
  devolvido_cents: number;
  /** quando foi cancelado; nulo: não foi, ou foi antes de a data ser guardada (migração 20261124003583) */
  cancelado_em: string | null;
};

/** Sessões que sobram (nunca negativo). */
export function sessoesRestantes(p: Pick<MeuPacote, "total_sessoes" | "sessoes_usadas">): number {
  return Math.max(0, p.total_sessoes - p.sessoes_usadas);
}

/** Percentual usado, 0 a 100 (pacote sem sessões conta como 100). */
export function percentualUsado(p: Pick<MeuPacote, "total_sessoes" | "sessoes_usadas">): number {
  if (p.total_sessoes <= 0) return 100;
  return Math.min(100, Math.max(0, (p.sessoes_usadas / p.total_sessoes) * 100));
}

/** A validade já passou (independe do status). */
export function jaVenceu(p: Pick<MeuPacote, "vence_em">, agora: number = Date.now()): boolean {
  return p.vence_em !== null && Date.parse(p.vence_em) <= agora;
}

/**
 * Situação para mostrar: o status gravado, salvo o "active" com a validade já
 * passada, que aparece como "expired" (nada é gravado).
 */
export function situacaoDoPacote(
  p: Pick<MeuPacote, "status" | "vence_em">,
  agora: number = Date.now(),
): string {
  if (p.status === "active" && jaVenceu(p, agora)) return "expired";
  return p.status;
}
