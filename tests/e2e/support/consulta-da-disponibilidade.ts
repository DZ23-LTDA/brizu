/**
 * Usado pelo e2e da D8 (tests/e2e/homologacao-experiencia.spec.ts) para deixar
 * passar, no /agendar, só a função do servidor que lê a disponibilidade; toda outra
 * chamada por POST é tratada como gravação e bloqueada.
 */

/** A entrada da disponibilidade do dia (getPublicAvailability, src/lib/availability.functions.ts). */
const CHAVES_DA_DISPONIBILIDADE = new Set([
  "shopId",
  "dateISO",
  "professionalId",
  "serviceId",
  "durationMinutes",
]);

/**
 * O POST de uma função do servidor é a consulta da disponibilidade, e só ela? No
 * build o endereço da função é um hash (não diz qual é): vale o CONTRATO do corpo,
 * que o cliente do TanStack Start serializa com o seroval (cada objeto como
 * {p:{k:[chaves],v:[valores]}}). Tem de haver exatamente dois objetos: o envelope
 * ({data} ou {data, context} sem contexto) e a entrada, só com as chaves da
 * disponibilidade (shopId e dateISO entre elas) e com a loja pedida. Qualquer outra
 * forma é tratada como gravação.
 */
export function ehConsultaDaDisponibilidade(corpo: string, lojaId: string): boolean {
  let raiz: unknown;
  try {
    raiz = JSON.parse(corpo);
  } catch {
    return false;
  }
  const objetos: Array<{ k: unknown[]; v: unknown[] }> = [];
  const visitar = (x: unknown): void => {
    if (Array.isArray(x)) return x.forEach(visitar);
    if (!x || typeof x !== "object") return;
    const p = (x as { p?: { k?: unknown; v?: unknown } }).p;
    if (p && Array.isArray(p.k) && Array.isArray(p.v)) objetos.push({ k: p.k, v: p.v });
    Object.values(x).forEach(visitar);
  };
  visitar(raiz);
  if (objetos.length !== 2) return false;
  const [envelope, entrada] = objetos;
  if (envelope!.k[0] !== "data" || !envelope!.k.every((c) => c === "data" || c === "context"))
    return false;
  const chaves = entrada!.k;
  if (!chaves.every((c) => typeof c === "string" && CHAVES_DA_DISPONIBILIDADE.has(c))) return false;
  if (!chaves.includes("shopId") || !chaves.includes("dateISO")) return false;
  const loja = entrada!.v[chaves.indexOf("shopId")] as { s?: unknown } | undefined;
  return loja?.s === lojaId;
}

/**
 * O portão do /agendar para as funções do servidor: além do contrato do corpo, fixa
 * o ENDEREÇO da função de disponibilidade. O primeiro POST a /_serverFn/ que
 * cumpre o contrato marca o endereço; daí em diante só ele passa, e qualquer outro
 * endereço de função (mesmo com corpo igual) é tratado como gravação. Uma página
 * nova do mesmo build chama a mesma função pelo mesmo endereço.
 */
export function criarPortaoDaDisponibilidade(lojaId: string) {
  let endereco: string | null = null;
  return (caminho: string, corpo: string): boolean => {
    if (!caminho.startsWith("/_serverFn/")) return false;
    if (!ehConsultaDaDisponibilidade(corpo, lojaId)) return false;
    endereco ??= caminho;
    return caminho === endereco;
  };
}
