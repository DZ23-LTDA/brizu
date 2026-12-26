import { describe, expect, it } from "vitest";

import {
  arquivoIcs,
  linkDoGoogleAgenda,
  type Compromisso,
} from "@/lib/agenda/expediente/calendario";
import { veioDoWhatsApp } from "@/lib/atendimento/origem-whatsapp";

const base: Compromisso = {
  id: "ag-1",
  titulo: "Corte com Mateo — Barbearia",
  inicio: new Date("2026-09-22T13:00:00.000Z"),
  fim: new Date("2026-09-22T13:30:00.000Z"),
  local: "Rua A, 10; fundos, Brasília",
  detalhes: "Linha um\nbarra \\ fim",
  fuso: "America/Manaus",
};
const agora = new Date("2026-09-01T10:00:00.000Z");
/** desfaz a dobra de linha, como o programa de calendário faz */
const desdobrar = (ics: string) => ics.replace(/\r\n /g, "").split("\r\n");

describe("arquivo .ics", () => {
  it("leva instantes em UTC, o fuso da loja e termina as linhas com CRLF", () => {
    const linhas = desdobrar(arquivoIcs(base, agora));
    expect(linhas).toEqual(
      expect.arrayContaining([
        "BEGIN:VCALENDAR",
        "X-WR-TIMEZONE:America/Manaus",
        "UID:ag-1@brizu",
        "DTSTAMP:20260901T100000Z",
        "DTSTART:20260922T130000Z",
        "DTEND:20260922T133000Z",
        "END:VCALENDAR",
      ]),
    );
    expect(arquivoIcs(base, agora).replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });

  it("escapa vírgula, ponto e vírgula, barra e quebra de linha", () => {
    const linhas = desdobrar(arquivoIcs(base, agora));
    expect(linhas).toContain("LOCATION:Rua A\\, 10\\; fundos\\, Brasília");
    expect(linhas).toContain("DESCRIPTION:Linha um\\nbarra \\\\ fim");
  });

  it("um nome de loja não consegue abrir outra propriedade no arquivo", () => {
    const linhas = desdobrar(arquivoIcs({ ...base, titulo: "X\r\nATTENDEE:a@b.c" }, agora));
    expect(linhas.some((l) => l.startsWith("ATTENDEE"))).toBe(false);
  });

  it("retorno de carro sozinho e outros controles não abrem linha no arquivo", () => {
    const ics = arquivoIcs({ ...base, local: "A\rBEGIN:VALARM\u0000\u000bfim" }, agora);
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/\p{Cc}/u);
    expect(desdobrar(ics)).toContain("LOCATION:A\\nBEGIN:VALARM  fim");
  });

  it("dobra linhas longas em até 75 octetos sem partir acento nem emoji", () => {
    const titulo = "Coloração e hidratação ✂️💈 ".repeat(8);
    const ics = arquivoIcs({ ...base, titulo }, agora);
    for (const linha of ics.split("\r\n"))
      expect(new TextEncoder().encode(linha).length).toBeLessThanOrEqual(75);
    expect(desdobrar(ics)).toContain(`SUMMARY:${titulo}`);
  });

  it("sem endereço não escreve LOCATION, nem location no Google", () => {
    expect(arquivoIcs({ ...base, local: "" }, agora)).not.toContain("LOCATION");
    const url = new URL(linkDoGoogleAgenda({ ...base, local: "" }));
    expect(url.searchParams.has("location")).toBe(false);
    expect(url.searchParams.get("dates")).toBe("20260922T130000Z/20260922T133000Z");
    expect(url.searchParams.get("ctz")).toBe("America/Manaus");
  });
});

describe("veio do WhatsApp", () => {
  it.each([
    ["?via=whatsapp", "", true],
    ["", "https://web.whatsapp.com/", true],
    ["", "https://l.wl.co/l?u=x", true],
    ["", "https://chat.whatsapp.com/", true],
    ["", "https://www.whatsapp.com/", true],
    ["", "https://wa.me/", true],
    ["", "https://falsowhatsapp.com/", false],
    ["?via=instagram", "", false],
    ["", "https://web.whatsapp.com.exemplo.com/", false],
    ["", "nao-e-url", false],
    ["", "", false],
  ])("busca %j e origem %j => %s", (busca, referrer, esperado) => {
    expect(veioDoWhatsApp(busca, referrer)).toBe(esperado);
  });
});

describe("evento provisório e instantes em UTC", () => {
  const c = {
    id: "ag-1",
    titulo: "A confirmar: Massagem — Spa Lua",
    // 09:00 em Manaus (UTC-4) = 13:00 UTC; o fuso nunca desloca o instante gravado
    inicio: new Date("2099-01-02T13:00:00Z"),
    fim: new Date("2099-01-02T14:00:00Z"),
    local: "",
    detalhes: "Massagem",
    fuso: "America/Manaus",
    provisorio: true,
  };

  it("pendente sai como STATUS:TENTATIVE; confirmado não leva a linha", () => {
    expect(arquivoIcs(c, new Date("2099-01-01T00:00:00Z"))).toContain("STATUS:TENTATIVE");
    expect(arquivoIcs({ ...c, provisorio: false }, new Date("2099-01-01T00:00:00Z"))).not.toContain(
      "STATUS:",
    );
  });

  it("o .ics e o link do Google saem do instante em UTC, qualquer que seja o fuso", () => {
    const ics = arquivoIcs(c, new Date("2099-01-01T00:00:00Z"));
    expect(ics).toContain("DTSTART:20990102T130000Z");
    expect(ics).toContain("DTEND:20990102T140000Z");
    const g = new URL(linkDoGoogleAgenda(c));
    expect(g.searchParams.get("dates")).toBe("20990102T130000Z/20990102T140000Z");
    // o mesmo instante em outro fuso dá o mesmo arquivo de horários
    const sp = arquivoIcs({ ...c, fuso: "America/Sao_Paulo" }, new Date("2099-01-01T00:00:00Z"));
    expect(sp).toContain("DTSTART:20990102T130000Z");
  });
});
