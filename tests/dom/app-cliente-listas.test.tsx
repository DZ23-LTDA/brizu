import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Área do cliente (/app, /app/historico, /app/pontos e /app/fidelidade): a lista vem do banco e
//  - a loja NÃO pode ir como embed (appointments não tem chave estrangeira para
//    a view: o PostgREST recusava a consulta inteira, PGRST200); o nome vem à
//    parte da view client_booked_shops, que traz também loja fora da vitrine;
//  - serviço e profissional vêm das views client_booked_services/professionals;
//  - a ficha do cliente é achada pelos DOIS vínculos (auth_user_id ou user_id);
//  - falha de leitura vira aviso com "Tentar de novo", nunca lista vazia.
type Resposta = { data: unknown; error: unknown; rejeita?: boolean };
const mocks = vi.hoisted(() => ({
  componentes: {} as Record<string, () => ReactNode>,
  respostas: {} as Record<string, Resposta>,
  chamadas: [] as Array<{ tabela: string; select: string; or?: string; eq?: [string, string] }>,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: (caminho: string) => (opcoes: { component: () => ReactNode }) => {
    mocks.componentes[caminho] = opcoes.component;
    return opcoes;
  },
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "11111111-2222-4333-8444-555555555555" } }),
}));
vi.mock("@/hooks/use-appointments-realtime", () => ({ useAppointmentsRealtime: () => {} }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: [], loading: false }),
}));
vi.mock("@/components/app/appointment-actions", () => ({ AppointmentActions: () => null }));
// as novidades têm leitura e aviso próprios (novidades-do-estabelecimento.test.tsx)
vi.mock("@/components/app/novidades-dos-estabelecimentos", () => ({
  NovidadesDosEstabelecimentos: () => null,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    // as fichas vêm da função do banco; a resposta continua em "clients"
    rpc: (nome: string) => {
      mocks.chamadas.push({ tabela: nome, select: "" });
      if (nome !== "brizu_minhas_fichas")
        return Promise.resolve(
          mocks.respostas[nome] ?? {
            data: nome === "brizu_minhas_notas" ? { ok: true, notas: [], downloads: [] } : [],
            error: null,
          },
        );
      const r = mocks.respostas.clients ?? { data: [], error: null };
      return r.rejeita ? Promise.reject(new Error("rede caiu")) : Promise.resolve(r);
    },
    from: (tabela: string) => {
      const chamada: (typeof mocks.chamadas)[number] = { tabela, select: "" };
      mocks.chamadas.push(chamada);
      // "rejeita" simula falha de rede/cancelamento: a Promise rejeita em vez de
      // resolver com { error }
      const resposta = () => {
        const r = mocks.respostas[tabela] ?? { data: [], error: null };
        return r.rejeita ? Promise.reject(new Error("rede caiu")) : Promise.resolve(r);
      };
      // toda etapa devolve a própria consulta, que pode ser aguardada em
      // qualquer ponto da cadeia (como o construtor de consultas do supabase-js)
      const consulta: Record<string, unknown> = {
        select: (colunas: string) => {
          chamada.select = colunas;
          return consulta;
        },
        or: (filtro: string) => {
          chamada.or = filtro;
          return consulta;
        },
        eq: (coluna: string, valor: string) => {
          chamada.eq = [coluna, valor];
          return consulta;
        },
        in: () => consulta,
        gte: () => consulta,
        lt: () => consulta,
        not: () => consulta,
        order: () => consulta,
        limit: () => consulta,
        then: (ok: (r: Resposta) => unknown, erro?: (e: unknown) => unknown) =>
          resposta().then(ok, erro),
      };
      return consulta;
    },
  },
}));

await import("@/routes/_authenticated/app/index");
await import("@/routes/_authenticated/app/historico");
await import("@/routes/_authenticated/app/pontos");
await import("@/routes/_authenticated/app/fidelidade");
const Inicio = () => mocks.componentes["/_authenticated/app/"]();
const Historico = () => mocks.componentes["/_authenticated/app/historico"]();
const Pontos = () => mocks.componentes["/_authenticated/app/pontos"]();
const Fidelidade = () => mocks.componentes["/_authenticated/app/fidelidade"]();

