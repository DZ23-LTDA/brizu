import { readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MudancaDoSuporte } from "@/components/platform/mudanca-do-suporte";
import { TABELAS_DO_SUPORTE } from "@/lib/plataforma/mudanca-do-suporte";

/* Item 1.390: a auditoria diz o que o suporte mudou (tabela, linha e campos), e não só que ele mudou algo. */
const LINHA = "11111111-1111-4111-8111-111111111111";
const OUTRA = "22222222-2222-4222-8222-222222222222";
const PESSOA = "33333333-3333-4333-8333-333333333333";

const m = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  auditoria: [] as unknown[],
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    m.componente = opcoes.component;
    return opcoes;
  },
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/plataforma/platform-users.functions", () => ({
  platformListUsers: async () => ({
    users: [
      {
        id: PESSOA,
        email: "ana@teste.invalid",
        full_name: "Ana",
        avatar_url: null,
        roles: [],
        phone: null,
        shops: [],
        banned_until: null,
        last_sign_in_at: null,
        created_at: "2026-12-01T12:00:00Z",
      },
    ],
    total: 1,
  }),
  platformListAudit: async () => ({ items: m.auditoria }),
  platformResetPassword: vi.fn(),
  platformBanUser: vi.fn(),
  platformUnbanUser: vi.fn(),
  platformSetUserRole: vi.fn(),
}));
await import("@/routes/_authenticated/platform.users");

const mudou = (metadata: unknown, action = "support.change") => ({
  id: `${action}-1`,
  action,
  actor_id: null,
  actor_email: "suporte@teste.invalid",
  target_user_id: PESSOA,
  target_shop_id: null,
  reason: "Pedido 42",
  metadata,
  ip_address: null,
  user_agent: null,
  created_at: "2026-12-29T12:00:00Z",
});
const texto = (metadata: unknown, action?: string) => {
  const { container } = render(<MudancaDoSuporte registro={mudou(metadata, action)} />);
  return container.textContent;
};

beforeEach(() => {
  m.auditoria = [
    mudou({
      tabela: "services",
      acao: "UPDATE",
      linha: { id: LINHA },
      campos: ["active", "price"],
    }),
  ];
});

