/**
 * As simuladas do e2e (Evolution, IA da Sofia, Stripe) e as duas instâncias do app sobem no
 * MESMO job do CI. Duas na mesma porta não dão erro alto: a segunda não consegue escutar e a
 * primeira responde o /health pela outra (foi o que quebrou o e2e do pagamento quando a IA da
 * Sofia nasceu na 4020, a porta da Stripe simulada). Este teste trava: cada porta declarada em
 * `*_SIMULADA_PORTA=NNNN` ou `PORT=NNNN` nos arquivos do CI tem UM dono.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** porta -> variáveis que a pedem (só as de simulada e as do app) */
export function portasDeclaradas(texto: string): Map<string, Set<string>> {
  const mapa = new Map<string, Set<string>>();
  for (const m of texto.matchAll(/\b([A-Z]+_SIMULADA_PORTA|PORT)=(\d{2,5})\b/g)) {
    const [, nome, porta] = m;
    if (!nome || !porta || porta === "0") continue;
    const dono = mapa.get(porta) ?? new Set<string>();
    dono.add(nome === "PORT" ? `app:${porta}` : nome);
    mapa.set(porta, dono);
  }
  return mapa;
}

function repetidas(...textos: string[]): string[] {
  const todas = new Map<string, Set<string>>();
  for (const t of textos) {
    for (const [porta, donos] of portasDeclaradas(t)) {
      const atual = todas.get(porta) ?? new Set<string>();
      for (const d of donos) atual.add(d);
      todas.set(porta, atual);
    }
  }
  return [...todas]
    .filter(([, donos]) => donos.size > 1)
    .map(([p, d]) => `${p}: ${[...d].join(", ")}`);
}

describe("portas do e2e no CI", () => {
  it("a mesma porta pedida por dois donos é achada (o caso da 4020)", () => {
    expect(
      repetidas("IA_SIMULADA_PORTA=4020 node ia.mjs", "STRIPE_SIMULADA_PORTA=4020 node stripe.mjs"),
    ).toEqual(["4020: IA_SIMULADA_PORTA, STRIPE_SIMULADA_PORTA"]);
    expect(repetidas("EVOLUTION_SIMULADA_PORTA=4010 PORT=3100 PORT=3101")).toEqual([]);
  });

  it("nenhuma porta do CI tem dois donos", () => {
    const arquivos = [
      ".github/actions/banco-descartavel-pronto/action.yml",
      ".github/workflows/ci.yml",
    ].map((f) => readFileSync(f, "utf8"));
    expect(repetidas(...arquivos)).toEqual([]);
    // as três simuladas estão declaradas (se uma sumir do CI, este teste avisa)
    const portas = arquivos.flatMap((t) =>
      [...portasDeclaradas(t).values()].flatMap((d) => [...d]),
    );
    for (const dono of ["EVOLUTION_SIMULADA_PORTA", "IA_SIMULADA_PORTA", "STRIPE_SIMULADA_PORTA"]) {
      expect(portas, dono).toContain(dono);
    }
  });
});
