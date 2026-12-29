import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// "Atender agora": quem chegou sem hora, na agenda do próprio profissional. As regras são do banco
// (tests/sql/profissional-no-celular.sql); aqui, o que a tela manda e o que ela mostra.
const mocks = vi.hoisted(() => ({
  atender: vi.fn(),
  atendidos: vi.fn(),
  servicos: { data: [] as unknown[] | null, error: null as unknown },
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/agenda-v2.functions", () => ({ atenderAgora: mocks.atender }));
vi.mock("@/lib/clientes/clientes-atendidos", async (original) => ({
  ...(await original<typeof import("@/lib/clientes/clientes-atendidos")>()),
  clientesAtendidos: mocks.atendidos,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        order: () => Promise.resolve(mocks.servicos),
      };
      return q;
    },
  },
}));

const { AtenderAgora } = await import("@/components/agenda/atender-agora");

const aviso = vi.fn();
async function abrir() {
  render(<AtenderAgora shopId="loja-a" professionalId="pro-a" onAtendido={aviso} />);
  fireEvent.click(screen.getByRole("button", { name: "Atender agora" }));
  await screen.findByRole("option", { name: "Consulta" });
}
const escrever = (nome: string) =>
  fireEvent.change(screen.getByLabelText("Nome do cliente"), { target: { value: nome } });
const confirmar = () => fireEvent.click(screen.getByRole("button", { name: "Atender agora" }));

beforeEach(() => {
  mocks.servicos = { data: [{ id: "s1", name: "Consulta" }], error: null };
  mocks.atendidos.mockResolvedValue([{ id: "c1", name: "Ana", phone: null }]);
  mocks.atender.mockResolvedValue({ ok: true });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Atender agora", () => {
  it("com um serviço só, o nome basta, e vai sem ficha", async () => {
    await abrir();
    escrever("Chegou Agora");
    confirmar();
    await waitFor(() => expect(aviso).toHaveBeenCalledTimes(1));
    expect(mocks.atender).toHaveBeenCalledExactlyOnceWith({
      data: { professionalId: "pro-a", serviceId: "s1", nome: "Chegou Agora" },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("quem ele já atendeu, escolhido da lista, vai pela ficha", async () => {
    await abrir();
    escrever("an");
    fireEvent.click(await screen.findByRole("button", { name: "Ana" }));
    confirmar();
    await waitFor(() => expect(mocks.atender).toHaveBeenCalledTimes(1));
    expect(mocks.atender.mock.calls[0]![0].data).toEqual({
      professionalId: "pro-a",
      serviceId: "s1",
      clientId: "c1",
    });
  });

  it("o campo do nome avisa para não escrever telefone nem dado de saúde", async () => {
    await abrir();
    const campo = screen.getByLabelText("Nome do cliente");
    const aviso = document.getElementById(campo.getAttribute("aria-describedby")!);
    expect(aviso?.textContent).toBe("Só o nome. Não escreva telefone nem informação de saúde.");
  });

  it("sem nome não chama o banco", async () => {
    await abrir();
    confirmar();
    expect(screen.getByRole("alert").textContent).toContain("nome do cliente");
    expect(mocks.atender).not.toHaveBeenCalled();
  });

  it("a recusa do banco aparece, e o diálogo fica", async () => {
    mocks.atender.mockRejectedValue(new Error("Há 10 minutos livres até o próximo horário."));
    await abrir();
    escrever("Chegou");
    confirmar();
    expect((await screen.findByRole("alert")).textContent).toContain("10 minutos livres");
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(aviso).not.toHaveBeenCalled();
  });
});

const PESSOAS = [
  ["barbearia", "cliente"],
  ["clinica", "paciente"],
  ["academia", "aluno"],
] as const;
it.each(PESSOAS)("o nome e a falta dele usam a palavra do ramo (%s)", async (ramo, pessoa) => {
  render(
    <RamosDaTelaProvider value={[ramo]}>
      <AtenderAgora shopId="loja-a" professionalId="pro-a" onAtendido={aviso} />
    </RamosDaTelaProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Atender agora" }));
  await screen.findByRole("option", { name: "Consulta" });
  expect(screen.getByLabelText(`Nome do ${pessoa}`)).toBeTruthy();
  confirmar();
  expect(await screen.findByText(`Digite o nome do ${pessoa}.`)).toBeTruthy();
  expect(mocks.atender).not.toHaveBeenCalled();
});
