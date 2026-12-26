/**
 * As simuladas do e2e (Evolution, IA da Sofia, Stripe) e as duas instâncias do app sobem no
 * MESMO job do CI. Duas na mesma porta não dão erro alto: a segunda não consegue escutar e a
 * primeira responde o /health pela outra (foi o que quebrou o e2e do pagamento quando a IA da
 * Sofia nasceu na 4020, a porta da Stripe simulada). Este teste trava, POR JOB (o job do
 * workflow mais a ação composta que ele usa; comentários não contam):
 *  (1) cada porta de `*_SIMULADA_PORTA=NNNN` ou `PORT=NNNN` tem UM dono, e `PORT` não se repete
 *      (duas instâncias do app na mesma porta);
 *  (2) todo `127.0.0.1:NNNN` escrito em URL (app, simulada, curl de saúde) aponta para uma porta
 *      DECLARADA no mesmo job ou para o Supabase local;
 *  (3) as três simuladas estão declaradas em algum job.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SUPABASE_LOCAL = new Set(["54321", "54322", "54323", "54324"]);
const ACAO = "banco-descartavel-pronto";

/** o texto sem comentários (linhas de comentário e `#…` depois de espaço, com ou sem espaço após o #) */
export function semComentarios(texto: string): string {
  return texto
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .map((l) => l.replace(/\s#.*$/, ""))
    .join("\n");
}

/** porta -> quem a pede, com repetição (PORT duas vezes = dois donos) */
export function portasDeclaradas(texto: string): Map<string, string[]> {
  const mapa = new Map<string, string[]>();
  const limpo = semComentarios(texto);
  for (const m of limpo.matchAll(
    /(?<![A-Za-z0-9_])([A-Z][A-Z0-9_]*_SIMULADA_PORTA|PORT)=(\d{2,5})\b/g,
  )) {
    const [, nome, porta] = m;
    if (!nome || !porta) continue;
    const dono = nome === "PORT" ? "PORT(app)" : nome;
    const atuais = mapa.get(porta) ?? [];
    // só o PORT conta repetição (duas instâncias do app); a mesma simulada com o mesmo valor, não
    mapa.set(porta, dono === "PORT(app)" || !atuais.includes(dono) ? [...atuais, dono] : atuais);
  }
  return mapa;
}

/** portas pedidas por mais de um dono, ou por PORT mais de uma vez, num mesmo escopo */
export function repetidas(escopo: string): string[] {
  return [...portasDeclaradas(escopo)]
    .filter(([, donos]) => donos.length > 1)
    .map(([p, d]) => `${p}: ${d.join(", ")}`);
}

/** portas escritas em `127.0.0.1:NNNN` que ninguém declarou no escopo */
export function urlsSemDono(escopo: string): string[] {
  const declaradas = new Set<string>([...SUPABASE_LOCAL, ...portasDeclaradas(escopo).keys()]);
  const soltas = new Set<string>();
  for (const m of semComentarios(escopo).matchAll(/127\.0\.0\.1:(\d{2,5})\b/g)) {
    if (m[1] && !declaradas.has(m[1])) soltas.add(m[1]);
  }
  return [...soltas].sort();
}

/** job -> texto do job (workflow) com a ação composta junto, se o job a usa */
export function escoposPorJob(workflow: string, acao: string): Map<string, string> {
  const escopos = new Map<string, string>();
  let nome: string | null = null;
  let corpo: string[] = [];
  let dentroDeJobs = false;
  const fecha = () => {
    if (nome) {
      const texto = corpo.join("\n");
      // a ação entra só no job que a USA (uses:), não no que a cita em comentário ou texto
      const usa = new RegExp(`uses:\\s*\\S*${ACAO}`).test(semComentarios(texto));
      escopos.set(nome, usa ? `${texto}\n${acao}` : texto);
    }
  };
  for (const linha of workflow.split("\n")) {
    if (/^jobs:\s*$/.test(linha)) {
      dentroDeJobs = true;
      continue;
    }
    if (dentroDeJobs && /^[^\s#]/.test(linha) && !/^jobs:/.test(linha)) {
      fecha();
      nome = null;
      dentroDeJobs = false;
      continue;
    }
    const cabeca = dentroDeJobs ? /^ {2}([A-Za-z0-9_-]+):\s*(?:#.*)?$/.exec(linha) : null;
    if (cabeca) {
      fecha();
      nome = cabeca[1] ?? null;
      corpo = [];
      continue;
    }
    if (nome) corpo.push(linha);
  }
  fecha();
  return escopos;
}

describe("portas do e2e no CI", () => {
  it("dois donos na mesma porta, ou PORT repetido no escopo, é achado (o caso da 4020)", () => {
    expect(
      repetidas("IA_SIMULADA_PORTA=4020 node ia.mjs\nSTRIPE_SIMULADA_PORTA=4020 node stripe.mjs"),
    ).toEqual(["4020: IA_SIMULADA_PORTA, STRIPE_SIMULADA_PORTA"]);
    expect(repetidas("SOFIA_IA_SIMULADA_PORTA=4020 STRIPE_SIMULADA_PORTA=4020")).toEqual([
      "4020: SOFIA_IA_SIMULADA_PORTA, STRIPE_SIMULADA_PORTA",
    ]);
    expect(repetidas("PORT=3100 node a.mjs\nPORT=3100 node b.mjs")).toEqual([
      "3100: PORT(app), PORT(app)",
    ]);
    expect(repetidas("EVOLUTION_SIMULADA_PORTA=4010 PORT=3100 PORT=3101")).toEqual([]);
    // comentário não conta como dono
    expect(repetidas("# antes: IA_SIMULADA_PORTA=4020\nSTRIPE_SIMULADA_PORTA=4020")).toEqual([]);
  });

  it("URL com porta que ninguém declarou é achada, e comentário não conta", () => {
    expect(urlsSemDono("IA_SIMULADA_PORTA=4030 SOFIA_IA_SIMULADA=http://127.0.0.1:4020")).toEqual([
      "4020",
    ]);
    expect(
      urlsSemDono(
        "IA_SIMULADA_PORTA=4030 SOFIA_IA_SIMULADA=http://127.0.0.1:4030 curl http://127.0.0.1:54322",
      ),
    ).toEqual([]);
    expect(urlsSemDono("PORT=3101\n# antes: 127.0.0.1:4020\ncurl http://127.0.0.1:3101/")).toEqual(
      [],
    );
  });

  it("o mesmo PORT em jobs diferentes passa; no mesmo job (com a ação) é achado", () => {
    const acao = "NODE_ENV=production PORT=3100 node app.mjs";
    const duas = `jobs:
  a:
    steps:
      - uses: ./.github/actions/banco-descartavel-pronto
      - run: PORT=3100 node outro.mjs
  b:
    steps:
      - run: PORT=3100 node app.mjs
`;
    const escopos = escoposPorJob(duas, acao);
    expect([...escopos.keys()]).toEqual(["a", "b"]);
    expect(repetidas(escopos.get("a") ?? "")).toEqual(["3100: PORT(app), PORT(app)"]);
    expect(repetidas(escopos.get("b") ?? "")).toEqual([]);
  });

  it("o parser de jobs aguenta comentário no cabeçalho, comentário na coluna 0 e citação da ação", () => {
    const acao = "PORT=3100 node app.mjs";
    const yml = `jobs:
  a: # job com comentário no cabeçalho
    steps:
      - uses: ./.github/actions/banco-descartavel-pronto
# separador na coluna 0
  b:
    steps:
      - run: echo "banco-descartavel-pronto" && PORT=3100 node outro.mjs
      - run: node x.mjs #PORT=3100
`;
    const escopos = escoposPorJob(yml, acao);
    expect([...escopos.keys()]).toEqual(["a", "b"]);
    // a ação entra no job a (uses:) e não no b (só cita o nome); #PORT=3100 é comentário
    expect(repetidas(escopos.get("a") ?? "")).toEqual([]);
    expect(portasDeclaradas(escopos.get("a") ?? "").get("3100")).toEqual(["PORT(app)"]);
    expect(portasDeclaradas(escopos.get("b") ?? "").get("3100")).toEqual(["PORT(app)"]);
    // a mesma simulada com o mesmo valor repetida no escopo não é colisão
    expect(repetidas("IA_SIMULADA_PORTA=4030\nIA_SIMULADA_PORTA=4030")).toEqual([]);
  });

  it("nenhuma porta do CI tem dois donos por job, e toda URL aponta para porta declarada", () => {
    const acao = readFileSync(".github/actions/banco-descartavel-pronto/action.yml", "utf8");
    const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
    const escopos = escoposPorJob(workflow, acao);
    expect(escopos.size).toBeGreaterThan(1);
    const donos: string[] = [];
    for (const [job, texto] of escopos) {
      expect(repetidas(texto), `job ${job}`).toEqual([]);
      expect(urlsSemDono(texto), `job ${job}`).toEqual([]);
      donos.push(...[...portasDeclaradas(texto).values()].flat());
    }
    // as três simuladas estão declaradas (se uma sumir do CI, este teste avisa)
    for (const dono of ["EVOLUTION_SIMULADA_PORTA", "IA_SIMULADA_PORTA", "STRIPE_SIMULADA_PORTA"]) {
      expect(donos, dono).toContain(dono);
    }
  });
});
