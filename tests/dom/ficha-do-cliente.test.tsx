import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  lerFicha: vi.fn(),
  salvarFicha: vi.fn(),
  lerHistorico: vi.fn(),
  lerSaude: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

// tem prova própria em bloqueio-do-numero.test.tsx
vi.mock("@/components/admin/bloqueio-do-numero", () => ({ BloqueioDoNumero: () => null }));
vi.mock("@/components/admin/marcacao-da-ficha", () => ({ FaltasEHorariosDoNumero: () => null }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { marca: "banco" } }));
// ninguém a confirmar nesta ficha (3497)
vi.mock("@/lib/clientes/titular-da-ficha", async (original) => ({
  ...(await original<typeof import("@/lib/clientes/titular-da-ficha")>()),
  titularDaFicha: () => Promise.resolve(null),
  numeroDaFicha: () => Promise.resolve(null),
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/lib/clientes/ficha-saude-rpc", () => ({
  lerFichaDeSaude: mocks.lerSaude,
  gravarFichaDeSaude: vi.fn(),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useBlocker: () => ({ status: "idle" }),
}));
vi.mock("@/components/lgpd/pedido-no-balcao", () => ({
  PedidoNoBalcao: ({ fichaId }: { fichaId: string }) => <p>pedido da ficha {fichaId}</p>,
}));
vi.mock("@/lib/clientes/ficha-do-cliente", async (original) => ({
  ...(await original<typeof import("@/lib/clientes/ficha-do-cliente")>()),
  lerFicha: mocks.lerFicha,
  salvarFicha: mocks.salvarFicha,
  lerHistorico: mocks.lerHistorico,
}));

const {
  AVISO_FICHA_ESPERA_INTERNET,
  AVISO_FICHA_SEM_INTERNET,
  avisoContatoNaoLido,
  FichaDoClienteDialog,
} = await import("@/components/admin/ficha-do-cliente-dialog");
// o teste roda no ramo barbearia (doRamo = identidade para "cliente"): o texto é o mesmo do componente
const AVISO_CONTATO_NAO_LIDO = avisoContatoNaoLido((s) => s);
const { ANO_NAO_INFORMADO, ERRO_SEM_PERMISSAO_NA_FICHA } =
  await import("@/lib/clientes/ficha-do-cliente");

const FICHA = {
  id: "f1",
  name: "Ana Lima",
  phone: "61999990000",
  email: "ana@exemplo.com",
  birthday: `${ANO_NAO_INFORMADO}-03-05`,
  notes: "Prefere horário cedo",
  temConta: false,
  contatoNaoLido: false,
  versao: "2026-12-24T12:00:00.123456+00:00",
};

function montar(fichaId: string | null = "f1", fuso = "America/Sao_Paulo", gerencia = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidar = vi.spyOn(qc, "invalidateQueries");
  const onOpenChange = vi.fn();
  const r = render(
    <QueryClientProvider client={qc}>
      <FichaDoClienteDialog
        fuso={fuso}
        shopId="loja-a"
        fichaId={fichaId}
        gerencia={gerencia}
        onOpenChange={onOpenChange}
      />
    </QueryClientProvider>,
  );
  return { ...r, qc, onOpenChange, invalidar };
}

function conexao(ligada: boolean) {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => ligada });
  window.dispatchEvent(new Event(ligada ? "online" : "offline"));
  // o react-query só ouve o evento com alguma consulta montada: aqui vale sempre
  onlineManager.setOnline(ligada);
}

beforeEach(() => {
  mocks.lerFicha.mockReset().mockResolvedValue(FICHA);
  mocks.salvarFicha.mockReset().mockResolvedValue(undefined);
  mocks.lerHistorico.mockReset().mockResolvedValue({ atendimentos: [], proximo: null });
  mocks.toast.success.mockReset();
  conexao(true);
});
afterEach(() => {
  cleanup();
  conexao(true);
});

