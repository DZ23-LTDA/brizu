import { describe, expect, it } from "vitest";

import { LeituraGrandeDemais, lerTodasAsPaginas } from "@/lib/comum/leitura-paginada";

// Leitura por páginas da Agenda (PLANO-BRIZU 2.3g): Semana e Mês usam a mesma
// função, por cursor; teto em linhas com sentinela (exatamente o teto cabe, um a
// mais é erro).

/** servidor ordenado por valor; `teto` = máximo por resposta */
function servidor(total: number, teto = 1000) {
  const tabela = Array.from({ length: total }, (_, i) => i * 10);
  const pedidos: Array<{ depoisDe: number | null; tamanho: number }> = [];
  const pedir = (depoisDe: number | null, tamanho: number) => {
    pedidos.push({ depoisDe, tamanho });
    const resto = tabela.filter((v) => depoisDe === null || v > depoisDe);
    return Promise.resolve({ data: resto.slice(0, Math.min(tamanho, teto)), error: null });
  };
  return { tabela, pedir, pedidos };
}

describe("lerTodasAsPaginas", () => {
  it("exatamente o teto (60.000): lê tudo e a sentinela vazia confirma o fim", async () => {
    const s = servidor(60_000);
    const r = await lerTodasAsPaginas(s.pedir);
    expect(r.tipo).toBe("ok");
    if (r.tipo === "ok") expect(r.linhas).toHaveLength(60_000);
    // 60 páginas cheias e a 61ª (sentinela de 1 linha) vazia
    expect(s.pedidos).toHaveLength(61);
    expect(s.pedidos.at(-1)).toEqual({ depoisDe: 599_990, tamanho: 1 });
  });

  it("uma linha acima do teto (60.001): erro, nunca lista cortada", async () => {
    const s = servidor(60_001);
    const r = await lerTodasAsPaginas(s.pedir);
    expect(r.tipo).toBe("erro");
    if (r.tipo === "erro") expect(r.erro).toBeInstanceOf(LeituraGrandeDemais);
    // nunca pede além da sentinela
    expect(s.pedidos.reduce((n, p) => n + p.tamanho, 0)).toBe(60_001);
  });

  it("cada página começa depois da última linha lida (cursor, não posição)", async () => {
    const s = servidor(2500);
    await lerTodasAsPaginas(s.pedir);
    expect(s.pedidos.map((p) => p.depoisDe)).toEqual([null, 9990, 19_990, 24_990]);
  });

  it("linha inserida antes do ponto já lido não repete nem pula as seguintes", async () => {
    const s = servidor(2500);
    let inseriu = false;
    const r = await lerTodasAsPaginas((depoisDe: number | null, tamanho: number) => {
      // depois da 1ª página, alguém marca um horário no começo do período
      if (depoisDe !== null && !inseriu) {
        s.tabela.unshift(-5);
        inseriu = true;
      }
      return s.pedir(depoisDe, tamanho);
    });
    expect(r.tipo).toBe("ok");
    if (r.tipo === "ok") {
      expect(r.linhas).toHaveLength(2500);
      expect(new Set(r.linhas).size).toBe(2500);
    }
  });

  it("servidor com teto menor que a página: segue pelo tamanho real até a página vazia", async () => {
    const s = servidor(1234, 500);
    const r = await lerTodasAsPaginas(s.pedir);
    expect(r).toEqual({ tipo: "ok", linhas: s.tabela });
    expect(s.pedidos).toHaveLength(4);
  });

  it("consulta vazia: uma leitura só, lista vazia", async () => {
    const s = servidor(0);
    expect(await lerTodasAsPaginas(s.pedir)).toEqual({ tipo: "ok", linhas: [] });
    expect(s.pedidos).toHaveLength(1);
  });

  it("página com erro ou promessa rejeitada: erro de leitura", async () => {
    const comErro = await lerTodasAsPaginas(() =>
      Promise.resolve({ data: null, error: { message: "falhou" } }),
    );
    expect(comErro).toEqual({ tipo: "erro", erro: { message: "falhou" } });
    const rede = new Error("rede");
    expect(await lerTodasAsPaginas(() => Promise.reject(rede))).toEqual({
      tipo: "erro",
      erro: rede,
    });
  });

  it("deixou de valer no meio (troca de aba ou loja): cancelada, sem ler mais", async () => {
    const s = servidor(5000);
    let valendo = true;
    const r = await lerTodasAsPaginas(
      (depoisDe: number | null, tamanho: number) => {
        if (s.pedidos.length === 2) valendo = false;
        return s.pedir(depoisDe, tamanho);
      },
      { seguir: () => valendo },
    );
    expect(r).toEqual({ tipo: "cancelada" });
    expect(s.pedidos).toHaveLength(3);
  });

  it("teto e página configuráveis", async () => {
    const s = servidor(10);
    expect((await lerTodasAsPaginas(s.pedir, { pagina: 3, maxLinhas: 10 })).tipo).toBe("ok");
    const t = servidor(11);
    expect((await lerTodasAsPaginas(t.pedir, { pagina: 3, maxLinhas: 10 })).tipo).toBe("erro");
  });
});
