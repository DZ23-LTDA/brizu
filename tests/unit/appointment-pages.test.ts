import { describe, expect, it } from "vitest";
import { percorrerAgendamentos, type ConsultaPaginavel } from "@/lib/appointment-pages.server";

type Linha = { id: string; starts_at: string; created_at?: string };

/** Banco falso que entende order/or/limit/abortSignal do jeito que o PostgREST aplica. */
function banco(linhas: Linha[]) {
  const consultas: string[] = [];
  let sinais = 0;
  function montar(): ConsultaPaginavel<Linha> {
    let coluna: "starts_at" | "created_at" | null = null;
    let asc = true;
    let filtro: ((l: Linha) => boolean) | null = null;
    let limite = Infinity;
    const q: ConsultaPaginavel<Linha> = {
      order: (c: string, o: { ascending: boolean }) => {
        if (!coluna) {
          coluna = c as "starts_at" | "created_at";
          asc = o.ascending;
        }
        return q;
      },
      or: (texto: string) => {
        consultas.push(texto);
        const soId = /^id\.(gt|lt)\."([^"]+)"$/.exec(texto);
        if (soId) {
          const [, op, id] = soId;
          filtro = (l) => (op === "gt" ? l.id > id! : l.id < id!);
          return q;
        }
        const m =
          /^(\w+)\.(gt|lt)\."([^"]+)",and\((\w+)\.eq\."([^"]+)",id\.(gt|lt)\."([^"]+)"\)$/.exec(
            texto,
          );
        if (!m || m[1] !== m[4] || m[3] !== m[5] || m[2] !== m[6]) {
          throw new Error(`filtro inesperado: ${texto}`);
        }
        const [, c, op, v, , , , id] = m;
        const maior = op === "gt";
        filtro = (l) => {
          const x = String(l[c as keyof Linha]);
          if (x === v) return maior ? l.id > id! : l.id < id!;
          return maior ? x > v! : x < v!;
        };
        return q;
      },
      limit: (n: number) => {
        limite = n;
        return q;
      },
      abortSignal: () => {
        sinais++;
        return q;
      },
      then: (ok, falha) => {
        const col = coluna ?? "starts_at";
        const ordenadas = [...linhas].sort((a, b) => {
          const x = String(a[col]);
          const y = String(b[col]);
          const r = x === y ? a.id.localeCompare(b.id) : x.localeCompare(y);
          return asc ? r : -r;
        });
        const f = filtro as ((l: Linha) => boolean) | null;
        const filtradas = f ? ordenadas.filter(f) : ordenadas;
        return Promise.resolve({ data: filtradas.slice(0, limite), error: null }).then(ok, falha);
      },
    };
    return q;
  }
  return { montar, consultas, sinais: () => sinais };
}

function gerar(n: number): Linha[] {
  // horários repetidos de propósito: o desempate pelo id precisa funcionar
  return Array.from({ length: n }, (_, i) => ({
    id: `a${String(i).padStart(4, "0")}`,
    starts_at: `2026-12-01T10:${String(i % 3).padStart(2, "0")}:00+00:00`,
  }));
}