describe("ficha do cliente (equipe)", () => {
  it("só a gestão vê o pedido para apagar os dados", async () => {
    montar();
    await screen.findByDisplayValue("Ana Lima");
    expect(screen.queryByText("pedido da ficha f1")).toBeNull();
    cleanup();
    montar("f1", "America/Sao_Paulo", true);
    expect(await screen.findByText("pedido da ficha f1")).toBeTruthy();
  });

  it("fechada não lê nada", () => {
    montar(null);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.lerFicha).not.toHaveBeenCalled();
    expect(mocks.lerHistorico).not.toHaveBeenCalled();
  });

  it("mostra o carregando e depois a ficha da loja, com o ano não informado em branco", async () => {
    let soltar: (v: typeof FICHA) => void = () => {};
    mocks.lerFicha.mockReturnValue(new Promise((r) => (soltar = r)));
    montar();
    expect(screen.getByRole("status", { name: "Carregando a ficha" })).toBeTruthy();
    soltar(FICHA);
    expect(await screen.findByLabelText("Nome")).toHaveProperty("value", "Ana Lima");
    expect(mocks.lerFicha).toHaveBeenCalledWith({ marca: "banco" }, "loja-a", "f1");
    expect(screen.getByLabelText("Dia")).toHaveProperty("value", "5");
    expect(screen.getByLabelText("Mês")).toHaveProperty("value", "3");
    expect(screen.getByLabelText("Ano (opcional)")).toHaveProperty("value", "");
    expect(screen.getByLabelText("Observações")).toHaveProperty("value", FICHA.notes);
  });

  it("observações: orienta a não anotar saúde e não sugere alergia no exemplo", async () => {
    montar();
    const campo = await screen.findByLabelText("Observações");
    const ajuda = document.getElementById(campo.getAttribute("aria-describedby") ?? "");
    expect(ajuda?.textContent).toContain("Não anote alergia nem condição de saúde aqui.");
    expect(ajuda?.textContent).toContain("o cliente pode pedir acesso aos dados dele");
    expect(campo.getAttribute("placeholder")).not.toMatch(/alergi/i);
  });

  it("ATAQUE: na aba do suporte a observação não aparece", async () => {
    window.sessionStorage.setItem("brizu-suporte", "1");
    try {
      montar();
      await screen.findByLabelText("Nome");
      expect(screen.getByText("Observação oculta para o suporte.")).toBeTruthy();
      expect(screen.queryByLabelText("Observações")).toBeNull();
      expect(document.body.innerHTML).not.toContain(FICHA.notes);
    } finally {
      window.sessionStorage.clear();
    }
  });

  it("o telefone é só leitura e explica onde se troca", async () => {
    montar();
    const telefone = (await screen.findByLabelText("Telefone")) as HTMLInputElement;
    expect(telefone.readOnly).toBe(true);
    expect(screen.getByText(/O telefone não muda por aqui/)).toBeTruthy();
  });

  it("ficha com conta: o e-mail fica só leitura, com o motivo", async () => {
    mocks.lerFicha.mockResolvedValue({ ...FICHA, temConta: true });
    montar();
    const email = (await screen.findByLabelText("E-mail")) as HTMLInputElement;
    expect(email.readOnly).toBe(true);
    expect(screen.getByText(/Este cliente tem conta no Brizu/)).toBeTruthy();
  });

  it("ficha sem conta: o e-mail é editável e não há aviso de conta", async () => {
    montar();
    const email = (await screen.findByLabelText("E-mail")) as HTMLInputElement;
    expect(email.readOnly).toBe(false);
    expect(screen.queryByText(/Este cliente tem conta no Brizu/)).toBeNull();
  });

  it("falha ao ler: avisa e tenta de novo", async () => {
    mocks.lerFicha.mockRejectedValueOnce(new Error("falhou"));
    montar();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Não deu para carregar a ficha.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByLabelText("Nome")).toHaveProperty("value", "Ana Lima");
  });

  it("ficha que a pessoa não enxerga (nula) não abre formulário", async () => {
    mocks.lerFicha.mockResolvedValue(null);
    montar();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Não deu para carregar a ficha.",
    );
    expect(screen.queryByLabelText("Nome")).toBeNull();
  });

  it("valida antes de gravar: mostra os erros nos campos e não chama o banco", async () => {
    montar();
    fireEvent.change(await screen.findByLabelText("Nome"), { target: { value: "  " } });
    fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "ana@" } });
    fireEvent.change(screen.getByLabelText("Dia"), { target: { value: "31" } });
    fireEvent.change(screen.getByLabelText("Mês"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText("Informe o nome.")).toBeTruthy();
    expect(screen.getByText("E-mail inválido.")).toBeTruthy();
    expect(screen.getByText("Essa data não existe.")).toBeTruthy();
    expect(screen.getByLabelText("Nome").getAttribute("aria-invalid")).toBe("true");
    expect(mocks.salvarFicha).not.toHaveBeenCalled();
  });

  it("o dia e o ano só aceitam números", async () => {
    montar();
    const dia = (await screen.findByLabelText("Dia")) as HTMLInputElement;
    fireEvent.change(dia, { target: { value: "1a" } });
    expect(dia.value).toBe("1");
  });

  it("grava, avisa, recarrega a lista de clientes e fecha", async () => {
    const { onOpenChange, invalidar } = montar();
    fireEvent.change(await screen.findByLabelText("Observações"), {
      target: { value: "Prefere atendimento de manhã" },
    });
    fireEvent.change(screen.getByLabelText("Ano (opcional)"), { target: { value: "1990" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(mocks.salvarFicha).toHaveBeenCalledTimes(1));
    expect(mocks.salvarFicha).toHaveBeenCalledWith({ marca: "banco" }, FICHA, {
      name: "Ana Lima",
      email: "ana@exemplo.com",
      birthday: "1990-03-05",
      notes: "Prefere atendimento de manhã",
    });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(mocks.toast.success).toHaveBeenCalledWith("Ficha salva.");
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["clientes", "loja-a"] });
  });

  it("contato NÃO lido (função/teto falhou): avisa, oferece reler e NÃO grava (não apaga e-mail/aniversário)", async () => {
    // lote6: a leitura de contato falhou; phone/email/birthday vêm vazios por não terem sido lidos.
    // Gravar escreveria esse vazio por cima do e-mail e do aniversário do cliente — a tela tem de barrar.
    mocks.lerFicha.mockResolvedValue({
      ...FICHA,
      phone: "",
      email: null,
      birthday: null,
      contatoNaoLido: true,
    });
    montar();
    expect(await screen.findByText(AVISO_CONTATO_NAO_LIDO)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
    // tentar salvar não chama o banco: o contato em branco não vai por cima do que o cliente tem.
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    // espera DE VERDADE (não um microtick): se a guarda não existisse, salvarFicha (assíncrono) teria
    // sido chamado neste intervalo — então este teste falha se alguém remover a guarda do salvar().
    await new Promise((r) => setTimeout(r, 60));
    expect(mocks.salvarFicha).not.toHaveBeenCalled();
    // e o aviso continua na tela (a pessoa vê por que não salvou)
    expect(screen.getAllByText(AVISO_CONTATO_NAO_LIDO).length).toBeGreaterThanOrEqual(1);
  });

  it("releitura em segundo plano não troca a versão que a gravação confere", async () => {
    const { qc } = montar();
    fireEvent.change(await screen.findByLabelText("Observações"), { target: { value: "minha" } });
    mocks.lerFicha.mockResolvedValue({ ...FICHA, notes: "da colega", versao: "depois" });
    await qc.refetchQueries({ queryKey: ["ficha-do-cliente", "loja-a", "f1"] });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(mocks.salvarFicha).toHaveBeenCalledTimes(1));
    expect(mocks.salvarFicha.mock.calls[0]?.[1]).toMatchObject({ versao: FICHA.versao });
  });

  it("sem permissão: o aviso fica no diálogo e o que foi escrito continua", async () => {
    mocks.salvarFicha.mockRejectedValue(new Error(ERRO_SEM_PERMISSAO_NA_FICHA));
    const { onOpenChange } = montar();
    fireEvent.change(await screen.findByLabelText("Observações"), { target: { value: "nova" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText(ERRO_SEM_PERMISSAO_NA_FICHA)).toBeTruthy();
    expect(screen.getByLabelText("Observações")).toHaveProperty("value", "nova");
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("recusa do banco (42501) vira frase em português, nunca o texto técnico", async () => {
    mocks.salvarFicha.mockRejectedValue({
      code: "42501",
      message: 'new row violates row-level security policy for table "clients"',
    });
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Salvar" }));
    const aviso = await screen.findByText(/permissão/);
    expect(aviso.textContent).not.toMatch(/row-level|policy/);
  });

  it("sem internet: avisa, não chama o banco e mantém o texto", async () => {
    montar();
    await screen.findByLabelText("Nome");
    conexao(false);
    expect(await screen.findByRole("status")).toHaveProperty(
      "textContent",
      AVISO_FICHA_SEM_INTERNET,
    );
    fireEvent.change(screen.getByLabelText("Observações"), { target: { value: "anotado" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect((await screen.findByRole("alert")).textContent).toBe(AVISO_FICHA_SEM_INTERNET);
    expect(mocks.salvarFicha).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Observações")).toHaveProperty("value", "anotado");
  });

  it("aberta sem internet: diz que espera a conexão, em vez de girar sem fim", async () => {
    conexao(false);
    montar();
    expect((await screen.findByRole("status")).textContent).toBe(AVISO_FICHA_ESPERA_INTERNET);
    expect(screen.queryByRole("status", { name: "Carregando a ficha" })).toBeNull();
    conexao(true);
    expect(await screen.findByLabelText("Nome")).toHaveProperty("value", "Ana Lima");
  });

  it("queda de rede no meio da gravação mostra o mesmo aviso", async () => {
    mocks.salvarFicha.mockRejectedValue(new TypeError("Failed to fetch"));
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Salvar" }));
    expect((await screen.findByRole("alert")).textContent).toBe(AVISO_FICHA_SEM_INTERNET);
  });

  it("enquanto grava, não grava duas vezes nem fecha", async () => {
    let soltar: () => void = () => {};
    mocks.salvarFicha.mockReturnValue(new Promise<void>((r) => (soltar = r)));
    const { onOpenChange } = montar();
    const salvar = await screen.findByRole("button", { name: "Salvar" });
    fireEvent.click(salvar);
    await waitFor(() => expect((salvar as HTMLButtonElement).disabled).toBe(true));
    fireEvent.click(salvar);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(mocks.salvarFicha).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
    soltar();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});

describe("histórico na ficha", () => {
  async function abrirHistorico(fuso?: string) {
    montar("f1", fuso);
    await screen.findByLabelText("Nome");
    await userEvent.click(screen.getByRole("tab", { name: "Histórico" }));
  }
  const atendimento = (id: string, status = "completed") => ({
    id,
    starts_at: "2026-03-10T17:30:00Z",
    status,
    checked_in_at: null,
    servico: "Design de sobrancelha",
    profissional: "Bia",
  });

  it("vazio: diz que não há atendimento", async () => {
    await abrirHistorico();
    expect(await screen.findByText("Nenhum atendimento ainda.")).toBeTruthy();
  });

  it("lista serviço, situação, data no relógio da loja e profissional", async () => {
    mocks.lerHistorico.mockResolvedValue({ atendimentos: [atendimento("a1")], proximo: null });
    await abrirHistorico();
    expect(await screen.findByText("Design de sobrancelha")).toBeTruthy();
    expect(screen.getByText("Finalizado")).toBeTruthy();
    expect(screen.getByText("10/03/2026 às 14:30, com Bia")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ver mais" })).toBeNull();
  });

  it("loja de Manaus: a hora do atendimento é a de lá", async () => {
    mocks.lerHistorico.mockResolvedValue({ atendimentos: [atendimento("a1")], proximo: null });
    await abrirHistorico("America/Manaus");
    expect(await screen.findByText("10/03/2026 às 13:30, com Bia")).toBeTruthy();
  });

  it("'Ver mais' pede a página seguinte pela posição", async () => {
    mocks.lerHistorico
      .mockResolvedValueOnce({ atendimentos: [atendimento("a1")], proximo: 20 })
      .mockResolvedValueOnce({ atendimentos: [atendimento("a2", "no_show")], proximo: null });
    await abrirHistorico();
    await userEvent.click(await screen.findByRole("button", { name: "Ver mais" }));
    expect(await screen.findByText("Faltou")).toBeTruthy();
    expect(mocks.lerHistorico).toHaveBeenLastCalledWith({ marca: "banco" }, "loja-a", "f1", 20);
    expect(screen.queryByRole("button", { name: "Ver mais" })).toBeNull();
  });

  it("falha ao ler: avisa e tenta de novo, sem dizer que não há atendimento", async () => {
    mocks.lerHistorico.mockRejectedValueOnce(new Error("falhou"));
    await abrirHistorico();
    expect(await screen.findByText("Não deu para carregar o histórico.")).toBeTruthy();
    expect(screen.queryByText("Nenhum atendimento ainda.")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Nenhum atendimento ainda.")).toBeTruthy();
  });
});

describe("aba Saúde dentro da ficha", () => {
  // cada leitura da ficha de saúde fica registrada no banco: abrir o cliente não pode contar como leitura
  it("só lê a ficha de saúde quando a aba é aberta", async () => {
    mocks.lerSaude.mockResolvedValue({ tipo: "so_sinal", temAlerta: false });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <FichaDoClienteDialog
          fuso="America/Sao_Paulo"
          shopId="loja-a"
          ramos={["barbearia"]}
          fichaId="f1"
          onOpenChange={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const aba = await screen.findByRole("tab", { name: "Saúde" });
    await screen.findByDisplayValue("Ana Lima");
    expect(mocks.lerSaude).not.toHaveBeenCalled();
    await userEvent.click(aba);
    expect(await screen.findByText("Nenhum alerta de saúde.")).toBeTruthy();
    expect(mocks.lerSaude).toHaveBeenCalledWith("f1");
  });
});
