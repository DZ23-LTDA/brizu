// Nenhum código do banco na tela: o que a pessoa lê é o rótulo.
import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const banco = vi.hoisted(() => ({ linhas: [] as Record<string, unknown>[] }));
const loja = vi.hoisted(() => ({ id: "loja-a", timezone: "America/Sao_Paulo" }));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({ options: opcoes }),
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: loja, loading: false }),
}));
vi.mock("@/integrations/supabase/client", () => {
  const consulta = {
    select: () => consulta,
    eq: () => consulta,
    ilike: () => consulta,
    order: () => consulta,
    range: () => Promise.resolve({ data: banco.linhas, error: null, count: banco.linhas.length }),
  };
  return { supabase: { from: () => consulta } };
});

import {
  FAIXA_DE_QUALIDADE,
  rotulo,
  SAUDE_DA_SOFIA,
  SEVERIDADE,
  SITUACAO_DO_PLANO,
} from "@/lib/comum/rotulos";
import type { ConversationQualityBand } from "@/lib/sofia/sofia-conversation-quality.server";
import type { ShopHealthBand } from "@/lib/sofia/sofia-shop-health.server";

const cupons = await import("@/routes/_authenticated/admin/cupons");
const equipamentos = await import("@/routes/_authenticated/admin/equipamentos");
const pagina = (modulo: { Route: unknown }) =>
  (modulo.Route as { options: { component: ComponentType } }).options.component;

afterEach(cleanup);

describe("cupons", () => {
  it("o tipo sai em português e o valor em reais ou em porcentagem", async () => {
    banco.linhas = [
      // o valor fixo é guardado em reais: 15 é quinze reais, não quinze centavos
      { id: "1", code: "FIXO15", kind: "fixed", value: 15, active: true },
      { id: "2", code: "DEZ", kind: "percent", value: 12.5, active: true },
      { id: "3", code: "VAZIO", kind: "fixed", value: null, active: true },
    ];
    const Pagina = pagina(cupons);
    render(<Pagina />);
    const fixo = (await screen.findByText("FIXO15")).closest("tr")!;
    const percentual = screen.getByText("DEZ").closest("tr")!;

    expect(fixo).toHaveTextContent("Valor fixo");
    expect(fixo).toHaveTextContent(/R\$\s15,00/);
    expect(percentual).toHaveTextContent("Percentual");
    expect(percentual).toHaveTextContent("12,5%");
    // sem valor não vira "R$ 0,00"
    expect(screen.getByText("VAZIO").closest("tr")).toHaveTextContent("Não informado");
    expect(screen.queryByText("fixed")).not.toBeInTheDocument();
    expect(screen.queryByText("percent")).not.toBeInTheDocument();
  });

  it("o máximo de usos tem separador de milhar, e sem teto o cupom é ilimitado", async () => {
    banco.linhas = [
      { id: "1", code: "MIL", kind: "percent", value: 10, max_uses: 1000, active: true },
      { id: "2", code: "SEMTETO", kind: "percent", value: 10, max_uses: null, active: true },
      { id: "3", code: "UM", kind: "percent", value: 10, max_uses: 1, active: true },
    ];
    const Pagina = pagina(cupons);
    render(<Pagina />);
    const mil = (await screen.findByText("MIL")).closest("tr")!;

    expect(mil).toHaveTextContent("1.000");
    expect(screen.getByText("SEMTETO").closest("tr")).toHaveTextContent("Sem limite");
    expect(screen.getByText("UM").closest("tr")).not.toHaveTextContent("Sem limite");
    // só a coluna do máximo diz "Sem limite": as outras colunas vazias seguem como estavam
    expect(screen.getAllByText("Sem limite")).toHaveLength(1);
  });

  it("loja de Manaus: a validade é a hora de lá", async () => {
    banco.linhas = [
      { id: "1", code: "FUTURO", kind: "percent", value: 5, expires_at: "2099-01-10T15:30:00Z" },
    ];
    loja.timezone = "America/Manaus";
    try {
      const Pagina = pagina(cupons);
      render(<Pagina />);
      const futuro = (await screen.findByText("FUTURO")).closest("tr")!;
      expect(futuro).toHaveTextContent("10/01/2099, 11:30");
    } finally {
      loja.timezone = "America/Sao_Paulo";
    }
  });

  it("a validade sai em data e hora de Brasília; sem data não vence; vencido é marcado", async () => {
    banco.linhas = [
      // 15:30 UTC = 12:30 em Brasília, qualquer que seja o fuso de quem abre a tela
      { id: "1", code: "FUTURO", kind: "percent", value: 5, expires_at: "2099-01-10T15:30:00Z" },
      { id: "2", code: "SEMDATA", kind: "percent", value: 5, expires_at: null },
      { id: "3", code: "VELHO", kind: "percent", value: 5, expires_at: "2020-03-01T03:00:00Z" },
      { id: "4", code: "RUIM", kind: "percent", value: 5, expires_at: "ontem" },
    ];
    const Pagina = pagina(cupons);
    render(<Pagina />);
    const futuro = (await screen.findByText("FUTURO")).closest("tr")!;

    expect(futuro).toHaveTextContent("10/01/2099, 12:30");
    expect(futuro).not.toHaveTextContent("Vencido");
    expect(futuro).not.toHaveTextContent("T15:30");
    expect(screen.getByText("SEMDATA").closest("tr")).toHaveTextContent("Sem validade");
    // 03:00 UTC é a meia-noite de Brasília, no mesmo dia
    expect(screen.getByText("VELHO").closest("tr")).toHaveTextContent("01/03/2020, 00:00");
    expect(screen.getByText("VELHO").closest("tr")).toHaveTextContent("Vencido");
    expect(screen.getByText("RUIM").closest("tr")).toHaveTextContent("Data inválida");
  });
});

