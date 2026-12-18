import { describe, expect, it } from "vitest";

import {
  lerEscolhaDoLink,
  linhaDeAgendarDeNovo,
  linkDeAgendarDeNovo,
} from "@/lib/link-de-agendamento";
import { textoDoLembrete } from "@/lib/lembrete-texto";

const dados = { slug: "dom-pedro", servicoId: "s 1", profissionalId: "p&1" };

describe("link de agendar de novo", () => {
  it("monta o endereço com os ids codificados, que voltam iguais", () => {
    const link = linkDeAgendarDeNovo({ ...dados, origem: "https://brizu.app/" })!;
    expect(link).toBe("https://brizu.app/agendar/dom-pedro?servico=s+1&profissional=p%261");
    expect(lerEscolhaDoLink(new URL(link).search)).toEqual({
      servico: "s 1",
      profissional: "p&1",
    });
  });

  it("origem vazia: caminho relativo, para o botão do app", () => {
    expect(linkDeAgendarDeNovo({ ...dados, origem: "" })).toMatch(/^\/agendar\/dom-pedro\?/);
  });

  it.each(["slug", "servicoId", "profissionalId"] as const)("sem %s não há link", (falta) => {
    expect(linkDeAgendarDeNovo({ ...dados, origem: "", [falta]: null })).toBeNull();
  });

  it("endereço sem os dois parâmetros não é um pedido de agendar de novo", () => {
    expect(lerEscolhaDoLink("")).toBeNull();
    expect(lerEscolhaDoLink("?utm_source=x")).toBeNull();
    expect(lerEscolhaDoLink("?servico=s1")).toEqual({ servico: "s1", profissional: "" });
  });

  it("a linha das mensagens só existe com origem", () => {
    expect(linhaDeAgendarDeNovo({ ...dados, origem: null })).toBeNull();
    expect(linhaDeAgendarDeNovo({ ...dados, origem: "https://brizu.app" })).toBe(
      "Para marcar o mesmo de novo depois: https://brizu.app/agendar/dom-pedro?servico=s+1&profissional=p%261&via=whatsapp",
    );
  });

  it("o lembrete leva a linha antes da despedida, e sem ela fica como antes", () => {
    const base = {
      cliente: "Ana",
      loja: { name: "Dom Pedro" },
      quando: "amanhã",
      dataHora: "10/01 às 09:00",
      temConta: false,
      origem: "https://brizu.app",
    };
    const sem = textoDoLembrete(base).split("\n");
    const com = textoDoLembrete({ ...base, deNovo: "LINHA" }).split("\n");
    expect(com).toEqual([...sem.slice(0, -1), "LINHA", sem.at(-1)]);
  });
});
