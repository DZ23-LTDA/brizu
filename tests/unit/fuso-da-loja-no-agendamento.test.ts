import { describe, expect, it } from "vitest";
import { format } from "date-fns";
import { diaJaPassou, formatQuando, fusoValido, hojeNoFuso } from "@/lib/datetime";

/*
 * TEC-15: data e hora do agendamento ficam no fuso da LOJA em todas as etapas
 * (escolha do dia, resumo, dados, confirmação e rascunho restaurado), não no do
 * navegador. O instante UTC enviado ao servidor não muda.
 */
describe("fuso da loja no agendamento (TEC-15)", () => {
  const INSTANTE = "2026-12-09T01:30:00.000Z"; // 08/12 22:30 em São Paulo

  it("o 'Quando' mostra o dia e a hora da loja, não os do UTC", () => {
    expect(formatQuando(INSTANTE, "America/Sao_Paulo")).toBe("08/12/2026 às 22:30");
    expect(formatQuando(INSTANTE, "UTC")).toBe("09/12/2026 às 01:30");
  });

  it("'hoje' é o dia de calendário da loja, mesmo com o relógio UTC já no dia seguinte", () => {
    const hoje = hojeNoFuso("America/Sao_Paulo", new Date(INSTANTE));
    expect(format(hoje, "yyyy-MM-dd")).toBe("2026-12-08");
    expect(hoje.getDay()).toBe(2); // terça-feira
    expect(format(hojeNoFuso("UTC", new Date(INSTANTE)), "yyyy-MM-dd")).toBe("2026-12-09");
  });

  it("fuso inválido na loja cai no padrão em vez de derrubar a tela", () => {
    expect(fusoValido("Lua/Base_Alfa")).toBe("America/Sao_Paulo");
    expect(fusoValido(null)).toBe("America/Sao_Paulo");
    expect(fusoValido("America/Manaus")).toBe("America/Manaus");
    expect(formatQuando(INSTANTE, "Lua/Base_Alfa")).toBe("08/12/2026 às 22:30");
  });

  it("data escolhida antes da meia-noite da loja vira 'passada' depois dela", () => {
    const escolhida = hojeNoFuso("America/Sao_Paulo", new Date("2026-12-09T02:59:00.000Z")); // 08/12
    const antes = format(
      hojeNoFuso("America/Sao_Paulo", new Date("2026-12-09T02:59:00.000Z")),
      "yyyy-MM-dd",
    );
    const depois = format(
      hojeNoFuso("America/Sao_Paulo", new Date("2026-12-09T03:01:00.000Z")),
      "yyyy-MM-dd",
    );
    expect(diaJaPassou(escolhida, antes)).toBe(false);
    expect(diaJaPassou(escolhida, depois)).toBe(true);
  });

  it("a página de agendar invalida a data escolhida quando o dia da loja passa", async () => {
    const { readFileSync } = await import("node:fs");
    const pagina = readFileSync("src/routes/agendar.$shopSlug.tsx", "utf8");
    // só com a loja (e o fuso dela) carregada; o "hoje" é calculado no fuso efetivo
    expect(pagina).toMatch(/if \(!date \|\| !fusoDaLoja\) return;/);
    expect(pagina).toMatch(
      /hojeNoFuso\(fusoDaLoja\)[\s\S]*?if \(!diaJaPassou\(date, hojeDaLoja\)\) return;[\s\S]*?setDate\(null\);\s*setSlot\(null\);/,
    );
  });

  it("o dia gerado fica ao meio-dia: o mesmo dia de calendário em qualquer fuso do navegador", () => {
    expect(hojeNoFuso("America/Sao_Paulo", new Date(INSTANTE)).getHours()).toBe(12);
  });

  it("as telas do assistente usam o fuso da loja, não format() do navegador", async () => {
    const { readFileSync } = await import("node:fs");
    const passos = readFileSync("src/components/booking-wizard/BookingWizardSteps.tsx", "utf8");
    const pagina = readFileSync("src/routes/agendar.$shopSlug.tsx", "utf8");
    expect(passos).not.toMatch(/format\(slot\.start, "dd\/MM\/yyyy"\)/);
    expect(passos).toMatch(/hojeNoFuso\(tz, new Date\(agora\)\)/);
    expect(pagina).not.toMatch(/format\(new Date\(draft\.time\), "HH:mm"\)/);
  });
});
