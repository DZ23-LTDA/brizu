import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const banco = vi.hoisted(() => ({
  chamadas: [] as Array<[string, unknown]>,
  situacao: null as unknown,
  erro: null as unknown,
  falhaAoGravar: false,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: { _motivo?: string | null }) => {
      banco.chamadas.push([nome, args]);
      if (nome === "brizu_bloqueio_da_ficha")
        return Promise.resolve({ data: banco.situacao, error: banco.erro });
      if (banco.falhaAoGravar)
        return Promise.resolve({ data: null, error: { message: "sem_permissao_na_loja" } });
      return Promise.resolve({
        data: args._motivo
          ? { bloqueado: true, pode_mudar: true, motivo: args._motivo, vale_ate: VALE_ATE }
          : { bloqueado: false, pode_mudar: true },
        error: null,
      });
    },
  },
}));

import { BloqueioDoNumero } from "@/components/admin/bloqueio-do-numero";

// 2h da manhã de 27/06 em UTC ainda é dia 26 no relógio do estabelecimento
const VALE_ATE = "2027-06-27T02:00:00Z";
const GERENCIA = { bloqueado: true, pode_mudar: true, motivo: "faltas", vale_ate: VALE_ATE };

const montar = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <BloqueioDoNumero fichaId="f1" fuso="America/Sao_Paulo" />
    </QueryClientProvider>,
  );
const gravacoes = () => banco.chamadas.filter(([nome]) => nome === "brizu_bloquear_ficha");

afterEach(() => {
  cleanup();
  Object.assign(banco, { chamadas: [], situacao: null, erro: null, falhaAoGravar: false });
});

describe("bloquear o número na ficha", () => {
  it("a gerência só bloqueia depois de escolher um motivo da lista", async () => {
    banco.situacao = { bloqueado: false, pode_mudar: true };
    montar();
    const botao = await screen.findByRole("button", { name: "Bloquear número" });
    expect((botao as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: "reservas_falsas" } });
    fireEvent.click(botao);
    expect(await screen.findByText("Número bloqueado")).toBeTruthy();
    expect(screen.getByText("Motivo: Reservas falsas. Vale até 26/06/2027.")).toBeTruthy();
    expect(gravacoes()).toEqual([
      ["brizu_bloquear_ficha", { _client: "f1", _motivo: "reservas_falsas" }],
    ]);
  });

  it("renovar repete o motivo; desbloquear manda sem motivo", async () => {
    banco.situacao = GERENCIA;
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Renovar por 6 meses" }));
    await waitFor(() => expect(gravacoes()).toHaveLength(1));
    const desbloquear = screen.getByRole("button", { name: "Desbloquear" }) as HTMLButtonElement;
    await waitFor(() => expect(desbloquear.disabled).toBe(false));
    fireEvent.click(desbloquear);
    expect(await screen.findByText("Bloquear este número")).toBeTruthy();
    expect(gravacoes().map(([, a]) => (a as { _motivo: unknown })._motivo)).toEqual([
      "faltas",
      null,
    ]);
  });

  it("a recepção vê que está bloqueado, sem motivo, validade nem botão", async () => {
    banco.situacao = { bloqueado: true, pode_mudar: false };
    montar();
    expect(await screen.findByText("Número bloqueado")).toBeTruthy();
    expect(screen.queryByText(/Motivo/)).toBeNull();
    expect(screen.queryByText(/Vale até/)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("nada aparece para a recepção num número livre nem para quem não edita a ficha", async () => {
    for (const situacao of [{ bloqueado: false, pode_mudar: false }, null]) {
      banco.chamadas = [];
      banco.situacao = situacao;
      const { container } = montar();
      await waitFor(() => expect(banco.chamadas).toHaveLength(1));
      await Promise.resolve();
      expect(container.textContent).toBe("");
      cleanup();
    }
  });

  it("falha ao ler e falha ao gravar são ditas, e a tela não muda de estado", async () => {
    banco.erro = { message: "fora do ar" };
    montar();
    expect((await screen.findByRole("alert")).textContent).toMatch(/Não deu para ver/);
    cleanup();
    Object.assign(banco, { erro: null, situacao: GERENCIA, falhaAoGravar: true });
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Desbloquear" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Não deu para gravar/);
    expect(screen.getByText("Número bloqueado")).toBeTruthy();
  });
});
