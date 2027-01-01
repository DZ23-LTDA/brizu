import { DEFAULT_TZ, formatDateLocal } from "@/lib/comum/datetime";
import { PLANO, rotulo } from "@/lib/comum/rotulos";

/** Uma linha de plan_entitlements (por plano e ramo): null = sem limite; 0 = não inclui profissionais. */
export type PlanoNoBanco = { tier: string; limite: number | null };

type CartaoDePlano = { chave: string; nome: string; limite: string; quantos: number };

export function textoDoLimite(limite: number | null): string {
  if (limite === null) return "sem limite";
  return limite === 0 ? "não inclui profissionais" : `até ${limite}`;
}

/** O plano gravado, sem fingir que vazio ou desconhecido é o gratuito. */
export function nomeDoPlanoGravado(gravado: string | null, planos: readonly PlanoNoBanco[]) {
  const plano = (gravado ?? "").toLowerCase();
  if (!plano.trim()) return { conhecido: false, nome: "Sem plano gravado" };
  if (!planos.some((p) => p.tier === plano))
    return { conhecido: false, nome: `Plano desconhecido: ${gravado}` };
  return { conhecido: true, nome: rotulo(PLANO, plano) };
}

/** Um cartão por plano do banco, do menor limite para o maior, e um para cada valor gravado que não é plano. */
export function cartoesDosPlanos(
  planos: readonly PlanoNoBanco[],
  gravados: readonly (string | null)[],
): CartaoDePlano[] {
  const ordem = (l: number | null) => l ?? Infinity;
  const limites = new Map<string, Set<number | null>>();
  for (const p of [...planos].sort((a, b) => ordem(a.limite) - ordem(b.limite)))
    limites.set(p.tier, (limites.get(p.tier) ?? new Set()).add(p.limite));

  const quantos = new Map<string, number>();
  for (const g of gravados) {
    const { conhecido, nome } = nomeDoPlanoGravado(g, planos);
    const chave = conhecido ? (g ?? "").toLowerCase() : nome;
    quantos.set(chave, (quantos.get(chave) ?? 0) + 1);
  }
  const doBanco = [...limites].map(([tier, valores]) => ({
    chave: tier,
    nome: rotulo(PLANO, tier),
    limite: [...valores].map(textoDoLimite).join(" ou "),
    quantos: quantos.get(tier) ?? 0,
  }));
  const estranhos = [...quantos]
    .filter(([chave]) => !limites.has(chave))
    .map(([nome, n]) => ({ chave: nome, nome, limite: "não ativa profissionais", quantos: n }));
  return [...doBanco, ...estranhos];
}

/** O prazo conta da primeira vez que a dona vê o aviso; antes disso não há data. */
export function prazoDoExcesso(ate: string | null, agora = new Date()): string {
  if (!ate) return "a dona ainda não viu o aviso";
  return new Date(ate) > agora
    ? `prazo até ${formatDateLocal(ate, DEFAULT_TZ)}`
    : `prazo vencido em ${formatDateLocal(ate, DEFAULT_TZ)}`;
}
