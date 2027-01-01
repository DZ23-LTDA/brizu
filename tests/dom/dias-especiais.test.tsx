import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DiasEspeciais } from "@/components/admin/dias-especiais";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...a: unknown[]) => rpc(...a) },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const MARCADO = {
  dia: "2026-12-24",
  versao: 3,
  abre: "09:00",
  fecha: "14:00",
  pausa_inicio: null,
  pausa_fim: null,
  motivo: "véspera",
  fica_fechado: null,
};
const NATAL = { ...MARCADO, dia: "2026-12-25", motivo: null, fica_fechado: "Feriado: Natal" };
const FORA = {
  ok: false,
  code: "FICAM_DE_FORA",
  conferencia: "abc",
  total: 1,
  atendimentos: [
    {
      id: "a1",
      starts_at: "2026-12-31T19:00:00Z",
      cliente: "Ana",
      servico: "Corte",
      profissional: "Bia",
    },
  ],
};

let gravacoes: Array<Record<string, unknown>> = [];
let respostas: unknown[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T12:00:00-03:00"));
  gravacoes = [];
  respostas = [];
  rpc.mockImplementation(async (nome: string, args: Record<string, unknown>) => {
    if (nome === "brizu_dias_especiais") {
      // a data removida (sem horário) não aparece na lista
      return { data: [MARCADO, NATAL, { ...MARCADO, dia: "2026-12-26", abre: null }], error: null };
    }
    gravacoes.push(args);
    return { data: respostas.shift() ?? { ok: true, versao: 1 }, error: null };
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const tela = (podeEditar = true) =>
  render(<DiasEspeciais shopId="s1" fuso="America/Sao_Paulo" podeEditar={podeEditar} />);

function preencher(dia: string) {
  fireEvent.change(screen.getByLabelText("Data"), { target: { value: dia } });
  fireEvent.change(screen.getByLabelText("Abre"), { target: { value: "09:00" } });
  fireEvent.change(screen.getByLabelText("Fecha"), { target: { value: "14:00" } });
}
const salvar = () =>
  fireEvent.click(screen.getByRole("button", { name: "Salvar horário especial" }));

describe("dias com horário especial", () => {
  it("lista o que vale, com o motivo para a equipe, e quem não é da gestão só lê", async () => {
    tela(false);
    expect(await screen.findByText("quinta-feira, 24/12/2026")).toBeInTheDocument();
    expect(screen.getByText("véspera")).toBeInTheDocument();
    expect(screen.queryByText(/26\/12/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Data")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("salva a data nova com versão 0 e sem campos vazios", async () => {
    tela();
    // de hoje até onde a lista lê (400 dias): além disso a data salva não apareceria
    const data = await screen.findByLabelText("Data");
    expect(data).toHaveAttribute("min", "2026-12-20");
    expect(data).toHaveAttribute("max", "2028-01-24");
    preencher("2026-12-31");
    salvar();
    await waitFor(() => expect(gravacoes).toHaveLength(1));
    expect(gravacoes[0]).toEqual({
      _shop_id: "s1",
      _dia: "2026-12-31",
      _horario: { abre: "09:00", fecha: "14:00" },
      _versao: 0,
    });
  });

  it("mostra quem fica de fora antes de gravar e só confirma com a lista vista", async () => {
    respostas = [FORA];
    tela();
    await screen.findByLabelText("Data");
    preencher("2026-12-31");
    salvar();
    expect(
      await screen.findByText("1 atendimento fica fora do novo horário. Nenhum será cancelado."),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Ana, Corte com Bia");
    fireEvent.click(screen.getByRole("button", { name: "Salvar mesmo assim" }));
    await waitFor(() => expect(gravacoes).toHaveLength(2));
    expect(gravacoes[1]).toMatchObject({ _vistos: "abc", _dia: "2026-12-31" });
  });

  it("remove pela versão lida", async () => {
    tela();
    fireEvent.click(
      await screen.findByRole("button", { name: /Remover o horário especial de quinta-feira/ }),
    );
    await waitFor(() => expect(gravacoes).toHaveLength(1));
    expect(gravacoes[0]).toMatchObject({ _dia: "2026-12-24", _horario: null, _versao: 3 });
  });

  it("remover o de um feriado reaberto avisa que o dia fica fechado, e mostra quem fica de fora", async () => {
    respostas = [FORA, { ok: true, versao: 4 }];
    const mudou = vi.fn();
    render(
      <DiasEspeciais shopId="s1" fuso="America/Sao_Paulo" podeEditar onFechamentoMudou={mudou} />,
    );
    fireEvent.click(await screen.findByRole("button", { name: /especial de sexta-feira/ }));
    const aviso = "Ao remover, sexta-feira, 25/12/2026 fica fechado (Natal).";
    expect(await screen.findByRole("alert")).toHaveTextContent(aviso);
    expect(gravacoes).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /especial de sexta-feira/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Remover e fechar o dia" }));
    expect(await screen.findByText(/^1 atendimento fica fora/)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(aviso);
    expect(mudou).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remover e fechar o dia" }));
    await waitFor(() => expect(mudou).toHaveBeenCalledTimes(1));
    expect(gravacoes[1]).toMatchObject({ _dia: "2026-12-25", _horario: null, _vistos: "abc" });
  });

  it("intervalo que ocupa o dia todo: diz por que não salvou", async () => {
    respostas = [{ ok: false, code: "PAUSA_TODA" }];
    tela();
    await screen.findByLabelText("Data");
    preencher("2026-12-31");
    salvar();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "O intervalo ocupa o horário inteiro: não sobraria nenhuma hora para reservar.",
    );
  });

  it("dia fechado pergunta antes de reabrir, e grava as duas coisas num pedido só", async () => {
    respostas = [
      { ok: false, code: "DIA_FECHADO" },
      { ok: true, versao: 1 },
    ];
    const reaberto = vi.fn();
    render(
      <DiasEspeciais
        shopId="s1"
        fuso="America/Sao_Paulo"
        podeEditar
        onFechamentoMudou={reaberto}
      />,
    );
    await screen.findByText("véspera");
    preencher("2026-12-31");
    salvar();
    fireEvent.click(await screen.findByRole("button", { name: "Reabrir e salvar" }));
    await waitFor(() => expect(reaberto).toHaveBeenCalledTimes(1));
    expect(gravacoes[0]!._horario).not.toHaveProperty("reabrir");
    expect(gravacoes[1]!._horario).toMatchObject({ abre: "09:00", fecha: "14:00", reabrir: true });
  });

  it("dia fechado devolve o texto aprovado", async () => {
    respostas = [{ ok: false, code: "DIA_FECHADO" }];
    tela();
    await screen.findByLabelText("Data");
    preencher("2026-12-25");
    salvar();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Este dia está marcado como fechado. Reabrir já com este horário?",
    );
  });
});
