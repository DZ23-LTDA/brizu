import { beforeEach, describe, expect, it, vi } from "vitest";

// estado do mock: candidatos e status por id
const m = {
  candidatos: [] as Array<{
    id: string;
    clients: { id: string; name: string; phone: string } | null;
    services: null;
  }>,
  status: new Map<string, string>(),
  enviados: [] as string[],
  textos: [] as string[],
  fuso: "America/Sao_Paulo" as string | null,
  /** fichas com número parado (3279) */
  aConferir: [] as string[],
  falharEnvioPara: null as string | null,
};

vi.mock("@/lib/atendimento/ficha-a-conferir.server", () => ({
  fichasAConferir: async (ids: string[]) =>
    new Map(ids.filter((i) => m.aConferir.includes(i)).map((i) => [i, "2026-12-01T00:00:00Z"])),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/atendimento/whatsapp-hub.server", () => ({
  sendText: async (a: { externalId: string; text: string }) => {
    if (m.falharEnvioPara && a.externalId.startsWith(`waitlist:${m.falharEnvioPara}:`)) {
      throw new Error("evolution down");
    }
    m.textos.push(a.text);
    m.enviados.push(a.externalId.split(":").slice(0, 2).join(":"));
    return { status: "sent", id: "x" };
  },
}));
vi.mock("@/integrations/supabase/client.server", () => {
  const tabela = () => {
    const filtros: Record<string, unknown> = {};
    let patch: Record<string, unknown> | null = null;
    const q: Record<string, unknown> = {};
    for (const k of ["select", "lte", "gte", "order", "limit", "or"]) q[k] = () => q;
    q.eq = (col: string, v: unknown) => {
      filtros[col] = v;
      return q;
    };
    q.update = (p: Record<string, unknown>) => {
      patch = p;
      return q;
    };
    q.maybeSingle = async () => {
      // UPDATE condicional por status: só muda quem está no status esperado
      const id = filtros.id as string;
      if (patch && m.status.get(id) === filtros.status) {
        m.status.set(id, patch.status as string);
        return { data: { id }, error: null };
      }
      return { data: null, error: null };
    };
    q.then = (ok: (v: unknown) => unknown) => {
      if (patch) {
        const id = filtros.id as string;
        if (m.status.get(id) === filtros.status) m.status.set(id, patch.status as string);
        return Promise.resolve({ error: null }).then(ok);
      }
      return Promise.resolve({
        data: m.candidatos.filter((c) => m.status.get(c.id) === "waiting"),
        error: null,
      }).then(ok);
    };
    return q;
  };
  const loja = () => {
    const q: Record<string, unknown> = {};
    for (const k of ["select", "eq"]) q[k] = () => q;
    q.maybeSingle = async () =>
      m.fuso
        ? { data: { timezone: m.fuso }, error: null }
        : { data: null, error: { message: "banco fora" } };
    return q;
  };
  return { supabaseAdmin: { from: (nome: string) => (nome === "shops" ? loja() : tabela()) } };
});

import { oferecerVagaParaListaDeEspera } from "@/lib/lista-espera.server";

const VAGA = {
  shopId: "11111111-1111-4111-8111-111111111111",
  slotStart: "2026-12-01T13:00:00.000Z",
  slotEnd: "2026-12-01T14:00:00.000Z",
};

describe("oferta da vaga para a lista de espera", () => {
  beforeEach(() => {
    m.candidatos = [
      { id: "w1", clients: { id: "c1", name: "Ana", phone: "61981000001" }, services: null },
      { id: "w2", clients: { id: "c2", name: "Bia", phone: "61981000002" }, services: null },
    ];
    m.status = new Map([
      ["w1", "waiting"],
      ["w2", "waiting"],
    ]);
    m.enviados = [];
    m.textos = [];
    m.fuso = "America/Sao_Paulo";
    m.falharEnvioPara = null;
    m.aConferir = [];
  });

  it("número parado: a oferta sai sem o nome; os demais seguem com o nome", async () => {
    m.aConferir = ["c1"];
    await oferecerVagaParaListaDeEspera(VAGA);
    expect(m.textos).toHaveLength(2);
    expect(m.textos[0]).not.toContain("Ana");
    expect(m.textos[1]).toContain("Bia");
  });

  it("oferece a cada candidato uma vez e marca como oferecido", async () => {
    const r = await oferecerVagaParaListaDeEspera(VAGA);
    expect(r).toEqual({ offered: 2, falhas: 0 });
    expect(m.enviados).toEqual(["waitlist:w1", "waitlist:w2"]);
    expect(m.status.get("w1")).toBe("offered");
  });

  it("a hora da vaga é a da loja, e só fora do relógio de Brasília a mensagem diz o fuso", async () => {
    await oferecerVagaParaListaDeEspera(VAGA);
    expect(m.textos[0]).toContain("em 01/12, 10:00. Se ainda tiver interesse");
    m.status = new Map([["w1", "waiting"]]);
    m.textos = [];
    m.fuso = "America/Manaus";
    await oferecerVagaParaListaDeEspera(VAGA);
    expect(m.textos[0]).toContain("em 01/12, 09:00 (horário de Manaus). Se ainda tiver interesse");
  });

  it("sem o fuso da loja: ninguém é reservado nem avisado, e a fila tenta de novo", async () => {
    m.fuso = null;
    await expect(oferecerVagaParaListaDeEspera(VAGA)).rejects.toThrow("lista_espera_loja");
    expect(m.status.get("w1")).toBe("waiting");
    expect(m.enviados).toEqual([]);
  });

  it("repetir (nova tentativa da fila) não reenvia a quem já recebeu", async () => {
    await oferecerVagaParaListaDeEspera(VAGA);
    const r = await oferecerVagaParaListaDeEspera(VAGA);
    expect(r.offered).toBe(0);
    expect(m.enviados).toHaveLength(2);
  });

  it("falha no envio é contada e NÃO devolve à fila (nova tentativa não duplica oferta)", async () => {
    m.falharEnvioPara = "w2";
    const r = await oferecerVagaParaListaDeEspera(VAGA);
    expect(r).toEqual({ offered: 1, falhas: 1 });
    expect(m.status.get("w2")).toBe("offered");
    const de_novo = await oferecerVagaParaListaDeEspera(VAGA);
    expect(de_novo.offered).toBe(0);
  });
});
