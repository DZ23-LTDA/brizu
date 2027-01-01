import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { criarContadorDePassos, type DependenciasDoContador } from "@/lib/agendar-passos";

const LOJA = "8168d0a4-7279-4359-8454-242311f7d2e3";
const OUTRA = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a";

/** Navegador de mentira: a fila de "ocioso" só anda quando o teste manda. */
function montar(armazenamento: DependenciasDoContador["armazenamento"] = memoria()) {
  const fila: Array<() => void> = [];
  const enviados: string[] = [];
  const contar = criarContadorDePassos({
    agendar: (fn) => void fila.push(fn),
    enviar: (corpo) => void enviados.push(corpo),
    armazenamento,
  });
  return { contar, enviados, esvaziar: () => fila.splice(0).forEach((fn) => fn()), fila };
}
function memoria() {
  const dados = new Map<string, string>();
  const armazenamento = {
    getItem: (k: string) => dados.get(k) ?? null,
    setItem: (k: string, v: string) => void dados.set(k, v),
  };
  return () => armazenamento;
}

describe("contagem anônima dos passos do /agendar", () => {
  it("não envia na hora: só quando o navegador fica ocioso", () => {
    const { contar, enviados, esvaziar, fila } = montar();
    contar(LOJA, "service_selected");
    expect(enviados).toEqual([]);
    expect(fila).toHaveLength(1);
    esvaziar();
    expect(enviados).toHaveLength(1);
  });

  it("manda só o nome do passo e o id da loja, nada mais", () => {
    const { contar, enviados, esvaziar } = montar();
    contar(LOJA, "time_selected");
    esvaziar();
    expect(JSON.parse(enviados[0]!)).toEqual({ event: "time_selected", shopId: LOJA });
  });

  it("cada passo vale uma vez por aba e por loja", () => {
    const { contar, enviados, esvaziar } = montar();
    contar(LOJA, "date_selected");
    contar(LOJA, "date_selected");
    contar(LOJA, "service_selected");
    contar(OUTRA, "date_selected");
    esvaziar();
    expect(enviados.map((c) => JSON.parse(c))).toEqual([
      { event: "date_selected", shopId: LOJA },
      { event: "service_selected", shopId: LOJA },
      { event: "date_selected", shopId: OUTRA },
    ]);
  });

  it("recarregar a página na mesma aba não conta de novo (marca no sessionStorage)", () => {
    const guardado = memoria();
    const primeira = montar(guardado);
    primeira.contar(LOJA, "booking_started");
    primeira.esvaziar();
    const depoisDeRecarregar = montar(guardado);
    depoisDeRecarregar.contar(LOJA, "booking_started");
    depoisDeRecarregar.esvaziar();
    expect(primeira.enviados).toHaveLength(1);
    expect(depoisDeRecarregar.enviados).toEqual([]);
  });

  it("sem sessionStorage (ou com ele quebrado) conta uma vez pela memória da aba", () => {
    for (const armazenamento of [
      () => null,
      () => ({
        getItem: () => null,
        setItem: () => {
          throw new Error("cheio");
        },
      }),
      () => ({
        getItem: () => {
          throw new Error("particionado");
        },
        setItem: () => undefined,
      }),
      () => {
        throw new Error("bloqueado");
      },
    ]) {
      const { contar, enviados, esvaziar } = montar(armazenamento);
      contar(LOJA, "booking_started");
      contar(LOJA, "booking_started");
      esvaziar();
      expect(enviados).toHaveLength(1);
    }
  });

  it("loja ainda desconhecida não conta nem guarda marca", () => {
    const { contar, fila } = montar();
    contar(undefined, "booking_started");
    contar(null, "booking_started");
    contar("", "booking_started");
    expect(fila).toEqual([]);
  });

  it("falha no envio nunca chega a quem clicou", () => {
    const fila: Array<() => void> = [];
    const contar = criarContadorDePassos({
      agendar: (fn) => void fila.push(fn),
      enviar: () => {
        throw new Error("rede");
      },
      armazenamento: memoria(),
    });
    expect(() => contar(LOJA, "service_selected")).not.toThrow();
    expect(() => fila.forEach((fn) => fn())).not.toThrow();
  });

  it("falha ao agendar o envio também não chega a quem clicou", () => {
    const contar = criarContadorDePassos({
      agendar: () => {
        throw new Error("sem ocioso");
      },
      enviar: vi.fn(),
      armazenamento: memoria(),
    });
    expect(() => contar(LOJA, "service_selected")).not.toThrow();
  });
});

describe("o /agendar emite os passos sem pesar", () => {
  const rota = readFileSync("src/routes/agendar.$shopSlug.tsx", "utf8");
  const modulo = ["src/lib/agendar-passos.ts", "src/lib/infra/envio-no-ocio.ts"]
    .map((arquivo) => readFileSync(arquivo, "utf8"))
    .join("\n");

  it.each([
    "booking_started",
    "service_selected",
    "professional_selected",
    "date_selected",
    "time_selected",
  ])("emite %s", (passo) => {
    expect(rota).toContain(`contarPassoDoAgendamento(`);
    expect(rota).toMatch(new RegExp(`contarPassoDoAgendamento\\([^)]*"${passo}"\\)`));
  });

  it("nunca espera pelo envio (nada de await ou then na chamada)", () => {
    const chamadas = rota.match(/^.*contarPassoDoAgendamento\(.*$/gm) ?? [];
    expect(chamadas.length).toBeGreaterThanOrEqual(6);
    for (const linha of chamadas) expect(linha).not.toMatch(/await|\.then|return /);
  });

  it("profissional único conta o passo do profissional (senão o funil quebra)", () => {
    expect(rota).toMatch(
      /if \(unico\) contarPassoDoAgendamento\(shopId, "professional_selected"\)/,
    );
  });

  it("o envio usa ocioso, sendBeacon e keepalive; sem cookie nem identificador", () => {
    expect(modulo).toContain("requestIdleCallback");
    expect(modulo).toContain("sendBeacon");
    expect(modulo).toContain("keepalive: true");
    expect(modulo).not.toMatch(/document\.cookie|localStorage|userAgent|crypto\.randomUUID/);
  });
});
