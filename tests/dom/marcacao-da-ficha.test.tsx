import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const banco = vi.hoisted(() => ({
  chamadas: [] as Array<[string, Record<string, unknown>]>,
  respostas: {} as Record<string, unknown>,
  erros: {} as Record<string, unknown>,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: Record<string, unknown>) => {
      banco.chamadas.push([nome, args]);
      const erro = banco.erros[nome] ?? null;
      return Promise.resolve({ data: erro ? null : (banco.respostas[nome] ?? null), error: erro });
    },
  },
}));

import { FaltasEHorariosDoNumero } from "@/components/admin/marcacao-da-ficha";
import { RegraDeFaltasCard } from "@/components/admin/regra-de-faltas";

const LER = "brizu_marcacao_da_ficha";
const CANCELAR = "brizu_cancelar_do_numero";
const horario = (id: string, pagamento = false) => ({
  id,
  // 2h da manhã de 27/06 em UTC ainda é dia 26 no relógio do estabelecimento
  inicio: "2027-06-27T02:00:00Z",
  servico: "Corte",
  profissional: "Rui",
  pagamento,
});
const GERENCIA = {
  faltas: 0,
  barrada: false,
  pode_mudar: true,
  horarios: [horario("h1"), horario("h2"), horario("pago", true)],
  volta: null,
  registro: [],
};

const montar = (tela: ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {tela}
    </QueryClientProvider>,
  );
const ficha = () => montar(<FaltasEHorariosDoNumero fichaId="f1" fuso="America/Sao_Paulo" />);
const chamadas = (nome: string) => banco.chamadas.filter(([n]) => n === nome).map(([, a]) => a);

afterEach(() => {
  cleanup();
  Object.assign(banco, { chamadas: [], respostas: {}, erros: {} });
});

