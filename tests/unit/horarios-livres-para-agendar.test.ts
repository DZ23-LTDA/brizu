import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

// getHorariosLivresParaAgendar (A5): leitura autenticada que aciona o motor de disponibilidade. Quem pede
// precisa do MESMO direito que a criação do agendamento exige (operação da loja, ou o profissional só na própria
// agenda: a regra única do banco, pelo wrapper brizu_escopo_do_ator_na_agenda); o ator é a sessão; há teto de uso por pessoa e loja; a
// duração é a do serviço CADASTRADO na loja; e a resposta leva só os horários.

const LOJA = "11111111-1111-4111-8111-111111111111";
const PROF = "33333333-3333-4333-8333-333333333333";
const SERV = "44444444-4444-4444-8444-444444444444";

const estado = vi.hoisted(() => ({
  escopo: "operator" as "operator" | "professional" | null,
  escopoFalha: null as null | string,
  escopoArgs: [] as unknown[][],
  servico: { id: "s", duration_minutes: 45 } as null | { id: string; duration_minutes: number },
  profissional: { id: "p" } as null | { id: string },
  erroLeitura: null as null | string,
  liberado: true as boolean,
  filtros: [] as Array<[string, unknown]>,
  tabelas: [] as string[],
  motor: [] as Array<Record<string, unknown>>,
  ordem: [] as string[],
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({ setResponseStatus: () => {} }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => {
    estado.ordem.push("teto");
    return { allowed: estado.liberado };
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    // o wrapper do banco: a regra única do escopo do ator
    rpc: async (nome: string, args: Record<string, unknown>) => {
      expect(nome).toBe("brizu_escopo_do_ator_na_agenda");
      estado.escopoArgs.push([args._actor_id, args._shop_id, args._professional_id]);
      estado.ordem.push("escopo");
      if (estado.escopoFalha) return { data: null, error: { message: estado.escopoFalha } };
      return { data: estado.escopo, error: null };
    },
    from: (tabela: string) => {
      estado.tabelas.push(tabela);
      estado.ordem.push(`leitura:${tabela}`);
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (col: string, val: unknown) => {
        estado.filtros.push([col, val]);
        return q;
      };
      q.maybeSingle = async () =>
        estado.erroLeitura === tabela
          ? { data: null, error: { message: `falha em ${tabela}` } }
          : {
              data: tabela === "professionals" ? estado.profissional : estado.servico,
              error: null,
            };
      return q;
    },
  },
}));
vi.mock("@/lib/availability.server", () => ({
  computeShopAvailability: async (o: Record<string, unknown>) => {
    estado.motor.push(o);
    estado.ordem.push("motor");
    // o motor devolve mais do que a tela precisa (nome do profissional, instantes): nada disso pode sair
    return {
      slots: [
        {
          label: "10:00",
          starts_at: "2031-11-10T13:00:00Z",
          ends_at: "2031-11-10T13:45:00Z",
          professional_id: PROF,
          professional_name: "Bruno Lima",
        },
        {
          label: "10:45",
          starts_at: "2031-11-10T13:45:00Z",
          ends_at: "2031-11-10T14:30:00Z",
          professional_id: PROF,
          professional_name: "Bruno Lima",
        },
      ],
      notes: [],
      ocupados: [{ label: "10:15", starts_at: "x", professional_id: PROF }],
    };
  },
  opcoesDaRemarcacao: () => null,
}));

const contexto = { userId: "user-1", supabase: {} };

const { getHorariosLivresParaAgendar } = await import("@/lib/availability.functions");
type Resposta = { horarios: string[] };
const chamar = (data: Record<string, unknown>) =>
  (
    getHorariosLivresParaAgendar as unknown as (a: {
      data: unknown;
      context: unknown;
    }) => Promise<Resposta>
  )({ data, context: contexto });

const pedido = { shopId: LOJA, professionalId: PROF, serviceId: SERV, dateISO: "2031-11-10" };

beforeEach(() => {
  estado.escopo = "operator";
  estado.escopoFalha = null;
  estado.escopoArgs = [];
  estado.servico = { id: SERV, duration_minutes: 45 };
  estado.profissional = { id: PROF };
  estado.erroLeitura = null;
  estado.liberado = true;
  estado.filtros = [];
  estado.tabelas = [];
  estado.motor = [];
  estado.ordem = [];
});

describe("getHorariosLivresParaAgendar: quem pode pedir", () => {
  it("quem opera a agenda lê: o ator é a SESSÃO (nunca o corpo) e o escopo vale para a loja e o profissional pedidos", async () => {
    const r = await chamar({ ...pedido, actorId: "outra-pessoa", _actor_id: "outra-pessoa" });
    expect(r.horarios).toEqual(["10:00", "10:45"]);
    expect(estado.escopoArgs).toEqual([["user-1", LOJA, PROF]]);
  });

  it("o profissional lê a PRÓPRIA agenda (escopo professional)", async () => {
    estado.escopo = "professional";
    const r = await chamar(pedido);
    expect(r.horarios).toEqual(["10:00", "10:45"]);
  });

  it("sem direito (membro sem permissão, profissional pedindo a agenda de outro, loja diferente): barrado antes de qualquer leitura, do teto e do motor", async () => {
    estado.escopo = null;
    await expect(chamar(pedido)).rejects.toThrow("forbidden");
    expect(estado.ordem).toEqual(["escopo"]);
    expect(estado.motor).toHaveLength(0);
    expect(estado.tabelas).toHaveLength(0);
  });

  it("falha do banco ao conferir o direito não vira 'forbidden' (nem libera a leitura)", async () => {
    estado.escopoFalha = "conexão perdida";
    await expect(chamar(pedido)).rejects.toThrow("conexão perdida");
    expect(estado.motor).toHaveLength(0);
  });

  it("a função exige sessão e a autorização vem antes do teto e das leituras", async () => {
    const fonte = readFileSync("src/lib/availability.functions.ts", "utf8");
    const i = fonte.indexOf("export const getHorariosLivresParaAgendar");
    const trecho = fonte.slice(i, fonte.indexOf("/**\n * Disponibilidade para REMARCAR", i));
    expect(trecho).toContain(".middleware([requireSupabaseAuth])");
    expect(trecho.indexOf("brizu_escopo_do_ator_na_agenda")).toBeLessThan(
      trecho.indexOf("checkRateLimit"),
    );
    expect(trecho).not.toContain("is_shop_member");
  });
});

describe("getHorariosLivresParaAgendar: o que lê e o que devolve", () => {
  it("a duração é a do serviço CADASTRADO e o motor só dentro do expediente", async () => {
    await chamar({ ...pedido, durationMinutes: 5 });
    expect(estado.motor).toEqual([
      {
        shopId: LOJA,
        dateISO: "2031-11-10",
        professionalId: PROF,
        serviceId: SERV,
        durationMinutes: 45,
        somenteNoExpediente: true,
        qualquerProfissionalDaLoja: true,
      },
    ]);
    // ordem: autoriza, cobra o teto, lê, calcula
    expect(estado.ordem.slice(0, 2)).toEqual(["escopo", "teto"]);
    expect(estado.ordem[estado.ordem.length - 1]).toBe("motor");
  });

  it("a resposta leva SÓ os horários: nenhum nome, instante, id ou ocupado", async () => {
    const r = await chamar(pedido);
    expect(Object.keys(r)).toEqual(["horarios"]);
    const texto = JSON.stringify(r);
    for (const proibido of ["Bruno", "starts_at", "professional", "ocupados", "2031-"])
      expect(texto).not.toContain(proibido);
  });

  it("serviço e profissional são procurados NA loja: de outra loja, nada de horários", async () => {
    estado.servico = null;
    expect(await chamar(pedido)).toEqual({ horarios: [] });
    estado.servico = { id: SERV, duration_minutes: 45 };
    estado.profissional = null;
    estado.motor = [];
    expect(await chamar(pedido)).toEqual({ horarios: [] });
    expect(estado.filtros.filter(([c]) => c === "shop_id").every(([, v]) => v === LOJA)).toBe(true);
    expect(estado.motor).toHaveLength(0);
  });

  it("serviço desativado não tem horários (a gravação o recusa): a busca filtra active", async () => {
    await chamar(pedido);
    expect(estado.filtros).toContainEqual(["active", true]);
  });

  it("serviço sem duração válida não chega ao motor", async () => {
    estado.servico = { id: SERV, duration_minutes: 0 };
    expect(await chamar(pedido)).toEqual({ horarios: [] });
    expect(estado.motor).toHaveLength(0);
  });

  it("erro de leitura do serviço ou do profissional é erro, não 'sem horários'", async () => {
    estado.erroLeitura = "services";
    await expect(chamar(pedido)).rejects.toThrow("falha em services");
    estado.erroLeitura = "professionals";
    await expect(chamar(pedido)).rejects.toThrow("falha em professionals");
    expect(estado.motor).toHaveLength(0);
  });

  it("passou do teto de uso (por pessoa e loja): recusa sem ler nada", async () => {
    estado.liberado = false;
    await expect(chamar(pedido)).rejects.toThrow("Muitas tentativas");
    expect(estado.tabelas).toHaveLength(0);
    expect(estado.motor).toHaveLength(0);
  });

  it("o teto é da pessoa e da loja (chave horarios:livres:usuário:loja)", () => {
    const fonte = readFileSync("src/lib/availability.functions.ts", "utf8");
    expect(fonte).toContain("`horarios:livres:${context.userId}:${data.shopId}`");
  });

  it("entrada inválida (id que não é UUID, data fora do formato) é recusada", async () => {
    await expect(chamar({ ...pedido, shopId: "x" })).rejects.toThrow();
    await expect(chamar({ ...pedido, dateISO: "10/11/2031" })).rejects.toThrow();
    await expect(chamar({ ...pedido, professionalId: "nao-uuid" })).rejects.toThrow();
    expect(estado.escopoArgs).toHaveLength(0);
    expect(estado.motor).toHaveLength(0);
  });
});
