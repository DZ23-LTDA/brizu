import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Catálogo lido no servidor para o HTML do /agendar: só o caminho feliz sai
 * daqui. Loja inexistente ou não publicada, loja não pronta, erro e tempo
 * esgotado devolvem null, e a tela segue com as recusas de sempre.
 */
type Resposta = { data: unknown; error: unknown };
const respostas: Record<"loja" | "pronta" | "servicos" | "equipe" | "precos", Resposta> = {
  equipe: { data: [], error: null },
  precos: { data: [], error: null },
  loja: { data: null, error: null },
  pronta: { data: true, error: null },
  servicos: { data: [], error: null },
};
const filtros: Array<[string, ...unknown[]]> = [];
let pendurada = false;

function consulta(nome: keyof typeof respostas) {
  let sinal: AbortSignal | undefined;
  const entregar = () =>
    new Promise<Resposta>((ok) => {
      if (!pendurada) return ok(respostas[nome]);
      sinal?.addEventListener("abort", () => ok({ data: null, error: new Error("abortada") }));
    });
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "range"]) {
    q[m] = (...args: unknown[]) => (filtros.push([`${nome}.${m}`, ...args]), q);
  }
  q.abortSignal = (s: AbortSignal) => ((sinal = s), q);
  q.maybeSingle = () => entregar();
  q.then = (ok: (r: Resposta) => unknown, falhou: (e: unknown) => unknown) =>
    entregar().then(ok, falhou);
  return q;
}

const from = vi.fn((tabela: string) =>
  consulta(tabela === "marketplace_shops" ? "loja" : "servicos"),
);
const rpc = vi.fn((nome: string, _args: unknown) =>
  consulta(
    nome === "list_public_booking_professionals"
      ? "equipe"
      : nome === "list_public_booking_prices"
        ? "precos"
        : "pronta",
  ),
);
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from, rpc } }));

const { lerCatalogoParaAgendar, MAXIMO_DE_SERVICOS_ADIANTADOS } =
  await import("@/lib/loja/catalogo-para-agendar");

const LOJA = { id: "loja-1", slug: "loja", name: "Loja" };
const SERVICOS = [{ id: "s1", name: "Corte" }];
const EQUIPE = [{ id: "p1", name: "Ana" }];
const PRECOS = [{ service_id: "s1", professional_id: "p1", price: 90 }];

describe("catálogo do agendamento lido no servidor", () => {
  beforeEach(() => {
    respostas.loja = { data: LOJA, error: null };
    respostas.pronta = { data: true, error: null };
    respostas.servicos = { data: SERVICOS, error: null };
    respostas.equipe = { data: EQUIPE, error: null };
    respostas.precos = { data: PRECOS, error: null };
    pendurada = false;
    filtros.length = 0;
    from.mockClear();
    rpc.mockClear();
  });

  it("loja na vitrine e pronta: devolve loja e serviços, pelas projeções públicas", async () => {
    await expect(lerCatalogoParaAgendar("loja")).resolves.toEqual({
      shop: LOJA,
      services: SERVICOS,
      precos: PRECOS,
      profissionais: { s1: EQUIPE },
    });
    expect(rpc).toHaveBeenCalledWith("list_public_booking_professionals", {
      _shop_id: "loja-1",
      _service_id: "s1",
    });
    expect(from.mock.calls.map((c) => c[0])).toEqual(["marketplace_shops", "public_services"]);
    expect(rpc).toHaveBeenCalledWith("dz23_shop_ready_for_booking", { _shop_id: "loja-1" });
    expect(filtros).toContainEqual(["loja.eq", "slug", "loja"]);
    expect(filtros).toContainEqual(["servicos.eq", "shop_id", "loja-1"]);
    expect(filtros).toContainEqual(["servicos.eq", "active", true]);
  });

  it("loja inexistente ou não publicada: null, sem consultar mais nada", async () => {
    respostas.loja = { data: null, error: null };
    await expect(lerCatalogoParaAgendar("loja")).resolves.toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([false, null, "true"])("loja não pronta (%s): null", async (pronta) => {
    respostas.pronta = { data: pronta, error: null };
    await expect(lerCatalogoParaAgendar("loja")).resolves.toBeNull();
  });

  it.each(["loja", "pronta", "servicos", "precos"] as const)(
    "erro na leitura de %s: null",
    async (nome) => {
      respostas[nome] = { data: respostas[nome].data, error: new Error("falhou") };
      await expect(lerCatalogoParaAgendar("loja")).resolves.toBeNull();
    },
  );

  it("erro nos profissionais: o catálogo sai, sem a entrada do serviço", async () => {
    respostas.equipe = { data: null, error: new Error("falhou") };
    await expect(lerCatalogoParaAgendar("loja")).resolves.toEqual({
      shop: LOJA,
      services: SERVICOS,
      precos: PRECOS,
      profissionais: {},
    });
  });

  it("loja com muitos serviços: nenhum profissional é adiantado", async () => {
    const muitos = Array.from({ length: MAXIMO_DE_SERVICOS_ADIANTADOS + 1 }, (_, i) => ({
      id: `s${i}`,
    }));
    respostas.servicos = { data: muitos, error: null };
    await expect(lerCatalogoParaAgendar("loja")).resolves.toMatchObject({ profissionais: {} });
    expect(rpc).toHaveBeenCalledTimes(2); // só a prontidão e os preços
  });

  it("banco pendurado: desiste no limite e devolve null", async () => {
    pendurada = true;
    await expect(lerCatalogoParaAgendar("loja", 20)).resolves.toBeNull();
  });

  it("não guarda resposta: cada pedido consulta de novo", async () => {
    await lerCatalogoParaAgendar("loja");
    respostas.servicos = { data: [], error: null };
    await expect(lerCatalogoParaAgendar("loja")).resolves.toEqual({
      shop: LOJA,
      services: [],
      precos: PRECOS,
      profissionais: {},
    });
  });
});
