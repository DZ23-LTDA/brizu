import { describe, expect, it, vi } from "vitest";
import { RESPOSTA_VAZIA, slugDaPolitica, type LinhaDaPolitica } from "@/lib/loja/politica-publica";
import { lerPoliticaPublica, type FontesDaPolitica } from "@/lib/loja/politica-publica.server";

/**
 * Leitura PÚBLICA com service role: entrada pelo slug validado; tudo o que não se
 * mostra dá a MESMA resposta vazia; limite por IP antes de qualquer leitura; só os
 * quatro números e o sinal no corpo.
 */
const LOJA = "11111111-2222-4333-8444-555555555555";
const linha = (extra: Partial<LinhaDaPolitica> = {}): LinhaDaPolitica => ({
  free_window_hours: 24,
  partial_window_hours: 2,
  partial_percent: 30,
  no_show_percent: 100,
  enabled: true,
  ...extra,
});

function fontes(sobre: Partial<FontesDaPolitica> = {}) {
  const f = {
    limitar: vi.fn(async () => true),
    lojaPublicaPorSlug: vi.fn(async () => LOJA as string | null),
    linhaDaPolitica: vi.fn(async () => linha() as LinhaDaPolitica | null),
    pedeSinal: vi.fn(async () => false),
    ...sobre,
  };
  return f;
}

describe("leitura pública da política", () => {
  it("estabelecimento publicado com política ligada: só os quatro números e o sinal", async () => {
    const r = await lerPoliticaPublica("spa-lua", fontes({ pedeSinal: async () => true }));
    expect(r).toEqual({
      politica: {
        janelaGratuitaHoras: 24,
        janelaParcialHoras: 2,
        percentualParcial: 30,
        percentualFalta: 100,
      },
      pedeSinal: true,
    });
    expect(Object.keys(r).sort()).toEqual(["pedeSinal", "politica"]);
    expect(Object.keys(r.politica!).sort()).toEqual([
      "janelaGratuitaHoras",
      "janelaParcialHoras",
      "percentualFalta",
      "percentualParcial",
    ]);
  });

  it("não publicado, suspenso, com agendamento desligado ou inexistente: a MESMA resposta vazia, sem ler a política", async () => {
    // todos caem em "nenhum estabelecimento público com este slug"
    const f = fontes({ lojaPublicaPorSlug: async () => null });
    const r = await lerPoliticaPublica("qualquer-um", f);
    expect(r).toEqual(RESPOSTA_VAZIA);
    expect(f.linhaDaPolitica).not.toHaveBeenCalled();
    expect(f.pedeSinal).not.toHaveBeenCalled();
    // e a resposta é idêntica a de uma política desligada sem sinal (nada que revele a diferença)
    const desligada = await lerPoliticaPublica(
      "spa-lua",
      fontes({ linhaDaPolitica: async () => linha({ enabled: false }) }),
    );
    expect(desligada).toEqual(r);
    const semLinha = await lerPoliticaPublica(
      "spa-lua",
      fontes({ linhaDaPolitica: async () => null }),
    );
    expect(semLinha).toEqual(r);
    expect(JSON.stringify(desligada)).toBe(JSON.stringify(r));
  });

  it("política desligada mas com sinal: só diz do sinal, que o pagamento público já mostra", async () => {
    const r = await lerPoliticaPublica(
      "spa-lua",
      fontes({
        linhaDaPolitica: async () => linha({ enabled: false }),
        pedeSinal: async () => true,
      }),
    );
    expect(r).toEqual({ politica: null, pedeSinal: true });
  });

  it("limite por IP estourado: recusa ANTES de tocar no banco", async () => {
    const f = fontes({ limitar: vi.fn(async () => false) });
    await expect(lerPoliticaPublica("spa-lua", f)).rejects.toThrow("rate_limit_exceeded");
    expect(f.lojaPublicaPorSlug).not.toHaveBeenCalled();
    expect(f.linhaDaPolitica).not.toHaveBeenCalled();
    expect(f.pedeSinal).not.toHaveBeenCalled();
  });

  it("erro de leitura propaga (a tela diz que não deu para ver; nunca inventa política)", async () => {
    await expect(
      lerPoliticaPublica(
        "spa-lua",
        fontes({
          linhaDaPolitica: async () => {
            throw new Error("politica_publica_leitura_falhou");
          },
        }),
      ),
    ).rejects.toThrow("politica_publica_leitura_falhou");
  });

  it("nada a mais sai: colunas extras da linha não vão para o corpo", async () => {
    const r = await lerPoliticaPublica(
      "spa-lua",
      fontes({
        linhaDaPolitica: async () =>
          ({ ...linha(), shop_id: LOJA, id: "x", created_at: "hoje" }) as LinhaDaPolitica,
      }),
    );
    expect(JSON.stringify(r)).not.toContain(LOJA);
    expect(JSON.stringify(r)).not.toContain("created_at");
  });
});

describe("entrada: slug validado", () => {
  it("aceita só minúsculas, dígitos e hífen, de 1 a 160", () => {
    expect(slugDaPolitica.parse("spa-lua-2")).toBe("spa-lua-2");
    expect(slugDaPolitica.parse("  spa  ")).toBe("spa");
    for (const ruim of [
      "",
      "Spa",
      "spa_lua",
      "spa lua",
      "spa/../x",
      "spa;drop",
      "a".repeat(161),
      "é",
    ]) {
      expect(slugDaPolitica.safeParse(ruim).success).toBe(false);
    }
    expect(slugDaPolitica.safeParse(undefined).success).toBe(false);
    expect(slugDaPolitica.safeParse({ toString: () => "x" }).success).toBe(false);
  });
});