describe("percorrerAgendamentos", () => {
  it("passa por todos os pendentes, em ordem, sem repetir nem pular", async () => {
    const linhas = gerar(23);
    const { montar } = banco(linhas);
    const vistos: string[] = [];
    const r = await percorrerAgendamentos(montar, async (l) => void vistos.push(l.id), {
      tamanhoPagina: 5,
    });
    expect(r).toEqual({ lidas: 23, truncado: false });
    expect(new Set(vistos).size).toBe(23);
    expect(vistos).toHaveLength(23);
  });

  it("linhas que ficam pendentes para sempre não tomam a vez das novas", async () => {
    // 250 agendamentos "presos" (nunca recebem a confirmação) antes de 1 novo
    const presos = Array.from({ length: 250 }, (_, i) => ({
      id: `p${String(i).padStart(4, "0")}`,
      starts_at: "2026-12-01T09:00:00+00:00",
    }));
    const novo = { id: "novo", starts_at: "2026-12-02T09:00:00+00:00" };
    const { montar } = banco([...presos, novo]);
    const vistos: string[] = [];
    await percorrerAgendamentos(montar, async (l) => void vistos.push(l.id));
    expect(vistos).toContain("novo");
  });

  it("devolve truncado quando o teto é atingido, sem passar dele", async () => {
    const { montar } = banco(gerar(30));
    let n = 0;
    const r = await percorrerAgendamentos(montar, async () => void n++, {
      tamanhoPagina: 7,
      tetoLinhas: 12,
    });
    expect(r).toEqual({ lidas: 12, truncado: true });
    expect(n).toBe(12);
  });

  it("não marca truncado quando o total é exatamente o teto e acabou", async () => {
    const { montar } = banco(gerar(10));
    const r = await percorrerAgendamentos(montar, async () => {}, {
      tamanhoPagina: 5,
      tetoLinhas: 10,
    });
    // confere uma linha além do teto: não havia mais nada
    expect(r).toEqual({ lidas: 10, truncado: false });
  });

  it("para no prazo e devolve truncado quando ainda há pendentes", async () => {
    const { montar } = banco(gerar(20));
    let relogio = 0;
    const r = await percorrerAgendamentos(
      montar,
      async () => {
        relogio += 1_000; // cada entrega "leva" 1 s
      },
      { tamanhoPagina: 50, ate: 5_000, agora: () => relogio },
    );
    // 5 linhas começam antes de 5 s; a sexta já passaria do prazo
    expect(r).toEqual({ lidas: 5, truncado: true });
  });

  it("com menos de 1 s até o prazo, nenhuma consulta começa", async () => {
    const { montar, sinais } = banco(gerar(5));
    const r = await percorrerAgendamentos(montar, async () => {}, {
      ate: 500,
      agora: () => 0,
    });
    expect(r).toEqual({ lidas: 0, truncado: true });
    expect(sinais()).toBe(0);
  });

  it("recém-criados primeiro: presos acima do teto não seguram o agendamento novo", async () => {
    // 30 presos antigos (nunca recebem a mensagem) e o teto é 10
    const presos = Array.from({ length: 30 }, (_, i) => ({
      id: `p${String(i).padStart(3, "0")}`,
      starts_at: "2026-12-01T09:00:00+00:00",
      created_at: `2026-11-0${(i % 9) + 1}T08:00:00+00:00`,
    }));
    const novo = {
      id: "novo",
      starts_at: "2026-12-20T09:00:00+00:00",
      created_at: "2026-11-26T10:00:00+00:00",
    };
    const { montar } = banco([...presos, novo]);
    const vistos: string[] = [];
    // duas execuções seguidas: o novo é atendido nas duas, nunca fica para trás
    for (let i = 0; i < 2; i++) {
      const r = await percorrerAgendamentos(montar, async (l) => void vistos.push(l.id), {
        tamanhoPagina: 4,
        tetoLinhas: 10,
        ordem: { coluna: "created_at", ascendente: false },
      });
      expect(r.truncado).toBe(true);
      expect(vistos[0]).toBe("novo");
      vistos.length = 0;
    }
  });

  it("ordem só por id (configurações): passa por todas, além de uma página", async () => {
    // 150 configurações: antes, limit(100) sem ordem deixava 50 de fora
    const { montar, consultas } = banco(gerar(150));
    const vistos: string[] = [];
    const r = await percorrerAgendamentos(montar, async (l) => void vistos.push(l.id), {
      tamanhoPagina: 40,
      ordem: { coluna: "id", ascendente: true },
    });
    expect(r).toEqual({ lidas: 150, truncado: false });
    expect(new Set(vistos).size).toBe(150);
    expect(consultas.every((c) => /^id\.gt\."/.test(c))).toBe(true);
  });

  it("toda consulta leva tempo limite (abortSignal)", async () => {
    const { montar, sinais } = banco(gerar(9));
    await percorrerAgendamentos(montar, async () => {}, { tamanhoPagina: 4 });
    // 3 páginas (4 + 4 + 1): cada uma com seu sinal
    expect(sinais()).toBe(3);
  });

  it("conferência final que falha marca incerto (vira recuperação, não só pendência)", async () => {
    const { montar } = banco(gerar(10));
    let chamadas = 0;
    const montarComFalha = () => {
      chamadas++;
      // a 3ª consulta é a conferência depois do teto
      if (chamadas === 3) {
        const q: ConsultaPaginavel<Linha> = {
          order: () => q,
          or: () => q,
          limit: () => q,
          abortSignal: () => q,
          then: (ok, falha) =>
            Promise.resolve({ data: null, error: new Error("tempo esgotado") }).then(ok, falha),
        };
        return q;
      }
      return montar();
    };
    const r = await percorrerAgendamentos(montarComFalha, async () => {}, {
      tamanhoPagina: 4,
      tetoLinhas: 8,
    });
    expect(r).toEqual({ lidas: 8, truncado: true, incerto: true });
  });

  it("repassa o erro do banco", async () => {
    const q: ConsultaPaginavel<Linha> = {
      order: () => q,
      or: () => q,
      limit: () => q,
      abortSignal: () => q,
      then: (ok, falha) =>
        Promise.resolve({ data: null, error: new Error("falhou") }).then(ok, falha),
    };
    await expect(
      percorrerAgendamentos(
        () => q,
        async () => {},
      ),
    ).rejects.toThrow("falhou");
  });
});
