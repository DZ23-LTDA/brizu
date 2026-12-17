import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// R111 — cartão "Passkeys" (perfil do cliente, da profissional e configurações
// da dona): carregando, erro com "Tentar de novo", vazio, lista com nome,
// criação e último uso, remoção com confirmação (aviso da última passkey, sem
// bloquear), cadastro com nome, login antigo, sem suporte e sem e-mail.

const m = vi.hoisted(() => ({
  listar: vi.fn(),
  remover: vi.fn(),
  registrar: vi.fn(),
  pedirCodigo: vi.fn(),
  navegar: vi.fn(),
  signOut: vi.fn(async () => ({ error: null })),
  suporte: true,
  usuario: { id: "user-1", email: "joana.silva@gmail.com" } as null | {
    id: string;
    email?: string;
  },
  sucesso: vi.fn(),
  erro: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => m.navegar,
  useLocation: () => ({ pathname: "/app/perfil" }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/conta/passkeys.functions", () => ({
  listMyPasskeys: () => m.listar(),
  deleteMyPasskey: (a: unknown) => m.remover(a),
  pedirCodigoDaPasskey: () => m.pedirCodigo(),
}));
vi.mock("@/hooks/use-passkey", () => ({
  usePasskey: () => ({ register: m.registrar }),
  usePasskeySupport: () => ({ supported: m.suporte, platform: m.suporte }),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: m.usuario }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: { signOut: m.signOut } } }));
vi.mock("sonner", () => ({ toast: { success: m.sucesso, error: m.erro } }));

import { CartaoPasskeys } from "@/components/conta/cartao-passkeys";

const DUAS = [
  {
    id: "pk-1",
    nome: "iPhone da Joana",
    criadaEm: "2026-12-01T13:00:00Z",
    ultimoUsoEm: "2026-12-10T11:30:00Z",
  },
  { id: "pk-2", nome: null, criadaEm: "2026-12-05T13:00:00Z", ultimoUsoEm: null },
];

beforeEach(() => {
  m.listar.mockReset().mockResolvedValue(DUAS);
  m.remover.mockReset();
  m.registrar.mockReset();
  m.pedirCodigo.mockReset().mockResolvedValue({ resultado: "enviado" });
  m.navegar.mockReset();
  m.signOut.mockClear();
  m.sucesso.mockReset();
  m.erro.mockReset();
  m.suporte = true;
  m.usuario = { id: "user-1", email: "joana.silva@gmail.com" };
});
afterEach(() => cleanup());

describe("cartão de passkeys — estados", () => {
  it("carregando e depois a lista com nome, criação e último uso", async () => {
    let resolver: (v: unknown) => void = () => {};
    m.listar.mockReturnValue(new Promise((r) => (resolver = r)));
    render(<CartaoPasskeys />);
    expect(screen.getByRole("status")).toHaveTextContent("Carregando suas passkeys");
    await act(async () => resolver(DUAS));
    const lista = screen.getByRole("list", { name: "Suas passkeys" });
    const itens = within(lista).getAllByRole("listitem");
    expect(itens).toHaveLength(2);
    expect(itens[0]).toHaveTextContent("iPhone da Joana");
    expect(itens[0]).toHaveTextContent(/Criada em .*2026/);
    expect(itens[0]).toHaveTextContent(/Último uso em .*2026/);
    expect(itens[1]).toHaveTextContent("Aparelho sem nome");
    expect(itens[1]).toHaveTextContent("Nunca usada");
  });

  it("erro do servidor mostra o erro (não 'vazio') e 'Tentar de novo' recarrega", async () => {
    m.listar.mockRejectedValueOnce(
      new Error("Não conseguimos carregar suas passkeys. Tente de novo."),
    );
    render(<CartaoPasskeys />);
    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Não conseguimos carregar suas passkeys");
    expect(screen.queryByText("Você ainda não tem nenhuma passkey.")).toBeNull();
    fireEvent.click(within(alerta).getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("iPhone da Joana")).toBeInTheDocument();
    expect(m.listar).toHaveBeenCalledTimes(2);
  });

  it("vazio explica e oferece o cadastro", async () => {
    m.listar.mockResolvedValue([]);
    render(<CartaoPasskeys />);
    expect(await screen.findByText("Você ainda não tem nenhuma passkey.")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Adicionar passkey neste aparelho" }),
    ).toBeInTheDocument();
  });

  it("navegador sem suporte: lista e remoção seguem, o cadastro explica por quê", async () => {
    m.suporte = false;
    render(<CartaoPasskeys />);
    await screen.findByText("iPhone da Joana");
    expect(screen.queryByRole("button", { name: /Adicionar passkey/ })).toBeNull();
    expect(screen.getByText(/Este navegador não permite cadastrar passkey/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Remover a passkey/ })).toHaveLength(2);
  });

  it("conta sem e-mail: não oferece o cadastro e diz o motivo", async () => {
    m.usuario = { id: "user-1" };
    render(<CartaoPasskeys />);
    await screen.findByText("iPhone da Joana");
    expect(screen.queryByRole("button", { name: /Adicionar passkey/ })).toBeNull();
    expect(screen.getByText(/sua conta precisa de um e-mail/)).toBeInTheDocument();
  });
});