describe("o que o suporte mudou", () => {
  it("alteração: tabela, campos e linha, com os nomes que a pessoa conhece", () => {
    expect(
      texto({
        tabela: "services",
        acao: "UPDATE",
        linha: { id: LINHA },
        campos: ["active", "price"],
      }),
    ).toBe(`Serviços: linha alteradaCampos: Ativo, PreçoLinha: ${LINHA}`);
  });

  it.each([
    ["INSERT", "Horário de funcionamento: linha criada"],
    ["DELETE", "Horário de funcionamento: linha apagada"],
  ])("%s não tem lista de campos, e não inventa uma", (acao, titulo) => {
    expect(texto({ tabela: "business_hours", acao, linha: { id: LINHA } })).toBe(
      `${titulo}Linha: ${LINHA}`,
    );
  });

  it("salvou sem mudar nada: diz isso", () => {
    expect(
      texto({ tabela: "services", acao: "UPDATE", linha: { id: LINHA }, campos: [] }),
    ).toContain("Nenhum campo mudou");
  });

  it("chave de duas partes, e chave trocada: mostra as duas e a nova", () => {
    const t = texto({
      tabela: "professional_services",
      acao: "UPDATE",
      linha: { service_id: LINHA, professional_id: OUTRA },
      linha_nova: { service_id: LINHA, professional_id: PESSOA },
      campos: ["professional_id"],
    });
    expect(t).toContain(`Linha: Profissional ${OUTRA}, Serviço ${LINHA}`);
    expect(t).toContain(`Passou a ser: Profissional ${PESSOA}, Serviço ${LINHA}`);
  });

  it("tabela e campo que a tela ainda não conhece aparecem com o nome do banco", () => {
    const t = texto({
      tabela: "tabela_nova",
      acao: "UPDATE",
      linha: { id: LINHA },
      campos: ["campo_novo"],
    });
    expect(t).toContain("tabela_nova: linha alterada");
    expect(t).toContain("Campos: campo_novo");
  });

  it("nome herdado de objeto não vira rótulo", () => {
    const t = texto({
      tabela: "constructor",
      acao: "UPDATE",
      linha: { id: LINHA },
      campos: ["toString"],
    });
    expect(t).toContain("constructor: linha alterada");
    expect(t).toContain("Campos: toString");
  });

  it.each([
    ["sem dados", null],
    ["vazio", {}],
    ["sem a linha", { tabela: "services", acao: "UPDATE", campos: ["price"] }],
    ["linha vazia", { tabela: "services", acao: "DELETE", linha: {} }],
    ["valor que não é código", { tabela: "services", acao: "DELETE", linha: { id: "Ana, 11 9" } }],
    ["alteração sem os campos", { tabela: "services", acao: "UPDATE", linha: { id: LINHA } }],
    ["ação desconhecida", { tabela: "services", acao: "TRUNCATE", linha: { id: LINHA } }],
  ])("ATAQUE: registro incompleto (%s) avisa, nunca fica em branco", (_nome, metadata) => {
    expect(texto(metadata)).toBe("Registro incompleto: não dá para saber o que mudou.");
  });

  it("outras ações não mostram nada, mesmo com dados parecidos", () => {
    expect(texto({ tabela: "services", acao: "DELETE", linha: { id: LINHA } }, "user.banned")).toBe(
      "",
    );
  });

  it("o gatilho grava com estes nomes, sem nulos, e a chave nova só quando ela muda", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124003596_brizu_rastro_do_suporte.sql",
      "utf8",
    );
    const montado = /jsonb_strip_nulls\(jsonb_build_object\(([\s\S]+?)\)\)\);/.exec(sql)![1]!;
    expect(montado.replace(/\s+/g, " ").trim()).toBe(
      "'suporte_id', s.id, 'tabela', TG_TABLE_NAME, 'acao', TG_OP, 'linha', v_linha, " +
        "'linha_nova', CASE WHEN TG_OP = 'UPDATE' AND v_linha_nova <> v_linha THEN v_linha_nova END, " +
        "'campos', v_campos",
    );
  });

  it("toda tabela que o suporte pode gravar tem nome na tela", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124003453_brizu_sessao_de_suporte.sql",
      "utf8",
    );
    const lista = /WHEN 'gravacao' THEN ARRAY\[([^\]]+)\]/.exec(sql)![1]!;
    const liberadas = [...lista.matchAll(/'(\w+)'/g)].map((x) => x[1]);
    expect(Object.keys(TABELAS_DO_SUPORTE).sort()).toEqual(liberadas.sort());
  });
});

describe("tela de usuários da plataforma", () => {
  const montar = () => {
    const Tela = m.componente!;
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <Tela />
      </QueryClientProvider>,
    );
  };

  it("a aba Auditoria mostra o que mudou, junto do motivo e de quem fez", async () => {
    montar();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Auditoria" }));
    const linha = (await screen.findByText("Serviços: linha alterada")).closest("tr")!;
    expect(linha).toHaveTextContent("Campos: Ativo, Preço");
    expect(linha).toHaveTextContent(`Linha: ${LINHA}`);
    expect(linha).toHaveTextContent("Pedido 42");
    expect(linha).toHaveTextContent("suporte@teste.invalid");
  });

  it("o histórico na ficha da pessoa mostra o mesmo", async () => {
    montar();
    await screen.findByText("ana@teste.invalid");
    fireEvent.click(screen.getByRole("button", { name: "Ver detalhes de Ana" }));
    const historico = await screen.findByRole("region", { name: "Histórico do usuário" });
    expect(await within(historico).findByText("Serviços: linha alterada")).toBeTruthy();
    expect(historico).toHaveTextContent("Campos: Ativo, Preço");
    expect(historico).toHaveTextContent(`Linha: ${LINHA}`);
    expect(historico).toHaveTextContent("Pedido 42");
  });
});