describe("campos de escolha nas tabelas de cadastro", () => {
  it("mostram o rótulo do formulário, e o código desconhecido não some", async () => {
    banco.linhas = [
      { id: "1", name: "Secador", status: "maintenance", active: true },
      { id: "2", name: "Cadeira", status: "novo_codigo", active: true },
    ];
    const Pagina = pagina(equipamentos);
    render(<Pagina />);
    const secador = (await screen.findByText("Secador")).closest("tr")!;

    expect(secador).toHaveTextContent("Em manutenção");
    expect(screen.getByText("Cadeira").closest("tr")).toHaveTextContent("novo_codigo");
  });
});

describe("rotulo", () => {
  it("traduz, mantém o desconhecido e marca o vazio", () => {
    expect(rotulo(SITUACAO_DO_PLANO, "constructor")).toBe("constructor");
    expect(rotulo(SITUACAO_DO_PLANO, "past_due")).toBe("Pagamento atrasado");
    expect(rotulo(SITUACAO_DO_PLANO, "outro")).toBe("outro");
    expect(rotulo(SITUACAO_DO_PLANO, null)).toBe("—");
  });
});

describe("faixas da tela da Sofia", () => {
  // o tipo obriga a lista a ter todos os códigos que o servidor pode devolver
  const saude: Record<ShopHealthBand, true> = {
    world_class: true,
    excellent: true,
    healthy: true,
    attention: true,
    warning: true,
    critical: true,
  };
  const qualidade: Record<ConversationQualityBand, true> = {
    excellent: true,
    very_good: true,
    good: true,
    fair: true,
    poor: true,
  };

  it("toda faixa e a ausência de gravidade têm rótulo", () => {
    for (const faixa of Object.keys(saude)) expect(rotulo(SAUDE_DA_SOFIA, faixa)).not.toBe(faixa);
    for (const faixa of Object.keys(qualidade))
      expect(rotulo(FAIXA_DE_QUALIDADE, faixa)).not.toBe(faixa);
    expect(rotulo(SEVERIDADE, "none")).toBe("Nenhuma");
  });
});