const agendamento = {
  id: "ag-1",
  starts_at: "2099-01-10T12:00:00Z",
  price: 60,
  status: "confirmed",
  shop_id: "loja-1",
  service: { name: "Design de sobrancelha" },
  professional: { name: "Ana Paula" },
};

beforeEach(() => {
  mocks.chamadas = [];
  mocks.respostas = {
    clients: { data: [{ id: "cliente-1" }], error: null },
    appointments: { data: [agendamento], error: null },
    client_booked_shops: {
      // loja no mesmo relógio de quem olha: sem texto extra
      data: [
        {
          id: "loja-1",
          name: "Studio Bela Forma",
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
      ],
      error: null,
    },
  };
});

describe("/app — próximos agendamentos", () => {
  it("lista o agendamento com o nome da loja buscado à parte, sem embed de marketplace_shops", async () => {
    render(<Inicio />);
    expect(await screen.findByText(/Design de sobrancelha/)).toBeTruthy();
    expect(screen.getByText("Studio Bela Forma")).toBeTruthy();
    const consulta = mocks.chamadas.find((c) => c.tabela === "appointments");
    expect(consulta?.select).not.toContain("marketplace_shops");
    expect(consulta?.select).toContain("shop_id");
  });

  it("rodapé: onde pedir o comprovante que a conta não mostra, sem dizer se há pagamento", async () => {
    render(<Inicio />);
    expect(
      await screen.findByText(/Sem o botão, peça o comprovante ao estabelecimento/),
    ).toBeTruthy();
  });

  it("no cartão, a data e a hora vêm primeiro; cada dado tem o seu rótulo", async () => {
    render(<Inicio />);
    const servico = await screen.findByText("Design de sobrancelha");
    const cartao = servico.closest("dl")!.parentElement!;
    // "quando" é a primeira coisa do cartão, antes da lista de dados
    expect(cartao.firstElementChild?.tagName).toBe("P");
    expect(cartao.firstElementChild?.textContent).toMatch(/^10\/01\/2099 às \d{2}:\d{2}$/);
    const pares = [...cartao.querySelectorAll("dt")].map((dt) => [
      dt.textContent,
      dt.nextElementSibling?.textContent,
    ]);
    expect(pares.slice(0, 3)).toEqual([
      ["Serviço", "Design de sobrancelha"],
      ["Profissional", "Ana Paula"],
      ["Estabelecimento", "Studio Bela Forma"],
    ]);
    expect(pares[3][0]).toBe("Valor");
    expect(pares[3][1]).toMatch(/^R\$\s?60,00$/);
    // nada de dados colados por ponto no meio
    expect(cartao.textContent).not.toContain("·");
  });

  it("sem o nome do serviço, a linha dele não aparece (nada de 'Serviço: Serviço')", async () => {
    mocks.respostas.appointments = { data: [{ ...agendamento, service: null }], error: null };
    render(<Inicio />);
    const profissional = await screen.findByText("Ana Paula");
    const rotulos = [...profissional.closest("dl")!.querySelectorAll("dt")].map(
      (dt) => dt.textContent,
    );
    expect(rotulos).toEqual(["Profissional", "Estabelecimento", "Valor"]);
  });

  it("sem profissional e sem o nome da loja, as linhas deles não aparecem vazias", async () => {
    mocks.respostas.appointments = {
      data: [{ ...agendamento, professional: null }],
      error: null,
    };
    mocks.respostas.client_booked_shops = { data: [], error: null };
    render(<Inicio />);
    const servico = await screen.findByText("Design de sobrancelha");
    const rotulos = [...servico.closest("dl")!.querySelectorAll("dt")].map((dt) => dt.textContent);
    expect(rotulos).toEqual(["Serviço", "Valor"]);
  });

  it("serviço, profissional e loja vêm das views client_booked_* (também loja fora da vitrine)", async () => {
    render(<Inicio />);
    expect(await screen.findByText("Studio Bela Forma")).toBeTruthy();
    const consulta = mocks.chamadas.find((c) => c.tabela === "appointments");
    expect(consulta?.select).toContain("service:client_booked_services(name)");
    expect(consulta?.select).toContain("professional:client_booked_professionals(name)");
    // o nome da loja sai da view do cliente, que traz loja fora da vitrine;
    // marketplace_shops (só loja visível e agendável) não é mais lida aqui
    expect(mocks.chamadas.find((c) => c.tabela === "client_booked_shops")?.select).toBe(
      "id, name, timezone",
    );
    expect(mocks.chamadas.some((c) => c.tabela === "marketplace_shops")).toBe(false);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("acha a ficha do cliente pela função do banco, que olha os dois vínculos", async () => {
    render(<Inicio />);
    await screen.findByText(/Design de sobrancelha/);
    expect(mocks.chamadas.some((c) => c.tabela === "brizu_minhas_fichas")).toBe(true);
  });

  it("falha na leitura vira aviso com tentar de novo, não lista vazia", async () => {
    mocks.respostas.appointments = { data: null, error: { code: "PGRST200" } };
    render(<Inicio />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("Você não tem agendamentos futuros.")).toBeNull();
    mocks.respostas.appointments = { data: [agendamento], error: null };
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText(/Design de sobrancelha/)).toBeTruthy();
  });

  it("sem o nome da loja (leitura falhou), a lista aparece com aviso e tentar de novo", async () => {
    mocks.respostas.client_booked_shops = { data: null, error: { code: "42501" } };
    render(<Inicio />);
    expect(await screen.findByText(/Design de sobrancelha/)).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain(
      "O nome do estabelecimento não carregou agora.",
    );
    mocks.respostas.client_booked_shops = {
      data: [{ id: "loja-1", name: "Studio Bela Forma" }],
      error: null,
    };
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Studio Bela Forma")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("/app/historico", () => {
  beforeEach(() => {
    mocks.respostas.appointments = {
      data: [{ ...agendamento, starts_at: "2020-01-10T12:00:00Z" }],
      error: null,
    };
  });

  it("acha a ficha pelos dois vínculos (antes só user_id: histórico vazio para auth_user_id)", async () => {
    render(<Historico />);
    expect(await screen.findByText(/Design de sobrancelha/)).toBeTruthy();
    expect(mocks.chamadas.some((c) => c.tabela === "brizu_minhas_fichas")).toBe(true);
    expect(mocks.chamadas.some((c) => c.tabela === "clients")).toBe(false);
  });

  it("mostra serviço, profissional e o nome da loja (view client_booked_shops)", async () => {
    render(<Historico />);
    expect(await screen.findByText("Design de sobrancelha")).toBeTruthy();
    expect(screen.getByText("Ana Paula")).toBeTruthy();
    expect(screen.getByText("Studio Bela Forma")).toBeTruthy();
    // a data e a hora lideram o cartão; cada dado tem rótulo, a situação por último
    const cartao = screen.getByText("Design de sobrancelha").closest("dl")!.parentElement!;
    expect(cartao.firstElementChild?.textContent).toMatch(/^10\/01\/2020 às \d{2}:\d{2}$/);
    expect([...cartao.querySelectorAll("dt")].map((dt) => dt.textContent)).toEqual([
      "Serviço",
      "Profissional",
      "Estabelecimento",
      "Valor",
      "Situação",
    ]);
    expect(cartao.querySelector("dl")!.textContent).not.toContain("·");
    const consulta = mocks.chamadas.find((c) => c.tabela === "appointments");
    expect(consulta?.select).toContain("shop_id");
    expect(consulta?.select).toContain("service:client_booked_services(name)");
    expect(mocks.chamadas.some((c) => c.tabela === "marketplace_shops")).toBe(false);
    expect(screen.queryByRole("status")).toBeNull();
  });

  const comIds = () => {
    mocks.respostas.appointments = {
      data: [
        {
          ...agendamento,
          starts_at: "2020-01-10T12:00:00Z",
          service_id: "serv-1",
          professional_id: "prof-1",
        },
      ],
      error: null,
    };
  };

  it("oferece agendar de novo com o mesmo serviço e profissional", async () => {
    comIds();
    mocks.respostas.marketplace_shops = { data: [{ id: "loja-1", slug: "bela" }], error: null };
    render(<Historico />);
    const botao = await screen.findByRole("link", {
      name: "Agendar de novo: Design de sobrancelha com Ana Paula",
    });
    expect(botao.getAttribute("href")).toBe("/agendar/bela?servico=serv-1&profissional=prof-1");
  });

  it.each([
    ["loja fora da vitrine", { data: [], error: null }],
    ["leitura do endereço falhou", { data: null, error: { code: "57014" } }],
    ["rede caiu", { data: null, error: null, rejeita: true }],
  ])("sem botão quando %s, e o histórico continua", async (_caso, resposta) => {
    comIds();
    mocks.respostas.marketplace_shops = resposta;
    render(<Historico />);
    expect(await screen.findByText("Design de sobrancelha")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Agendar de novo/ })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("falha só no nome da loja: o histórico aparece com o aviso discreto", async () => {
    mocks.respostas.client_booked_shops = { data: null, error: { code: "42501" } };
    render(<Historico />);
    expect(await screen.findByText("Design de sobrancelha")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain(
      "O nome do estabelecimento não carregou agora.",
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("falha na leitura vira aviso, não 'Sem histórico ainda'", async () => {
    mocks.respostas.clients = { data: null, error: { code: "57014" } };
    render(<Historico />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("Sem histórico ainda.")).toBeNull();
  });

  it("sem ficha de cliente, sem agendamento feito logado e sem erro, mostra 'Sem histórico ainda'", async () => {
    mocks.respostas.clients = { data: [], error: null };
    mocks.respostas.appointments = { data: [], error: null };
    render(<Historico />);
    await waitFor(() => expect(screen.getByText("Sem histórico ainda.")).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sem ficha própria, ainda busca o que a pessoa agendou logada (agendado_por)", async () => {
    mocks.respostas.clients = { data: [], error: null };
    render(<Historico />);
    await waitFor(() =>
      expect(mocks.chamadas.find((c) => c.tabela === "appointments")?.or).toBe(
        "agendado_por.eq.11111111-2222-4333-8444-555555555555",
      ),
    );
    expect(screen.queryByText("Sem histórico ainda.")).toBeNull();
  });
});

describe("listas vazias e casos de borda", () => {
  it("/app sem agendamento futuro mostra a lista vazia só depois da resposta", async () => {
    mocks.respostas.appointments = { data: [], error: null };
    render(<Inicio />);
    await waitFor(() =>
      expect(screen.getByText("Você não tem agendamentos futuros.")).toBeTruthy(),
    );
  });

  it("loja sem linha na view (200 sem a linha): a lista aparece, sem aviso de falha", async () => {
    // não é erro passageiro: "Tentar de novo" nunca mudaria nada
    mocks.respostas.client_booked_shops = { data: [], error: null };
    render(<Inicio />);
    expect(await screen.findByText(/Design de sobrancelha/)).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText("Studio Bela Forma")).toBeNull();
  });
});

const conta = { shop_id: "loja-1", points: 120, cashback_cents: 500, tier: "bronze" };

describe("/app/pontos", () => {
  beforeEach(() => {
    mocks.respostas.clients = { data: [{ id: "cliente-1", shop_id: "loja-1" }], error: null };
    mocks.respostas.loyalty_accounts = { data: [conta], error: null };
    mocks.respostas.loyalty_transactions = { data: [], error: null };
  });

  it("lista os pontos com o nome da loja à parte, sem embed, e acha a ficha pela função do banco", async () => {
    render(<Pontos />);
    expect(await screen.findByText("Studio Bela Forma")).toBeTruthy();
    expect(screen.getByText("120 pts")).toBeTruthy();
    const contas = mocks.chamadas.find((c) => c.tabela === "loyalty_accounts");
    expect(contas?.select).not.toContain("marketplace_shops");
    expect(mocks.chamadas.some((c) => c.tabela === "brizu_minhas_fichas")).toBe(true);
  });

  it("nível e lançamento saem em português, nunca o código do banco", async () => {
    mocks.respostas.loyalty_accounts = { data: [{ ...conta, tier: "silver" }], error: null };
    mocks.respostas.loyalty_transactions = {
      data: [{ id: "t1", kind: "earn_points", reason: null, created_at: "2026-10-01T12:00:00Z" }],
      error: null,
    };
    render(<Pontos />);
    expect(await screen.findByText("Pontos ganhos")).toBeTruthy();
    // no resumo e no cartão da loja
    expect(screen.getAllByText("Prata")).toHaveLength(2);
    expect(screen.queryByText("earn_points")).toBeNull();
    expect(screen.queryByText("silver")).toBeNull();
  });

  it("falha na leitura vira aviso com tentar de novo, nunca a mensagem de sem pontos", async () => {
    mocks.respostas.loyalty_accounts = { data: null, error: { code: "PGRST200" } };
    render(<Pontos />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(/Você ainda não tem pontos/)).toBeNull();
    mocks.respostas.loyalty_accounts = { data: [conta], error: null };
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("120 pts")).toBeTruthy();
  });

  it("loja sem nome na view (conta de pontos sem agendamento): conta com o rótulo de reserva, sem aviso", async () => {
    mocks.respostas.client_booked_shops = { data: [], error: null };
    render(<Pontos />);
    expect(await screen.findByText("120 pts")).toBeTruthy();
    expect(screen.getByText("Estabelecimento")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("/app/fidelidade", () => {
  beforeEach(() => {
    mocks.respostas.clients = { data: [{ id: "cliente-1", shop_id: "loja-1" }], error: null };
    mocks.respostas.loyalty_accounts = { data: [conta], error: null };
    mocks.respostas.loyalty_rewards = { data: [], error: null };
    mocks.respostas.loyalty_transactions = { data: [], error: null };
  });

  it("carrega sem embed de marketplace_shops e acha a ficha pela função do banco", async () => {
    render(<Fidelidade />);
    await waitFor(() =>
      expect(mocks.chamadas.some((c) => c.tabela === "loyalty_accounts")).toBe(true),
    );
    const contas = mocks.chamadas.find((c) => c.tabela === "loyalty_accounts");
    expect(contas?.select).not.toContain("marketplace_shops");
    expect(mocks.chamadas.some((c) => c.tabela === "brizu_minhas_fichas")).toBe(true);
    await waitFor(() => expect(screen.queryByText(/não faz parte de nenhum clube/)).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("o nível é o gravado na conta (com o nome do produto); nenhum nível inventado pela tela", async () => {
    mocks.respostas.loyalty_accounts = {
      data: [{ shop_id: "loja-1", points: 5000, cashback_cents: 250, tier: "bronze" }],
      error: null,
    };
    render(<Fidelidade />);
    expect(await screen.findByText("Seu nível")).toBeTruthy();
    expect(screen.getByText("Bronze")).toBeTruthy();
    // 5.000 pontos não viram "Diamante" nem "Ouro": quem decide o nível é o banco
    expect(screen.queryByText(/Diamante|Ouro|Prata/)).toBeNull();
    expect(screen.queryByText(/para alcançar o nível|nível máximo/)).toBeNull();
    expect(screen.getByText(/2,50 de cashback/)).toBeTruthy();
  });

  it("loja só com recompensa acima do nível da pessoa diz isso com franqueza", async () => {
    mocks.respostas.loyalty_rewards = {
      data: [
        {
          id: "r-vip",
          shop_id: "loja-1",
          name: "Barba VIP",
          description: null,
          cost_points: 50,
          cost_cashback_cents: 0,
          min_tier: "vip",
        },
      ],
      error: null,
    };
    render(<Fidelidade />);
    expect(
      await screen.findByText(
        "Por enquanto, nenhuma recompensa deste estabelecimento está disponível para você.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Barba VIP")).toBeNull();
    expect(screen.queryByText(/ainda não tem recompensas/)).toBeNull();
  });

  it("falha na leitura vira aviso, nunca a mensagem de sem clube", async () => {
    mocks.respostas.loyalty_rewards = { data: null, error: { code: "57014" } };
    render(<Fidelidade />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(/não faz parte de nenhum clube/)).toBeNull();
  });

  it("R112: recompensas por loja, com o nome da loja, o saldo e quanto falta para cada uma", async () => {
    const recompensa = (id: string, name: string, cost_points: number, min_tier = "bronze") => ({
      id,
      shop_id: "loja-1",
      name,
      description: null,
      cost_points,
      cost_cashback_cents: 0,
      min_tier,
    });
    mocks.respostas.loyalty_rewards = {
      data: [
        recompensa("r1", "Corte grátis", 200),
        recompensa("r2", "Hidratação", 100),
        recompensa("r3", "Barba VIP", 50, "vip"),
      ],
      error: null,
    };
    render(<Fidelidade />);
    const secao = await screen.findByRole("region", { name: "Recompensas por estabelecimento" });
    expect(within(secao).getByRole("heading", { name: "Studio Bela Forma" })).toBeTruthy();
    expect(within(secao).getByText("120 pts")).toBeTruthy();
    expect(within(secao).getByText("80 pontos")).toBeTruthy();
    expect(within(secao).getByText(/Você já pode resgatar/)).toBeTruthy();
    // acima do nível da pessoa não é oferecida: os níveis ainda não sobem sozinhos
    expect(within(secao).queryByText("Barba VIP")).toBeNull();
    expect(screen.queryByText(/a partir do nível/)).toBeNull();
    expect(
      within(secao).getByRole("progressbar", {
        name: "Pontos juntados para Corte grátis em Studio Bela Forma",
      }),
    ).toBeTruthy();
    // texto equivalente da barra para o leitor de tela (não só a barra visual)
    const barra = within(secao).getByRole("progressbar", {
      name: "Pontos juntados para Corte grátis em Studio Bela Forma",
    });
    expect(barra.getAttribute("aria-valuetext")).toBe("120 de 200 pontos; faltam 80 pontos");
    expect(barra.getAttribute("aria-valuenow")).toBe("60");
    const recompensas = mocks.chamadas.find((c) => c.tabela === "loyalty_rewards");
    expect(recompensas?.eq).toEqual(["active", true]);
    expect(recompensas?.select).toContain("cost_cashback_cents");
  });

  it("R112: recompensa mista mostra o custo inteiro, pontos e cashback", async () => {
    mocks.respostas.loyalty_rewards = {
      data: [
        {
          id: "m1",
          shop_id: "loja-1",
          name: "Kit premium",
          description: null,
          cost_points: 300,
          cost_cashback_cents: 1000,
          min_tier: "bronze",
        },
      ],
      error: null,
    };
    render(<Fidelidade />);
    const secao = await screen.findByRole("region", { name: "Recompensas por estabelecimento" });
    expect(within(secao).getByText(/^300 pts \+ R\$\s?10,00 de cashback$/)).toBeTruthy();
    // a conta tem 120 pts e R$ 5,00: faltam os dois
    expect(within(secao).getByText(/^180 pontos e R\$\s?5,00 de cashback$/)).toBeTruthy();
    // o resumo também mostra as duas faltas; o custo aparece uma vez só (a próxima recompensa
    // é marcada na lista, sem cartão repetido)
    expect(screen.getByText(/para resgatar "Kit premium"/).textContent).toMatch(
      /180 pontos e R\$\s?5,00 de cashback/,
    );
    expect(screen.getAllByText(/^300 pts \+ R\$\s?10,00 de cashback$/)).toHaveLength(1);
    expect(within(secao).getByText("Próxima recompensa")).toBeTruthy();
  });

  it("R112: loja sem programa mostra o estado vazio da loja, não o convite geral", async () => {
    render(<Fidelidade />);
    expect(
      await screen.findByText("Este estabelecimento ainda não tem recompensas no clube."),
    ).toBeTruthy();
    expect(screen.queryByText(/não faz parte de nenhum clube/)).toBeNull();
  });

  it("R112: ficha sem pontos ainda, mas loja com recompensa: mostra quanto falta", async () => {
    mocks.respostas.loyalty_accounts = { data: [], error: null };
    mocks.respostas.loyalty_rewards = {
      data: [
        {
          id: "r1",
          shop_id: "loja-1",
          name: "Corte grátis",
          description: null,
          cost_points: 200,
          cost_cashback_cents: 0,
          min_tier: "bronze",
        },
      ],
      error: null,
    };
    render(<Fidelidade />);
    expect(await screen.findByText("200 pontos")).toBeTruthy();
    expect(screen.queryByText(/não faz parte de nenhum clube/)).toBeNull();
  });

  it("sem ficha de cliente e sem erro, mostra o convite do primeiro atendimento", async () => {
    mocks.respostas.clients = { data: [], error: null };
    render(<Fidelidade />);
    expect(await screen.findByText(/não faz parte de nenhum clube/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("rejeição de Promise e fichas repetidas", () => {
  beforeEach(() => {
    mocks.respostas.clients = { data: [{ id: "cliente-1", shop_id: "loja-1" }], error: null };
    mocks.respostas.loyalty_accounts = { data: [conta], error: null };
    mocks.respostas.loyalty_transactions = { data: [], error: null };
    mocks.respostas.loyalty_rewards = { data: [], error: null };
  });

  it("/app: rejeição vira aviso (sem spinner eterno) e tentar de novo recupera", async () => {
    mocks.respostas.appointments = { data: null, error: null, rejeita: true };
    render(<Inicio />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    mocks.respostas.appointments = { data: [agendamento], error: null };
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText(/Design de sobrancelha/)).toBeTruthy();
  });

  it("/app/historico, /app/pontos e /app/fidelidade: rejeição vira aviso", async () => {
    mocks.respostas.clients = { data: null, error: null, rejeita: true };
    for (const Tela of [Historico, Pontos, Fidelidade]) {
      const { unmount } = render(<Tela />);
      expect(await screen.findByRole("alert")).toBeTruthy();
      unmount();
    }
  });

  it("/app/pontos: duas fichas na mesma loja aparecem como uma loja, com a soma", async () => {
    mocks.respostas.clients = {
      data: [
        { id: "cliente-1", shop_id: "loja-1" },
        { id: "cliente-2", shop_id: "loja-1" },
      ],
      error: null,
    };
    mocks.respostas.loyalty_accounts = {
      data: [conta, { ...conta, points: 30, cashback_cents: 100, tier: "silver" }],
      error: null,
    };
    render(<Pontos />);
    expect(await screen.findAllByText("Studio Bela Forma")).toHaveLength(1);
    expect(screen.getAllByText("150 pts")).toHaveLength(1);
  });
});

describe("/app/fidelidade: recompensa olha só a conta da loja dela", () => {
  beforeEach(() => {
    mocks.respostas.clients = {
      data: [
        { id: "cliente-1", shop_id: "loja-1" },
        { id: "cliente-2", shop_id: "loja-2" },
      ],
      error: null,
    };
    mocks.respostas.loyalty_accounts = {
      data: [
        { shop_id: "loja-1", points: 50, cashback_cents: 0, tier: "bronze" },
        { shop_id: "loja-2", points: 50, cashback_cents: 0, tier: "bronze" },
      ],
      error: null,
    };
    mocks.respostas.loyalty_rewards = {
      data: [
        {
          id: "r-1",
          shop_id: "loja-1",
          name: "Corte grátis",
          description: null,
          cost_points: 100,
          min_tier: null,
        },
      ],
      error: null,
    };
    mocks.respostas.loyalty_transactions = { data: [], error: null };
  });

  it("50 pontos em cada loja não liberam recompensa de 100 de uma delas", async () => {
    render(<Fidelidade />);
    expect((await screen.findByText(/para resgatar/)).textContent).toContain("50 pontos");
    expect(screen.queryByText(/Você já pode resgatar/)).toBeNull();
  });

  it("as barras de progresso têm nome e a recompensa não aparece duas vezes", async () => {
    render(<Fidelidade />);
    await screen.findByText(/para resgatar/);

    const barras = screen.getAllByRole("progressbar");
    // só a barra da recompensa no catálogo da loja (não há barra de nível: o banco não
    // conhece limites de pontos por nível); a próxima recompensa é marcada no próprio
    // catálogo, sem um cartão à parte com a mesma barra
    expect(barras).toHaveLength(1);
    expect(screen.queryByRole("progressbar", { name: /nível/ })).toBeNull();
    for (const barra of barras) expect(barra).toHaveAccessibleName();
    expect(
      screen.getByRole("progressbar", { name: /^Pontos juntados para Corte grátis em / }),
    ).toBeTruthy();
    expect(screen.getAllByText("Próxima recompensa")).toHaveLength(1);
    expect(screen.getAllByText("Corte grátis")).toHaveLength(1);
  });
});

it("/app/pontos: rejeição só na consulta dos nomes mantém a lista e mostra o aviso discreto", async () => {
  mocks.respostas.clients = { data: [{ id: "cliente-1", shop_id: "loja-1" }], error: null };
  mocks.respostas.loyalty_accounts = { data: [conta], error: null };
  mocks.respostas.loyalty_transactions = { data: [], error: null };
  mocks.respostas.client_booked_shops = { data: null, error: null, rejeita: true };
  render(<Pontos />);
  expect(await screen.findByText("120 pts")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain(
    "O nome do estabelecimento não carregou agora.",
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

describe("loja de Manaus: as listas falam o relógio da loja", () => {
  // 23:30 de 30/11 em Manaus; em Brasília já é 01/12
  const NOITE = "2026-12-01T03:30:00Z";
  beforeEach(() => {
    mocks.respostas.clients = { data: [{ id: "cliente-1", shop_id: "loja-1" }], error: null };
    mocks.respostas.client_booked_shops = {
      data: [{ id: "loja-1", name: "Studio Bela Forma", timezone: "America/Manaus" }],
      error: null,
    };
    mocks.respostas.appointments = { data: [{ ...agendamento, starts_at: NOITE }], error: null };
    mocks.respostas.loyalty_accounts = { data: [conta], error: null };
    mocks.respostas.loyalty_rewards = { data: [], error: null };
    mocks.respostas.loyalty_transactions = {
      data: [{ id: "t1", kind: "earn_points", reason: null, created_at: NOITE, shop_id: "loja-1" }],
      error: null,
    };
  });

  it.each([
    ["/app", Inicio],
    ["/app/historico", Historico],
  ])("%s: dia e hora de lá", async (_, Tela) => {
    render(<Tela />);
    expect(await screen.findByText(/^30\/11\/2026 às 23:30/)).toBeTruthy();
  });

  it.each([
    ["/app/pontos", Pontos],
    ["/app/fidelidade", Fidelidade],
  ])("%s: o dia do lançamento é o de lá", async (_, Tela) => {
    render(<Tela />);
    expect(await screen.findByText("30/11/2026")).toBeTruthy();
  });

  it.each([
    ["/app/pontos", Pontos],
    ["/app/fidelidade", Fidelidade],
  ])("%s: sem o fuso da loja, a data diz que é a do aparelho", async (_, Tela) => {
    mocks.respostas.client_booked_shops = { data: null, error: { code: "57014" } };
    render(<Tela />);
    expect(await screen.findByText(/^\d{2}\/\d{2}\/2026, data do seu aparelho$/)).toBeTruthy();
  });
});
