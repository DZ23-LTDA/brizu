// 3411: passar para a ficha certa o horário marcado sem entrar na conta. A equipe confirma antes; o que não dá para
// mover aparece com o motivo; erro no meio não esconde o que já foi.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock("@/lib/aviso", () => ({ toast: mocks.toast }));

const { HorariosAConferir } = await import("@/components/admin/horarios-a-conferir");

const horario = (id: string, extra: Record<string, unknown> = {}) => ({
  horario: id,
  inicio: "2026-12-30T15:00:00Z",
  servico: "Corte",
  situacao: "confirmed",
  motivo: null,
  libera_em: null,
  ...extra,
});
let lista: unknown[];
let mover: () => unknown;

function tela() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <HorariosAConferir
        shopId="loja-a"
        fuso="America/Manaus"
        de={{ id: "pendente", nome: "Ana sem login" }}
        para={{ id: "titular", nome: "Ana Titular" }}
      />
    </QueryClientProvider>,
  );
}
const movidos = () =>
  mocks.rpc.mock.calls.filter(([n]) => n === "brizu_mover_horario_para_a_ficha").map(([, a]) => a);
const confirmar = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "É a mesma pessoa" }));
  fireEvent.click(await screen.findByRole("button", { name: "Passar" }));
};

beforeEach(() => {
  lista = [horario("h1")];
  mover = () => ({ data: null, error: null });
  mocks.toast.success.mockClear();
  mocks.toast.error.mockClear();
  mocks.rpc.mockReset().mockImplementation(async (nome: string) => {
    if (nome === "brizu_horarios_da_ficha_a_conferir") return { data: lista, error: null };
    return mover();
  });
});
afterEach(cleanup);

describe("horários a conferir", () => {
  it("mostra a hora da loja e só move depois de confirmar", async () => {
    tela();
    expect(await screen.findByText("30/12/2026 às 11:00")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "É a mesma pessoa" }));
    await screen.findByRole("alertdialog");
    expect(movidos()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Passar" }));
    await waitFor(() => expect(movidos()).toEqual([{ _appointment_id: "h1", _para: "titular" }]));
    await waitFor(() =>
      expect(mocks.toast.success).toHaveBeenCalledWith("Horário passado para Ana Titular."),
    );
  });

  it("o que não dá para mover aparece com o motivo e fica de fora", async () => {
    lista = [
      horario("h1", { motivo: "pagamento_aberto" }),
      horario("h2", { motivo: "pago_ha_pouco", libera_em: "2026-12-30T16:30:00Z" }),
      horario("h3"),
    ];
    tela();
    expect(await screen.findByText(/pagamento ainda está aberto/)).toBeTruthy();
    expect(screen.getByText(/a partir das 12:30/)).toBeTruthy();
    await confirmar();
    await waitFor(() => expect(movidos()).toEqual([{ _appointment_id: "h3", _para: "titular" }]));
  });

  it("nenhum pode ser movido: sem botão", async () => {
    lista = [horario("h1", { motivo: "usa_pacote" })];
    tela();
    await screen.findByText(/Usa um pacote/);
    expect(screen.queryByRole("button", { name: "É a mesma pessoa" })).toBeNull();
  });

  it("recusa do banco: mensagem em português e a lista é lida de novo", async () => {
    mover = () => ({ data: null, error: { message: "horario_nao_move_usa_pontos" } });
    tela();
    await confirmar();
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith(
        "Os pontos deste horário já foram usados, por isso ele fica nesta ficha.",
      ),
    );
    expect(mocks.toast.success).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        mocks.rpc.mock.calls.filter(([n]) => n === "brizu_horarios_da_ficha_a_conferir"),
      ).toHaveLength(2),
    );
  });

  it("erro desconhecido não mostra o texto do banco", async () => {
    mover = () => ({ data: null, error: { message: "relation x does not exist" } });
    tela();
    await confirmar();
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith(
        "Não foi possível passar o horário. Tente de novo.",
      ),
    );
  });

  it("falha ao carregar: avisa e deixa tentar de novo", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "x" } });
    tela();
    fireEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("30/12/2026 às 11:00")).toBeTruthy();
  });
});
