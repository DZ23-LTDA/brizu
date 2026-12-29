// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";

// Cancelar um pacote sem devolver (migração 20261124003583): quem vê o botão, o que a pessoa lê antes de confirmar,
// as recusas do banco e quem cancelou.

const mundo = vi.hoisted(() => ({
  papel: "owner" as string | undefined,
  rpcs: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  respostas: {} as Record<string, unknown>,
  sucesso: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: mundo.sucesso, error: vi.fn() } }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({
    contexts: [
      { kind: "admin", shopId: "outra", role: "owner" },
      { kind: "admin", shopId: "loja", role: mundo.papel },
    ],
  }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: Record<string, unknown>) => {
      mundo.rpcs.push({ nome, args });
      return Promise.resolve(mundo.respostas[nome]);
    },
  },
}));

const { CancelarOPacote, RegistroDoCancelamento } =
  await import("@/components/pacotes/cancelar-o-pacote");

const PACOTE = {
  id: "p1",
  nome: "Dez cortes",
  cliente: "Bia",
  pago: 10000,
  usadas: 3,
  total: 10,
};
const onDevolver = vi.fn();
const aoMudar = vi.fn();
const comCache = (filho: React.ReactNode, ramos: string[] = []) => (
  <RamosDaTelaProvider value={ramos}>
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {filho}
    </QueryClientProvider>
  </RamosDaTelaProvider>
);
const mostrar = (pago = 10000) =>
  render(
    comCache(
      <CancelarOPacote
        loja="loja"
        pacote={{ ...PACOTE, pago }}
        onDevolver={onDevolver}
        aoMudar={aoMudar}
      />,
    ),
  );
const abrir = () => fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
const confirmar = (motivo?: string) => {
  if (motivo !== undefined)
    fireEvent.change(screen.getByLabelText(/^Motivo/), { target: { value: motivo } });
  fireEvent.click(screen.getByRole("button", { name: "Cancelar pacote" }));
};