describe("faltas e horários do número, na ficha", () => {
  it("cancela só depois de mostrar a lista, sem os pagos, e sem avisar nem bloquear por conta própria", async () => {
    banco.respostas = { [LER]: GERENCIA, [CANCELAR]: { ok: true, cancelados: 2 } };
    ficha();
    fireEvent.click(await screen.findByRole("button", { name: /Cancelar todos os horários/ }));
    const janela = await screen.findByRole("alertdialog");
    expect(within(janela).getAllByText("26/06/2027 às 23:00")).toHaveLength(2);
    expect(chamadas(CANCELAR)).toHaveLength(0);
    fireEvent.click(within(janela).getByRole("button", { name: "Cancelar 2 horários" }));
    expect(
      await screen.findByText(
        "2 horários cancelados. 1 tem pagamento on-line e precisa ser cancelado pela agenda.",
      ),
    ).toBeTruthy();
    expect(chamadas(CANCELAR)).toEqual([
      { _client: "f1", _horarios: ["h1", "h2"], _avisar: false },
    ]);
  });

  it("horário de outra ficha com o mesmo telefone aparece com o nome dela", async () => {
    const lista = [horario("h1"), { ...horario("h2"), de: "Filha" }];
    banco.respostas = { [LER]: { ...GERENCIA, horarios: lista } };
    ficha();
    fireEvent.click(await screen.findByRole("button", { name: /Cancelar todos os horários/ }));
    const janela = await screen.findByRole("alertdialog");
    expect(
      within(janela)
        .getAllByText(/^Corte, com Rui/)
        .map((e) => e.textContent),
    ).toEqual(["Corte, com Rui", "Corte, com Rui (Filha)"]);
  });

  it("avisar e bloquear vão quando a pessoa escolhe", async () => {
    banco.respostas = { [LER]: GERENCIA, [CANCELAR]: { ok: true, cancelados: 2 } };
    ficha();
    fireEvent.click(await screen.findByRole("button", { name: /Cancelar todos os horários/ }));
    const janela = await screen.findByRole("alertdialog");
    fireEvent.click(within(janela).getByRole("checkbox"));
    fireEvent.change(within(janela).getByRole("combobox"), {
      target: { value: "reservas_falsas" },
    });
    fireEvent.click(within(janela).getByRole("button", { name: "Cancelar 2 horários" }));
    await waitFor(() => expect(chamadas(CANCELAR)).toHaveLength(1));
    expect(chamadas(CANCELAR)[0]).toMatchObject({
      _avisar: true,
      _motivo_do_bloqueio: "reservas_falsas",
    });
  });

  it("desistir em Voltar não guarda o avisar nem o bloqueio marcados", async () => {
    banco.respostas = { [LER]: GERENCIA };
    ficha();
    fireEvent.click(await screen.findByRole("button", { name: /Cancelar todos os horários/ }));
    let janela = await screen.findByRole("alertdialog");
    fireEvent.click(within(janela).getByRole("checkbox"));
    fireEvent.change(within(janela).getByRole("combobox"), { target: { value: "conduta" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Voltar" }));
    fireEvent.click(await screen.findByRole("button", { name: /Cancelar todos os horários/ }));
    janela = await screen.findByRole("alertdialog");
    expect((within(janela).getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    expect((within(janela).getByRole("combobox") as HTMLSelectElement).value).toBe("");
  });

  it("lista que mudou no meio: nada foi cancelado, a janela fica aberta e a lista é relida", async () => {
    banco.respostas = { [LER]: GERENCIA, [CANCELAR]: { ok: false, code: "lista_mudou" } };
    ficha();
    fireEvent.click(await screen.findByRole("button", { name: /Cancelar todos os horários/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar 2 horários" }));
    const janela = await screen.findByRole("alertdialog");
    expect((await within(janela).findByRole("alert")).textContent).toMatch(/Nada foi cancelado/);
    expect(chamadas(LER).length).toBeGreaterThan(1);
  });

  it("só horário pago: não oferece cancelar e diz por onde", async () => {
    banco.respostas = { [LER]: { ...GERENCIA, horarios: [horario("pago", true)] } };
    ficha();
    expect(await screen.findByText(/pagamento on-line e não sai junto/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("marcar de novo diz o que voltou e o que a vaga ocupada não deixou voltar", async () => {
    banco.respostas = {
      [LER]: {
        ...GERENCIA,
        horarios: [],
        volta: { lote: "l1", quantos: 2, ate: "2027-06-27T02:00:00Z" },
      },
      brizu_marcar_de_novo: {
        marcados: 1,
        falhas: [{ inicio: "2027-06-27T02:00:00Z", servico: "Corte", ocupado: true }],
      },
    };
    ficha();
    fireEvent.click(await screen.findByRole("button", { name: "Marcar de novo" }));
    expect(await screen.findByText("1 horário marcado de novo.")).toBeTruthy();
    expect(screen.getByText(/o horário já foi ocupado/)).toBeTruthy();
    expect(chamadas("brizu_marcar_de_novo")).toEqual([{ _client: "f1", _lote: "l1" }]);
  });

  it("troca de fuso depois do cancelamento: diz por que não marca de novo daqui", async () => {
    banco.respostas = { [LER]: { ...GERENCIA, horarios: [], volta_encerrada_pelo_fuso: true } };
    ficha();
    expect(await screen.findByText(/O fuso do estabelecimento mudou/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Marcar de novo" })).toBeNull();
  });

  it("a recepção vê as faltas, sem botão, horário nem registro", async () => {
    banco.respostas = { [LER]: { faltas: 2, barrada: true, pode_mudar: false } };
    ficha();
    expect(await screen.findByText(/Faltou 2 vezes nos últimos 6 meses/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("Quem mudou o quê")).toBeNull();
  });

  it("a gestão vê de quando são as faltas", async () => {
    banco.respostas = {
      [LER]: {
        ...GERENCIA,
        faltas: 2,
        faltou_em: ["2026-10-10T13:00:00Z", "2026-11-02T12:00:00Z"],
      },
    };
    ficha();
    expect(
      await screen.findByText("Faltas em: 10/10/2026 às 10:00, 02/11/2026 às 09:00."),
    ).toBeTruthy();
  });

  it("com muitas faltas, mostra as três últimas e quantas mais", async () => {
    banco.respostas = {
      [LER]: {
        ...GERENCIA,
        faltas: 5,
        faltou_em: ["06", "07", "08", "09", "10"].map((mes) => `2026-${mes}-10T13:00:00Z`),
      },
    };
    ficha();
    expect(
      await screen.findByText(
        "Faltas em: 10/08/2026 às 10:00, 10/09/2026 às 10:00, 10/10/2026 às 10:00 e mais 2.",
      ),
    ).toBeTruthy();
  });

  it("liberar zera a conta; falha é dita e nada muda", async () => {
    banco.respostas = {
      [LER]: { ...GERENCIA, faltas: 3, barrada: true, horarios: [] },
      brizu_liberar_faltas: {
        ...GERENCIA,
        horarios: [],
        registro: [
          { acao: "liberou_faltas", quantos: null, em: "2027-06-27T02:00:00Z", quem: "Bia" },
        ],
      },
    };
    banco.erros = { brizu_liberar_faltas: { message: "fora do ar" } };
    ficha();
    const liberar = await screen.findByRole("button", { name: "Liberar esta pessoa" });
    fireEvent.click(liberar);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(/Faltou 3 vezes/)).toBeTruthy();
    banco.erros = {};
    fireEvent.click(liberar);
    expect(await screen.findByText(/Pessoa liberada/)).toBeTruthy();
    expect(screen.queryByText(/Faltou/)).toBeNull();
    expect(screen.getByText(/Bia liberou a pessoa das faltas/)).toBeTruthy();
  });

  it("nada aparece para quem não edita a ficha nem quando não há o que dizer", async () => {
    for (const resposta of [null, { ...GERENCIA, horarios: [] }]) {
      banco.chamadas = [];
      banco.respostas = { [LER]: resposta };
      const { container } = ficha();
      await waitFor(() => expect(banco.chamadas).toHaveLength(1));
      await Promise.resolve();
      expect(container.textContent).toBe("");
      cleanup();
    }
  });
});

describe("regra de faltas, em Proteção", () => {
  const REGRA = { ligada: false, limite: 2, pode_mudar: true, mudada_em: null };
  const tela = () => montar(<RegraDeFaltasCard shopId="s1" />);

  it("vem desligada com 2 faltas; a dona liga e muda o limite", async () => {
    banco.respostas = {
      brizu_regra_de_faltas: REGRA,
      brizu_mudar_regra_de_faltas: { ...REGRA, ligada: true },
    };
    tela();
    const chave = await screen.findByRole("switch");
    expect(chave.getAttribute("aria-checked")).toBe("false");
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("2");
    fireEvent.click(chave);
    await waitFor(() =>
      expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true"),
    );
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "4" } });
    await waitFor(() => expect(chamadas("brizu_mudar_regra_de_faltas")).toHaveLength(2));
    expect(chamadas("brizu_mudar_regra_de_faltas")).toEqual([
      { _shop_id: "s1", _ligada: true, _limite: 2 },
      { _shop_id: "s1", _ligada: true, _limite: 4 },
    ]);
  });

  it("a gerência lê e não muda", async () => {
    banco.respostas = { brizu_regra_de_faltas: { ...REGRA, pode_mudar: false } };
    tela();
    expect((await screen.findByRole("switch")).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("combobox").hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Só a dona e a sócia mudam esta regra.")).toBeTruthy();
  });

  it("falha ao gravar é dita e a chave não muda", async () => {
    banco.respostas = { brizu_regra_de_faltas: REGRA };
    banco.erros = { brizu_mudar_regra_de_faltas: { message: "fora do ar" } };
    tela();
    fireEvent.click(await screen.findByRole("switch"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
  });
});