describe("cartão de passkeys — remover", () => {
  it("pede confirmação; Cancelar não remove", async () => {
    render(<CartaoPasskeys />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Remover a passkey iPhone da Joana" }),
    );
    const dialogo = await screen.findByRole("alertdialog");
    expect(dialogo).toHaveTextContent("Remover a passkey iPhone da Joana?");
    expect(dialogo).toHaveTextContent("este aparelho não entra mais");
    fireEvent.click(within(dialogo).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(m.remover).not.toHaveBeenCalled();
  });

  it("confirmar remove só a escolhida e recarrega a lista", async () => {
    m.remover.mockResolvedValue({ resultado: "removida", restantes: 1 });
    render(<CartaoPasskeys />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Remover a passkey iPhone da Joana" }),
    );
    m.listar.mockResolvedValue([DUAS[1]]);
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remover" }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(m.remover).toHaveBeenCalledWith({ data: { id: "pk-1" } });
    expect(m.sucesso).toHaveBeenCalledWith("Passkey removida.");
    await waitFor(() => expect(screen.queryByText("iPhone da Joana")).toBeNull());
  });

  it("a última passkey avisa como entrar depois (e-mail mascarado) e ainda deixa remover", async () => {
    m.listar.mockResolvedValue([DUAS[0]]);
    m.remover.mockResolvedValue({ resultado: "removida", restantes: 0 });
    render(<CartaoPasskeys />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Remover a passkey iPhone da Joana" }),
    );
    const dialogo = await screen.findByRole("alertdialog");
    expect(dialogo).toHaveTextContent("Esta é sua última passkey");
    expect(dialogo).toHaveTextContent("jo***@gmail.com");
    expect(dialogo).not.toHaveTextContent("joana.silva");
    fireEvent.click(within(dialogo).getByRole("button", { name: "Remover" }));
    await waitFor(() => expect(m.remover).toHaveBeenCalled());
  });

  it("erro do servidor: avisa e mantém o diálogo para tentar de novo", async () => {
    m.remover.mockResolvedValue({
      resultado: "erro",
      mensagem: "Muitas tentativas. Aguarde um pouco.",
    });
    render(<CartaoPasskeys />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Remover a passkey iPhone da Joana" }),
    );
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remover" }),
    );
    await waitFor(() =>
      expect(m.erro).toHaveBeenCalledWith("Muitas tentativas. Aguarde um pouco."),
    );
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });

  it("login antigo na remoção: pede para entrar de novo e volta para esta tela", async () => {
    m.remover.mockResolvedValue({ resultado: "reautenticar" });
    render(<CartaoPasskeys />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Remover a passkey iPhone da Joana" }),
    );
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remover" }),
    );
    const dialogo = await screen.findByRole("alertdialog");
    await within(dialogo).findByText("Confirme que é você");
    fireEvent.click(within(dialogo).getByRole("button", { name: "Entrar de novo" }));
    await waitFor(() =>
      expect(m.navegar).toHaveBeenCalledWith({ to: "/login", search: { redirect: "/app/perfil" } }),
    );
    expect(m.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("já removida em outro aparelho: avisa e recarrega", async () => {
    m.remover.mockResolvedValue({ resultado: "nao_encontrada" });
    render(<CartaoPasskeys />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Remover a passkey iPhone da Joana" }),
    );
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remover" }),
    );
    await waitFor(() =>
      expect(m.sucesso).toHaveBeenCalledWith("Essa passkey já tinha sido removida."),
    );
    expect(m.listar).toHaveBeenCalledTimes(2);
  });
});

describe("cartão de passkeys — cadastrar (nome, código do e-mail, aparelho)", () => {
  async function abrir() {
    render(<CartaoPasskeys />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Adicionar passkey neste aparelho" }),
    );
    return screen.findByRole("dialog");
  }
  async function ateOCodigo(nome = "Notebook do trabalho") {
    const dialogo = await abrir();
    fireEvent.change(within(dialogo).getByLabelText("Nome do aparelho"), {
      target: { value: nome },
    });
    fireEvent.click(within(dialogo).getByRole("button", { name: "Enviar código" }));
    const campo = await within(dialogo).findByLabelText("Código do e-mail");
    return { dialogo, campo };
  }

  it("sugere um nome, manda o código e cadastra com o nome e o código digitados", async () => {
    m.registrar.mockResolvedValue({ resultado: "ok" });
    const dialogo = await abrir();
    const nome = within(dialogo).getByLabelText("Nome do aparelho") as HTMLInputElement;
    expect(nome.value).not.toBe("");
    fireEvent.change(nome, { target: { value: "Notebook do trabalho" } });
    fireEvent.click(within(dialogo).getByRole("button", { name: "Enviar código" }));
    const campo = await within(dialogo).findByLabelText("Código do e-mail");
    expect(m.pedirCodigo).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(campo).toHaveFocus());
    expect(screen.getByRole("dialog")).toHaveTextContent("jo***@gmail.com");
    expect(campo).toHaveAttribute("autocomplete", "one-time-code");
    fireEvent.change(campo, { target: { value: "482 913" } });
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar passkey" }));
    await waitFor(() => expect(m.registrar).toHaveBeenCalledWith("Notebook do trabalho", "482913"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(m.sucesso).toHaveBeenCalledWith("Passkey cadastrada neste aparelho.");
    expect(m.listar).toHaveBeenCalledTimes(2);
  });

  it("nome vazio: mensagem no campo, nenhum código é pedido", async () => {
    const dialogo = await abrir();
    fireEvent.change(within(dialogo).getByLabelText("Nome do aparelho"), {
      target: { value: "   " },
    });
    fireEvent.click(within(dialogo).getByRole("button", { name: "Enviar código" }));
    expect(await within(dialogo).findByRole("alert")).toHaveTextContent("Dê um nome");
    expect(within(dialogo).getByLabelText("Nome do aparelho")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(m.pedirCodigo).not.toHaveBeenCalled();
  });

  it("sem envio de e-mail: cadastro indisponível, com o motivo, e não passa para o código", async () => {
    m.pedirCodigo.mockResolvedValue({
      resultado: "indisponivel",
      mensagem:
        "Não conseguimos enviar o código agora, então o cadastro de passkey está indisponível.",
    });
    const dialogo = await abrir();
    fireEvent.click(within(dialogo).getByRole("button", { name: "Enviar código" }));
    expect(await within(dialogo).findByRole("alert")).toHaveTextContent("indisponível");
    expect(within(dialogo).queryByLabelText("Código do e-mail")).toBeNull();
    expect(m.registrar).not.toHaveBeenCalled();
  });

  it("código que não é número: mensagem no campo, nada é chamado", async () => {
    const { dialogo, campo } = await ateOCodigo();
    fireEvent.change(campo, { target: { value: "abc" } });
    fireEvent.click(within(dialogo).getByRole("button", { name: "Cadastrar passkey" }));
    expect(await within(dialogo).findByRole("alert")).toHaveTextContent("Digite o código");
    expect(m.registrar).not.toHaveBeenCalled();
  });

  it("código errado ou vencido: mensagem do servidor, dá para reenviar", async () => {
    m.registrar.mockResolvedValue({
      resultado: "codigo_invalido",
      mensagem: "Código errado ou vencido. Confira o e-mail ou peça um código novo.",
    });
    const { dialogo, campo } = await ateOCodigo();
    fireEvent.change(campo, { target: { value: "000000" } });
    fireEvent.click(within(dialogo).getByRole("button", { name: "Cadastrar passkey" }));
    expect(await within(dialogo).findByRole("alert")).toHaveTextContent("Código errado ou vencido");
    fireEvent.click(within(dialogo).getByRole("button", { name: "Reenviar código" }));
    await waitFor(() => expect(m.pedirCodigo).toHaveBeenCalledTimes(2));
  });

  it("login antigo: pede para entrar de novo e volta para esta tela depois", async () => {
    m.pedirCodigo.mockResolvedValue({ resultado: "reautenticar" });
    const dialogo = await abrir();
    fireEvent.click(within(dialogo).getByRole("button", { name: "Enviar código" }));
    expect(await screen.findByText("Confirme que é você")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Entrar de novo" }));
    await waitFor(() =>
      expect(m.navegar).toHaveBeenCalledWith({ to: "/login", search: { redirect: "/app/perfil" } }),
    );
    expect(m.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("cancelar no aparelho: mensagem traduzida, diálogo segue aberto", async () => {
    m.registrar.mockRejectedValue(Object.assign(new Error("x"), { name: "NotAllowedError" }));
    const { dialogo, campo } = await ateOCodigo();
    fireEvent.change(campo, { target: { value: "123456" } });
    fireEvent.click(within(dialogo).getByRole("button", { name: "Cadastrar passkey" }));
    const alerta = await within(dialogo).findByRole("alert");
    expect(alerta).toHaveTextContent("Cadastro cancelado");
    expect(alerta).toHaveTextContent("Peça um código novo");
    expect(campo).toHaveValue("");
  });
});