beforeEach(() => {
  mundo.papel = "owner";
  mundo.rpcs = [];
  mundo.respostas = { brizu_cancelar_pacote: { data: { ok: true }, error: null } };
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("quem vê o botão", () => {
  it.each(["admin", "manager", "reception"])(
    "%s, no pacote pago, lê quem cancela e não vê o botão",
    (papel) => {
      mundo.papel = papel;
      mostrar();
      expect(screen.queryByRole("button")).toBeNull();
      expect(screen.getByText("Só a dona ou a sócia cancela pacote pago.")).toBeTruthy();
    },
  );

  it.each(["owner", "admin", "manager"])("%s cancela o pacote sem valor", (papel) => {
    mundo.papel = papel;
    mostrar(0);
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeTruthy();
  });

  it("enquanto o papel não chega, a dona não lê que só a dona cancela", () => {
    mundo.papel = undefined;
    const { container } = mostrar();
    expect(container.textContent).toBe("");
  });

  it("a recepção não cancela o pacote sem valor", () => {
    mundo.papel = "reception";
    const { container } = mostrar(0);
    expect(container.textContent).toBe("");
  });
});

describe("antes de confirmar", () => {
  it("com valor recebido: quanto foi pago, o que se perde, que nada volta, e o caminho para devolver", () => {
    mostrar();
    abrir();
    const texto = screen.getByRole("alertdialog").textContent;
    expect(texto).toContain("“Dez cortes”, de Bia, será cancelado, e o cliente perde 7 de 10");
    expect(texto).toMatch(/Foram pagos R\$\s100,00, e nada será devolvido/);
    fireEvent.click(screen.getByRole("button", { name: "Devolver o valor" }));
    expect(onDevolver).toHaveBeenCalledOnce();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(mundo.rpcs).toEqual([]);
  });

  it("sem valor recebido, não fala em devolver", () => {
    mostrar(0);
    abrir();
    expect(screen.getByRole("alertdialog").textContent).not.toMatch(/devolv/i);
  });

  it("sem motivo não chama o banco", async () => {
    mostrar();
    abrir();
    confirmar("  a ");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Escreva o motivo, com pelo menos 3 letras.",
    );
    expect(mundo.rpcs).toEqual([]);
  });
});

describe("a resposta do banco", () => {
  it("cancelou: manda o motivo aparado, avisa e relê", async () => {
    mostrar();
    abrir();
    confirmar("  mudou de cidade ");
    await waitFor(() => expect(aoMudar).toHaveBeenCalledOnce());
    expect(mundo.rpcs).toEqual([
      {
        nome: "brizu_cancelar_pacote",
        args: { _client_package_id: "p1", _motivo: "mudou de cidade" },
      },
    ]);
    expect(mundo.sucesso).toHaveBeenCalledWith("Pacote cancelado. Nada foi devolvido.");
  });

  it.each([
    [{ data: { ok: false, code: "HORARIO_MARCADO", horarios: 1 }, error: null }, /Há horário/],
    [{ data: { ok: false, code: "JA_CANCELADO" }, error: null }, /já estava cancelado/],
    [{ data: { ok: false, code: "ESGOTADO" }, error: null }, /não há o que cancelar/],
    [{ data: { ok: false, code: "NOVO" }, error: null }, /Tente de novo/],
    [{ data: null, error: { code: "42501", message: "forbidden" } }, /Seu acesso não permite/],
    [
      { data: null, error: { code: "42501", message: "shop_is_read_only" } },
      /precisa ser regularizado/,
    ],
  ])("não cancelou: diz por quê e não avisa que deu certo", async (resposta, frase) => {
    mundo.respostas.brizu_cancelar_pacote = resposta;
    mostrar();
    abrir();
    confirmar("mudou de cidade");
    expect((await screen.findByRole("alert")).textContent).toMatch(frase);
    expect(mundo.sucesso).not.toHaveBeenCalled();
    expect(aoMudar).not.toHaveBeenCalled();
    // ao sair da janela, a lista relê: o pacote pode ter mudado por outra pessoa
    fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    expect(aoMudar).toHaveBeenCalledOnce();
  });
});

it("outra pessoa cancelou antes: ao fechar a recusa, o registro dela aparece", async () => {
  mundo.respostas.brizu_cancelamentos_dos_pacotes = { data: [], error: null };
  render(
    comCache(
      <>
        <CancelarOPacote loja="loja" pacote={PACOTE} onDevolver={onDevolver} aoMudar={aoMudar} />
        <RegistroDoCancelamento loja="loja" pacoteId="p1" fuso="America/Manaus" />
      </>,
    ),
  );
  await waitFor(() => expect(mundo.rpcs).toHaveLength(1));
  mundo.respostas = {
    brizu_cancelar_pacote: { data: { ok: false, code: "JA_CANCELADO" }, error: null },
    brizu_cancelamentos_dos_pacotes: {
      data: [
        {
          client_package_id: "p1",
          cancelado_em: "2026-12-29T03:30:00Z",
          cancelado_por: "Ana",
          motivo: "mudou de cidade",
        },
      ],
      error: null,
    },
  };
  abrir();
  confirmar("mudou de cidade");
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
  expect(await screen.findByText(/^Cancelado em 28\/12\/2026 por Ana/)).toBeTruthy();
});

describe("quem cancelou", () => {
  const registro = () =>
    render(comCache(<RegistroDoCancelamento loja="loja" pacoteId="p1" fuso="America/Manaus" />));
  const linha = {
    client_package_id: "p1",
    // 23:30 de 28/12 em Manaus
    cancelado_em: "2026-12-29T03:30:00Z",
    cancelado_por: "Ana" as string | null,
    motivo: "mudou de cidade" as string | null,
  };

  it("mostra o dia do estabelecimento, quem e por quê", async () => {
    mundo.respostas.brizu_cancelamentos_dos_pacotes = { data: [linha], error: null };
    registro();
    expect(
      await screen.findByText("Cancelado em 28/12/2026 por Ana, sem devolução: mudou de cidade"),
    ).toBeTruthy();
  });

  it("ficha apagada: o registro fica, sem o motivo", async () => {
    mundo.respostas.brizu_cancelamentos_dos_pacotes = {
      data: [{ ...linha, cancelado_por: null, motivo: null }],
      error: null,
    };
    registro();
    expect(await screen.findByText("Cancelado em 28/12/2026, sem devolução.")).toBeTruthy();
  });

  it("a recepção não pergunta ao banco", () => {
    mundo.papel = "reception";
    registro();
    expect(mundo.rpcs).toEqual([]);
  });

  it("falha na leitura deixa tentar de novo", async () => {
    mundo.respostas.brizu_cancelamentos_dos_pacotes = { data: null, error: { message: "rede" } };
    registro();
    expect(await screen.findByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  });
});
