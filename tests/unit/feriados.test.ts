import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _usarTransporteParaTeste,
  _zerarFeriadosParaTeste,
  buscarFeriados,
  dataValida,
  lerFeriados,
  urlFeriados,
} from "@/lib/agenda/expediente/feriados.server";
import {
  dataDaMarca,
  dataDaMarcaDiaFechado,
  dataDaMarcaRegional,
  dataDoDiaFechado,
  hojeNoFuso,
  juntarRegionaisPorData,
  marcaDiaFechado,
  marcaFeriado,
  marcaRegional,
  rotuloData,
} from "@/lib/agenda/expediente/feriados-agenda";

const RESPOSTA_2026 = [
  { date: "2026-01-01", name: "Confraternização mundial", type: "national" },
  { date: "2026-12-25", name: "Natal", type: "national" },
  { date: "2026-11-20", name: "Dia da consciência negra", type: "national" },
];

function json(corpo: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("lerFeriados (validação da resposta da BrasilAPI)", () => {
  it("ordena por data e mantém só nome e data", () => {
    expect(lerFeriados(RESPOSTA_2026, 2026)).toEqual([
      { data: "2026-01-01", nome: "Confraternização mundial" },
      { data: "2026-11-20", nome: "Dia da consciência negra" },
      { data: "2026-12-25", nome: "Natal" },
    ]);
  });

  it("descarta data inválida, de outro ano, repetida, não nacional e nome com HTML", () => {
    const lista = lerFeriados(
      [
        { date: "2026-02-30", name: "Data que não existe", type: "national" },
        { date: "2027-01-01", name: "Outro ano", type: "national" },
        { date: "2026-12-25", name: "Natal", type: "national" },
        { date: "2026-12-25", name: "Natal repetido", type: "national" },
        { date: "2026-07-09", name: "Revolução", type: "state" },
        { date: "2026-05-01", name: "<script>x</script>Dia do trabalho", type: "national" },
        { date: "2026-06-04", name: "", type: "national" },
        "lixo",
        null,
      ],
      2026,
    );
    expect(lista).toEqual([
      { data: "2026-05-01", nome: "scriptx/scriptDia do trabalho" },
      { data: "2026-12-25", nome: "Natal" },
    ]);
  });

  it("devolve null quando não é lista ou não sobra nada", () => {
    expect(lerFeriados({ erro: true }, 2026)).toBeNull();
    expect(lerFeriados([], 2026)).toBeNull();
  });

  it("dataValida recusa datas que o Date faria rolar", () => {
    expect(dataValida("2026-12-25")).toBe(true);
    expect(dataValida("2026-02-29")).toBe(false);
    expect(dataValida("2026-13-01")).toBe(false);
    expect(dataValida("25/12/2026")).toBe(false);
  });
});

describe("buscarFeriados (rede, cache e limites)", () => {
  beforeEach(() => {
    _zerarFeriadosParaTeste();
  });
  afterEach(() => {
    _usarTransporteParaTeste(null);
    vi.useRealTimers();
  });

  it("chama o endereço exato da BrasilAPI e guarda em cache por ano", async () => {
    const chamadas: string[] = [];
    _usarTransporteParaTeste(async (url) => {
      chamadas.push(url);
      return json(RESPOSTA_2026);
    });
    const a = await buscarFeriados(2026);
    const b = await buscarFeriados(2026);
    expect(a).toHaveLength(3);
    expect(b).toEqual(a);
    expect(chamadas).toEqual(["https://brasilapi.com.br/api/feriados/v1/2026"]);
    expect(urlFeriados(2027)).toBe("https://brasilapi.com.br/api/feriados/v1/2027");
  });

  it("visitas simultâneas esperam a mesma busca", async () => {
    let chamadas = 0;
    _usarTransporteParaTeste(async () => {
      chamadas += 1;
      return json(RESPOSTA_2026);
    });
    await Promise.all([buscarFeriados(2026), buscarFeriados(2026), buscarFeriados(2026)]);
    expect(chamadas).toBe(1);
  });

  it("não segue redirecionamento para outro host", async () => {
    const chamadas: string[] = [];
    _usarTransporteParaTeste(async (url) => {
      chamadas.push(url);
      return new Response(null, { status: 302, headers: { location: "https://evil.example/x" } });
    });
    expect(await buscarFeriados(2026)).toBeNull();
    expect(chamadas).toHaveLength(1);
  });

  it("recusa corpo grande demais e resposta de erro", async () => {
    _usarTransporteParaTeste(async () => json("x".repeat(70_000)));
    expect(await buscarFeriados(2026)).toBeNull();
    _zerarFeriadosParaTeste();
    _usarTransporteParaTeste(async () => json({ message: "erro" }, 500));
    expect(await buscarFeriados(2026)).toBeNull();
  });

  it("depois de falhar espera antes de tentar de novo e mantém o último resultado bom", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-23T12:00:00Z"));
    let falhar = false;
    let chamadas = 0;
    _usarTransporteParaTeste(async () => {
      chamadas += 1;
      if (falhar) throw new Error("rede fora");
      return json(RESPOSTA_2026);
    });
    expect(await buscarFeriados(2026)).toHaveLength(3);
    falhar = true;
    vi.setSystemTime(new Date("2026-11-24T13:00:00Z")); // cache de 24 h venceu
    expect(await buscarFeriados(2026)).toHaveLength(3); // serve o último bom
    expect(await buscarFeriados(2026)).toHaveLength(3);
    expect(chamadas).toBe(2); // segunda chamada não foi à rede (em espera)
  });

  it("recusa ano fora da faixa sem ir à rede", async () => {
    const t = vi.fn();
    _usarTransporteParaTeste(t);
    expect(await buscarFeriados(1500)).toBeNull();
    expect(await buscarFeriados(2026.5)).toBeNull();
    expect(t).not.toHaveBeenCalled();
  });
});

