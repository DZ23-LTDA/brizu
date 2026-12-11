/**
 * G6 item 9: o TanStack Start põe no preload de cada rota só o pedaço dela e os
 * imports DIRETOS. O resto o navegador descobria um nível por vez (no /agendar,
 * quatro idas à rede, ~0,6 s cada, antes da primeira consulta). Aqui cada pedaço
 * passa a declarar todos os imports estáticos, diretos e indiretos, para o
 * manifesto pedir tudo na primeira leva. Os arquivos não mudam: só a lista.
 */
type Pedaco = { type: string; imports?: string[] };
type Pacote = Record<string, Pedaco>;

/** Todos os imports estáticos alcançáveis de um pedaço, na ordem em que aparecem. */
export function fechoDosImports(pacote: Pacote, nome: string): string[] {
  const vistos = new Set<string>();
  const fila = [...(pacote[nome]?.imports ?? [])];
  while (fila.length) {
    const atual = fila.shift()!;
    if (atual === nome || vistos.has(atual)) continue;
    vistos.add(atual);
    fila.push(...(pacote[atual]?.imports ?? []));
  }
  return [...vistos];
}

export function preloadDoFechoInteiro() {
  return {
    name: "brizu:preload-do-fecho",
    applyToEnvironment: (ambiente: { name: string }) => ambiente.name === "client",
    generateBundle: {
      // antes de quem monta o manifesto
      order: "pre" as const,
      handler(_opcoes: unknown, pacote: Pacote) {
        const fechos = Object.entries(pacote)
          .filter(([, p]) => p.type === "chunk")
          .map(([nome, p]) => ({ p, fecho: fechoDosImports(pacote, nome) }));
        for (const { p, fecho } of fechos) p.imports = fecho;
      },
    },
  };
}
