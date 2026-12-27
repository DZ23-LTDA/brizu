import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, expect, it, vi } from "vitest";

import { RAMO_IDS } from "@/lib/loja/ramos";

/* Item 1.191: a palavra do ramo na lista vazia, no comprovante e na troca de ramo com a tela aberta. */
const m = vi.hoisted(() => ({
  leituras: 0,
  rpc: vi.fn(),
  gravar: vi.fn(),
  antesDeResponder: null as Promise<void> | null,
}));
const LOJA = { id: "loja-1", name: "Prova", ramos: ["salao"] };

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: m.rpc,
    from: (tabela: string) => {
      const leitura = {
        select: () => leitura,
        eq: () => leitura,
        limit: () => leitura,
        maybeSingle: async () => {
          m.leituras++;
          if (tabela === "shops") await m.antesDeResponder;
          return { data: tabela === "shops" ? { ...LOJA } : { shop_id: LOJA.id }, error: null };
        },
        update: (dados: unknown) => ({ eq: async () => m.gravar(dados) }),
      };
      return leitura;
    },
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { BuscaDeCliente } = await import("@/components/agenda/busca-de-cliente");
const { ComprovanteDaEquipe } = await import("@/components/agenda/comprovante-da-equipe");
const { RamosEditor } = await import("@/components/shop/ramos-editor");
const { avisarRamosTrocados, useCurrentShop } = await import("@/hooks/use-current-shop");
const { RamosDaTelaProvider } = await import("@/hooks/use-texto-do-ramo");

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const palavra = (ramo: string) =>
  ramo === "academia"
    ? "aluno"
    : ramo === "clinica" || ramo === "podologia"
      ? "paciente"
      : "cliente";
const VAZIA = {
  termo: "",
  setTermo: () => {},
  clientes: [],
  buscando: false,
  erro: false,
  mais: false,
};
const Lista = () => (
  <BuscaDeCliente busca={VAZIA} escolhido={null} onEscolher={() => {}} onCadastrar={() => {}} />
);

beforeEach(() => {
  m.leituras = 0;
  m.rpc.mockReset();
  m.gravar.mockReset().mockResolvedValue({ error: null });
  m.antesDeResponder = null;
});

it.each(RAMO_IDS)("%s: lista vazia e comprovante", async (ramo) => {
  m.rpc.mockResolvedValue({
    data: {
      comprovantes: [
        {
          numero: "C0FFEE12",
          pago_em: "2026-12-20T12:00:00Z",
          valor_centavos: 8000,
          estornado_centavos: 0,
          estorno_em_andamento_centavos: 0,
          estado: "pago",
          metodo: "PIX",
          moeda: "BRL",
          tipo: "pagamento",
          estabelecimento: "Prova",
          horario: "2026-12-30T17:00:00Z",
          fuso: "America/Sao_Paulo",
        },
      ],
    },
    error: null,
  });
  render(
    <RamosDaTelaProvider value={[ramo]}>
      <Lista />
      <ComprovanteDaEquipe appointmentId="ag" />
    </RamosDaTelaProvider>,
  );
  const p = palavra(ramo);
  expect(screen.getByText(`Nenhum ${p} cadastrado.`)).toBeTruthy();
  expect(screen.getByRole("button", { name: `Cadastrar novo ${p}` })).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Comprovante" }));
  expect(await screen.findByText(`Imprima ou envie ao ${p}.`)).toBeTruthy();
});

function Painel() {
  const { shop } = useCurrentShop("dona", LOJA.id);
  if (!shop) return null;
  return (
    <RamosDaTelaProvider value={shop.ramos}>
      <Lista />
      <RamosEditor shopId={shop.id} ramosAtuais={shop.ramos} />
    </RamosDaTelaProvider>
  );
}

const trocarParaClinica = () => {
  const caixa = (id: string) => document.querySelector(`input[name="ramo"][value="${id}"]`)!;
  fireEvent.click(caixa("salao"));
  fireEvent.click(caixa("clinica"));
  fireEvent.click(screen.getByRole("button", { name: "Salvar ramos" }));
};

it("trocar o ramo em Ajustes grava e muda a palavra na hora, sem ler nada de novo", async () => {
  render(<Painel />);
  expect(await screen.findByText("Nenhum cliente cadastrado.")).toBeTruthy();
  const antes = m.leituras;
  trocarParaClinica();
  await waitFor(() => expect(screen.getByText("Nenhum paciente cadastrado.")).toBeTruthy());
  expect(m.gravar).toHaveBeenCalledWith({ ramos: ["clinica"] });
  expect(m.leituras).toBe(antes);
});

it("se a gravação falha, a palavra continua a do ramo gravado", async () => {
  m.gravar.mockResolvedValue({ error: { message: "recusado" } });
  render(<Painel />);
  await screen.findByText("Nenhum cliente cadastrado.");
  trocarParaClinica();
  // o aviso de erro só sai depois da recusa
  await waitFor(() => expect(toast.error).toHaveBeenCalled());
  expect(m.gravar).toHaveBeenCalledTimes(1);
  await screen.findByRole("button", { name: "Salvar ramos" });
  expect(screen.getByText("Nenhum cliente cadastrado.")).toBeTruthy();
});

it("uma leitura que já vinha a caminho não devolve o ramo antigo", async () => {
  let responder = () => {};
  m.antesDeResponder = new Promise<void>((r) => (responder = r));
  render(<Painel />);
  await waitFor(() => expect(m.leituras).toBe(2));
  act(() => avisarRamosTrocados(LOJA.id, ["clinica"]));
  responder();
  expect(await screen.findByText("Nenhum paciente cadastrado.")).toBeTruthy();
});