describe("regras puras dos feriados na agenda", () => {
  it("marca e lê a marca do bloqueio", () => {
    expect(marcaFeriado("2026-12-25")).toBe("feriado_nacional:2026-12-25");
    expect(dataDaMarca("feriado_nacional:2026-12-25")).toBe("2026-12-25");
    expect(dataDaMarca("folga da Ana")).toBeNull();
    expect(dataDaMarca(null)).toBeNull();
    expect(dataDaMarca("feriado_nacional:natal")).toBeNull();
  });

  it("marcas do feriado regional e do dia fechado não se confundem com a nacional", () => {
    expect(marcaRegional("2026-12-08")).toBe("feriado_regional:2026-12-08");
    expect(marcaDiaFechado("2026-03-03")).toBe("dia_fechado:2026-03-03");
    expect(dataDaMarcaRegional("feriado_regional:2026-12-08")).toBe("2026-12-08");
    expect(dataDaMarcaDiaFechado("dia_fechado:2026-03-03")).toBe("2026-03-03");
    expect(dataDaMarca("feriado_regional:2026-12-08")).toBeNull();
    expect(dataDaMarcaRegional("feriado_nacional:2026-12-25")).toBeNull();
    expect(dataDaMarcaDiaFechado("dia_fechado:amanha")).toBeNull();
  });

  it("hoje no fuso da loja (São Paulo ainda é dia 23 às 01h UTC do dia 24)", () => {
    expect(hojeNoFuso("America/Sao_Paulo", new Date("2026-11-24T01:00:00Z"))).toBe("2026-11-23");
    expect(hojeNoFuso("UTC", new Date("2026-11-24T01:00:00Z"))).toBe("2026-11-24");
  });

  it("rótulo da data em português", () => {
    expect(rotuloData("2026-12-25")).toBe("sexta, 25 de dez");
    expect(rotuloData("2027-01-01")).toBe("sexta, 1 de jan");
  });
});

describe("juntarRegionaisPorData (um interruptor por dia)", () => {
  it("estadual e municipal na mesma data viram uma linha, com os dois nomes, como estadual", () => {
    expect(
      juntarRegionaisPorData([
        { data: "2026-07-09", nome: "Aniversário da cidade", tipo: "municipal" },
        { data: "2026-07-09", nome: "Revolução Constitucionalista", tipo: "estadual" },
        { data: "2026-12-08", nome: "Nossa Senhora da Conceição", tipo: "municipal" },
      ]),
    ).toEqual([
      {
        data: "2026-07-09",
        nome: "Aniversário da cidade / Revolução Constitucionalista",
        tipo: "estadual",
      },
      { data: "2026-12-08", nome: "Nossa Senhora da Conceição", tipo: "municipal" },
    ]);
  });

  it("não repete o mesmo nome, ordena por data e trata tipo desconhecido como municipal", () => {
    expect(
      juntarRegionaisPorData([
        { data: "2026-12-08", nome: "Padroeira", tipo: "outro" },
        { data: "2026-01-25", nome: "Aniversário", tipo: "municipal" },
        { data: "2026-12-08", nome: "Padroeira", tipo: "municipal" },
      ]),
    ).toEqual([
      { data: "2026-01-25", nome: "Aniversário", tipo: "municipal" },
      { data: "2026-12-08", nome: "Padroeira", tipo: "municipal" },
    ]);
    expect(juntarRegionaisPorData([])).toEqual([]);
  });
});

describe("dataDoDiaFechado (as três marcas de dia em que a loja fecha)", () => {
  it("lê a data das três marcas", () => {
    expect(dataDoDiaFechado("feriado_nacional:2026-12-25")).toBe("2026-12-25");
    expect(dataDoDiaFechado("feriado_regional:2026-07-09")).toBe("2026-07-09");
    expect(dataDoDiaFechado("dia_fechado:2026-03-03")).toBe("2026-03-03");
  });

  it("nulo para outro motivo, marca sem data válida ou vazio", () => {
    expect(dataDoDiaFechado("reforma")).toBeNull();
    expect(dataDoDiaFechado("google:2026-12-25")).toBeNull();
    expect(dataDoDiaFechado("dia_fechado:2026-3-3")).toBeNull();
    expect(dataDoDiaFechado(null)).toBeNull();
    expect(dataDoDiaFechado(undefined)).toBeNull();
  });
});
