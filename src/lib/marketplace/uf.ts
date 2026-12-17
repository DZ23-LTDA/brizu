/**
 * Nomes das unidades federativas, para títulos e SEO das páginas por estado.
 *
 * ORIGEM COMPARTILHADA com `dz23barber` e `dz23-beleza`. Nada confere que os
 * repositórios sigam iguais. Este arquivo mudou aqui depois da origem (último
 * ajuste, pelo histórico do git: 2026-12-15): não presuma igualdade; ao copiar
 * para lá, compare antes. Vivia
 * embutido em `buscar.$uf.$cidade.tsx` do Barber, o que obrigava a duplicar a
 * tabela inteira para reaproveitar o mesmo comportamento no Beleza.
 */
const UF_NAMES: Record<string, string> = {
  ac: "Acre",
  al: "Alagoas",
  ap: "Amapá",
  am: "Amazonas",
  ba: "Bahia",
  ce: "Ceará",
  df: "Distrito Federal",
  es: "Espírito Santo",
  go: "Goiás",
  ma: "Maranhão",
  mt: "Mato Grosso",
  ms: "Mato Grosso do Sul",
  mg: "Minas Gerais",
  pa: "Pará",
  pb: "Paraíba",
  pr: "Paraná",
  pe: "Pernambuco",
  pi: "Piauí",
  rj: "Rio de Janeiro",
  rn: "Rio Grande do Norte",
  rs: "Rio Grande do Sul",
  ro: "Rondônia",
  rr: "Roraima",
  sc: "Santa Catarina",
  sp: "São Paulo",
  se: "Sergipe",
  to: "Tocantins",
};

/** Nome legível de uma UF; devolve a própria sigla em maiúsculas se desconhecida. */
export function ufName(uf: string): string {
  return UF_NAMES[uf.toLowerCase()] ?? uf.toUpperCase();
}
