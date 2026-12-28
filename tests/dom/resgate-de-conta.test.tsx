/** Resgate de conta (20261124003445), as telas: pedir, cancelar só com clique, criar a senha, a faixa e a conferência. */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  pedir: vi.fn(),
  confirmar: vi.fn(),
  cancelar: vi.fn(),
  concluir: vi.fn(),
  rpc: vi.fn(),
  pedirConfirmacao: vi.fn(),
  recarregar: vi.fn(),
  exigeRobo: false,
}));
vi.mock("@/components/turnstile-widget", async () => {
  const { forwardRef, useEffect, useImperativeHandle } = await import("react");
  type P = { onToken: (t: string) => void; onAtivo: (a: boolean) => void };
  return {
    TurnstileWidget: forwardRef(function Falso({ onToken, onAtivo }: P, ref) {
      useImperativeHandle(ref, () => ({ reset: () => {}, recarregar: m.recarregar }));
      useEffect(() => onAtivo(m.exigeRobo), [onAtivo]);
      return (
        <button type="button" onClick={() => onToken("tok")}>
          Não sou robô
        </button>
      );
    }),
  };
});
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: object) => o,
  Link: ({ to, children, ...p }: { to: string; children: ReactNode }) => (
    <a href={to} {...p}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/conta/resgate.functions", () => ({
  pedirResgate: m.pedir,
  confirmarPedidoDeResgate: m.confirmar,
  cancelarResgatePeloAviso: m.cancelar,
  concluirResgate: m.concluir,
}));
vi.mock("@/lib/conta/pedir-confirmacao", () => ({ pedirConfirmacao: m.pedirConfirmacao }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: m.rpc } }));

import { FaixaDeResgate } from "@/components/conta/faixa-de-resgate";
import type { Candidata, Resgate } from "@/components/plataforma/resgates/dados";
import { Route as Cancelar } from "@/routes/auth/cancelar-resgate";
import { Route as Concluir } from "@/routes/auth/concluir-resgate";
import { Route as Recuperar } from "@/routes/auth/recuperar-conta";
import { Route as Plataforma } from "@/routes/_authenticated/platform.resgates";

const abrir = (rota: unknown) => {
  const Tela = (rota as { component: ComponentType }).component;
  return render(<Tela />);
};
const digitar = (rotulo: string | RegExp, valor: string) =>
  fireEvent.change(screen.getByLabelText(rotulo), { target: { value: valor } });
const clicar = (nome: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name: nome }));

let respostas: Record<string, unknown>;
beforeEach(() => {
  vi.clearAllMocks();
  respostas = {};
  m.exigeRobo = false;
  m.rpc.mockImplementation(async (nome: string) => {
    const r = respostas[nome];
    return r instanceof Error
      ? { data: null, error: { message: r.message } }
      : { data: r ?? null, error: null };
  });
  window.history.replaceState(null, "", "/");
});
afterEach(() => cleanup());

describe("pedir", () => {
  it("dados, código e a resposta que não diz se a conta existe", async () => {
    m.pedir.mockResolvedValue({ ok: true, id: "p1", confirmado: false });
    m.confirmar
      .mockResolvedValueOnce({ ok: false, mensagem: "Código errado." })
      .mockResolvedValue({ ok: true });
    abrir(Recuperar);
    digitar(/E-mail ou telefone que você usava/, "velha@x.com");
    digitar("Nome do estabelecimento", "Studio");
    digitar("E-mail novo", "nova@x.com");
    digitar(/Telefone para falarmos/, "11987654321");
    clicar("Receber o código");
    fireEvent.change(await screen.findByLabelText("Código"), { target: { value: "12a3456" } });
    clicar("Confirmar");
    expect((await screen.findByRole("alert")).textContent).toBe("Código errado.");
    expect(m.confirmar).toHaveBeenCalledWith({ data: { id: "p1", codigo: "123456" } });
    clicar("Confirmar");
    expect(await screen.findByText("Recebemos seu pedido")).toBeTruthy();
  });

  const preencher = () => {
    digitar(/E-mail ou telefone que você usava/, "velha@x.com");
    digitar("Nome do estabelecimento", "Studio");
    digitar(/Telefone para falarmos/, "11987654321");
  };
  const link = (vence = Math.floor(Date.now() / 1000) + 3600) =>
    `${Buffer.from(
      JSON.stringify({
        email: "nova@x.com",
        vence,
        id: "11111111-1111-4111-8111-111111111111",
      }),
    ).toString("base64url")}.assinatura`;

  it("“Continuar por aqui”: abrir não pede nada; a caixa já vem provada, os dados são de quem abriu, e não há código", async () => {
    const token = link();
    window.history.replaceState(null, "", `/auth/recuperar-conta#${token}`);
    m.pedir.mockResolvedValue({ ok: true, id: "p2", confirmado: true });
    abrir(Recuperar);
    expect(await screen.findByText("nova@x.com")).toBeTruthy();
    await waitFor(() => expect(window.location.hash).toBe(""));
    expect(m.pedir).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("E-mail novo")).toBeNull();
    preencher();
    clicar("Enviar o pedido");
    expect(await screen.findByText("Recebemos seu pedido")).toBeTruthy();
    expect(m.pedir.mock.calls[0]![0].data).toMatchObject({
      informado: "velha@x.com",
      caixa: { link: token },
    });
  });

  it("link vencido: avisa e volta a pedir o e-mail", async () => {
    window.history.replaceState(null, "", `/auth/recuperar-conta#${link(1)}`);
    abrir(Recuperar);
    expect((await screen.findByRole("status")).textContent).toContain("venceu");
    expect(screen.getByLabelText("E-mail novo")).toBeTruthy();
  });

  it("não sou robô: sem a conferência não envia; recusado no servidor, carrega outra e guarda os dados", async () => {
    m.exigeRobo = true;
    m.pedir.mockResolvedValue({ ok: false, robo: true, mensagem: "indisponível" });
    abrir(Recuperar);
    preencher();
    digitar("E-mail novo", "nova@x.com");
    clicar("Receber o código");
    expect((await screen.findByRole("alert")).textContent).toContain("não é um robô");
    expect(m.pedir).not.toHaveBeenCalled();
    clicar("Não sou robô");
    clicar("Receber o código");
    await waitFor(() => expect(m.recarregar).toHaveBeenCalled());
    expect(m.pedir.mock.calls[0]![0].data.turnstileToken).toBe("tok");
    expect((screen.getByLabelText("E-mail novo") as HTMLInputElement).value).toBe("nova@x.com");
  });
});

describe("cancelar pelo aviso", () => {
  it("abrir a página não cancela nada, e o link sai da barra; só o clique cancela", async () => {
    window.history.replaceState(null, "", "/auth/cancelar-resgate#tok");
    m.cancelar.mockResolvedValue({ ok: true, cancelou: true });
    abrir(Cancelar);
    await waitFor(() => expect(window.location.hash).toBe(""));
    expect(m.cancelar).not.toHaveBeenCalled();
    clicar("Cancelar o pedido");
    expect(await screen.findByText("Pedido cancelado")).toBeTruthy();
    expect(m.cancelar).toHaveBeenCalledWith({ data: { token: "tok" } });
  });

  it("pedido que já terminou não é anunciado como cancelado", async () => {
    window.history.replaceState(null, "", "/auth/cancelar-resgate#tok");
    m.cancelar.mockResolvedValue({ ok: true, cancelou: false });
    abrir(Cancelar);
    clicar("Cancelar o pedido");
    expect(await screen.findByText("Este pedido já tinha terminado")).toBeTruthy();
  });
});

describe("criar a senha", () => {
  const preencher = (a: string, b = a) => {
    digitar("Nova senha", a);
    digitar("Repita a senha", b);
    clicar("Criar a senha");
  };

  it("confere antes de enviar, e só então conclui", async () => {
    window.history.replaceState(null, "", "/auth/concluir-resgate#tok");
    m.concluir.mockResolvedValue({ ok: true });
    abrir(Concluir);
    preencher("curta");
    preencher("senha-boa-1", "senha-boa-2");
    expect(m.concluir).not.toHaveBeenCalled();
    m.concluir.mockResolvedValueOnce({ ok: false, mensagem: "Senha vazada." });
    preencher("senha-boa-1");
    expect(await screen.findByText("Senha vazada.")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Criar a senha" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    clicar("Criar a senha");
    expect(await screen.findByText("A conta é sua de novo")).toBeTruthy();
    expect(m.concluir).toHaveBeenCalledWith({ data: { token: "tok", senha: "senha-boa-1" } });
  });

  it("link morto, e página aberta sem link, dizem o que fazer", async () => {
    window.history.replaceState(null, "", "/auth/concluir-resgate#tok");
    m.concluir.mockResolvedValue({ ok: false, linkMorto: true, mensagem: "x" });
    abrir(Concluir);
    preencher("senha-boa-1");
    expect(await screen.findByText("Este link não vale mais")).toBeTruthy();
    cleanup();
    abrir(Concluir);
    expect(await screen.findByText("Este link não vale mais")).toBeTruthy();
  });
});

describe("a faixa dentro do app", () => {
  it("minha conta: cancela depois da confirmação e some; sem pedido, não aparece", async () => {
    respostas.brizu_resgates_para_mim = [
      { id: "r1", minha: true, conta: "Ana", libera_em: "2027-01-05T15:00:00Z" },
    ];
    respostas.brizu_cancelar_resgate_da_conta = true;
    render(<FaixaDeResgate userId="u1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Não fui eu" }));
    expect(m.rpc).toHaveBeenCalledTimes(1);
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Cancelar o pedido",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("button", { name: "Não fui eu" })).toBeNull());
    expect(m.rpc).toHaveBeenLastCalledWith("brizu_cancelar_resgate_da_conta", { _id: "r1" });
    cleanup();
    respostas.brizu_resgates_para_mim = [];
    const { container } = render(<FaixaDeResgate userId="u1" />);
    await waitFor(() => expect(m.rpc).toHaveBeenCalledTimes(3));
    expect(container.textContent).toBe("");
  });
});

describe("a conferência da plataforma", () => {
  const candidata: Candidata = {
    id: "c1",
    nome: "Ana",
    email: "an***@x.com",
    telefone_final: "21",
    criada_em: "2025-01-05T15:00:00Z",
    ultimo_uso: null,
    pelo_que_escreveu: true,
    lojas: ["Studio"],
    plataforma: false,
    sem_papel: false,
    guardada: false,
    sem_espera: false,
    em_resgate: false,
    canais: ["email"],
  };
  const resgate: Resgate = {
    id: "r1",
    estado: "pedido",
    informado: "velha@x.com",
    estabelecimento: "Studio",
    email_novo: "nova@x.com",
    email_novo_ocupado: false,
    contato: "11987654321",
    criado_em: "2026-12-27T15:00:00Z",
    motivo: null,
    decidido_em: null,
    decidido_por: null,
    confirmado_por: null,
    confirmado_em: null,
    falta_segunda: false,
    fui_eu_que_aprovei: false,
    ha_outra_pessoa: false,
    libera_em: null,
    ninguem_avisado: false,
    link_enviado_em: null,
    link_expira: null,
    link_falhas: 0,
    link_a_enviar: false,
    trava_ate: null,
    conta: null,
    avisos: [],
    candidatas: [candidata],
  };
  const LISTA = ["Documento visto", "Vídeo feito", "Telefone antigo confere"];
  const marcarTudo = () =>
    LISTA.forEach((nome) => fireEvent.click(screen.getByRole("checkbox", { name: nome })));
  const com = (r: Partial<Resgate>, lista = LISTA) => {
    respostas.brizu_lista_do_resgate = lista;
    respostas.brizu_resgates_da_plataforma = [{ ...resgate, ...r }];
    respostas.brizu_aprovar_resgate = "2027-01-05T15:00:00Z";
    abrir(Plataforma);
  };
  const aprovar = () => screen.getByRole("button", { name: "Aprovar" }) as HTMLButtonElement;

  it("só aprova com a conta escolhida, a lista inteira e o motivo", async () => {
    com({});
    expect(
      (await screen.findByRole("button", { name: "Aprovar" })) as HTMLButtonElement,
    ).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("radio", { name: /Ana/ }));
    marcarTudo();
    expect(aprovar().disabled).toBe(true);
    digitar("Como a pessoa provou quem é", "vídeo com documento");
    expect(aprovar().disabled).toBe(false);
    fireEvent.click(aprovar());
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Aprovar" }),
    );
    await waitFor(() =>
      expect(m.rpc).toHaveBeenCalledWith("brizu_aprovar_resgate", {
        _id: "r1",
        _conta: "c1",
        _conferido: LISTA,
        _motivo: "vídeo com documento",
        _sei_que_ninguem_foi_avisado: false,
      }),
    );
  });

  it("junta os pedidos da mesma conta, marca muitos e mostra o da pessoa no meio", async () => {
    com({});
    cleanup();
    respostas.brizu_resgates_da_plataforma = [
      ...Array.from({ length: 5 }, (_, i) => ({
        ...resgate,
        id: `e${i}`,
        email_novo: `estranho${i}@x.com`,
      })),
      { ...resgate, id: "v", email_novo: "vitima@x.com" },
      { ...resgate, id: "o", informado: "outra@x.com" },
    ];
    abrir(Plataforma);
    const grupo = (await screen.findByText("velha@x.com: 6 pedidos")).closest("details")!;
    expect(within(grupo).getByText("Muitos pedidos")).toBeInTheDocument();
    expect(within(grupo).getByText(/vitima@x\.com/)).toBeInTheDocument();
    expect(within(grupo).queryByText(/outra@x\.com/)).toBeNull();
    expect(screen.getAllByText("Muitos pedidos")).toHaveLength(1);
  });

  it("trocar a conta escolhida recomeça a conferência", async () => {
    com({ candidatas: [candidata, { ...candidata, id: "c2", nome: "Bia" }] });
    fireEvent.click(await screen.findByRole("radio", { name: /Ana/ }));
    marcarTudo();
    digitar("Como a pessoa provou quem é", "vídeo com documento");
    expect(aprovar().disabled).toBe(false);
    fireEvent.click(screen.getByRole("radio", { name: /Bia/ }));
    expect(aprovar().disabled).toBe(true);
  });

  it("sem ninguém para avisar, pede ciência e mostra 14 dias", async () => {
    com({ candidatas: [{ ...candidata, canais: [] }] });
    fireEvent.click(await screen.findByRole("radio", { name: /Ana/ }));
    expect(screen.getByText(/A espera será de 14 dias/)).toBeTruthy();
    marcarTudo();
    digitar("Como a pessoa provou quem é", "vídeo com documento");
    expect(aprovar().disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /não vai receber aviso/ }));
    expect(aprovar().disabled).toBe(false);
  });

  it("conta guardada: aprova sem papel, e uma pessoa sozinha espera 7 dias", async () => {
    com({
      candidatas: [{ ...candidata, sem_papel: true, guardada: true, sem_espera: true, canais: [] }],
    });
    fireEvent.click(await screen.findByRole("radio", { name: /Ana/ }));
    expect(screen.getByText(/A espera será de 7 dias/)).toBeTruthy();
    expect(screen.queryByText(/acaba na hora/)).toBeNull();
    marcarTudo();
    digitar("Como a pessoa provou quem é", "vídeo com documento");
    expect(aprovar().disabled).toBe(false);
  });

  it("guardada só com o número não tem botão de devolver: diz o que a pessoa faz", async () => {
    com({});
    respostas.brizu_buscar_conta_guardada = [
      {
        id: "g1",
        nome: "Bia L.",
        telefone_final: "77",
        ultimo_uso: "05/2026",
        tem_email: false,
        fichas: 2,
      },
    ];
    await screen.findByText("Studio");
    digitar("Telefone inteiro, com DDD", "11933344577");
    clicar("Procurar");
    fireEvent.click(await screen.findByRole("radio", { name: /Bia L/ }));
    expect(screen.getByText(/escreva o telefone antigo/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Devolver a conta" })).toBeNull();
  });

  it("sem lista definida, conta da plataforma ou e-mail ocupado: não há como aprovar", async () => {
    com({}, []);
    fireEvent.click(await screen.findByRole("radio", { name: /Ana/ }));
    expect(screen.getByText(/está vazia. Escreva pelo menos 3 itens/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Completar a lista" }).getAttribute("href")).toBe(
      `#${screen.getByLabelText(/Um item por linha/).id}`,
    );
    expect(aprovar().disabled).toBe(true);
    cleanup();
    com({ candidatas: [{ ...candidata, plataforma: true }] });
    expect((await screen.findByRole("radio", { name: /Ana/ })) as HTMLInputElement).toHaveProperty(
      "disabled",
      true,
    );
    cleanup();
    com({ email_novo_ocupado: true });
    expect(await screen.findByText(/já é de outra conta/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Aprovar" })).toBeNull();
  });

  it("lista curta: diz quantos faltam e só grava com três", async () => {
    com({}, ["Documento visto"]);
    fireEvent.click(await screen.findByRole("radio", { name: /Ana/ }));
    expect(screen.getByText(/tem poucos itens: faltam 2 para poder aprovar/)).toBeTruthy();
    const gravar = screen.getByRole("button", { name: "Gravar a lista" }) as HTMLButtonElement;
    expect(gravar.disabled).toBe(true);
    digitar(/Um item por linha/, "Documento visto\nVídeo feito\n\n");
    expect(screen.getByText("2 itens: falta 1.")).toBeTruthy();
    expect(gravar.disabled).toBe(true);
    digitar(/Um item por linha/, LISTA.join("\n"));
    fireEvent.click(gravar);
    await waitFor(() =>
      expect(m.rpc).toHaveBeenCalledWith("brizu_gravar_lista_do_resgate", { _itens: LISTA }),
    );
  });

  it("com outra pessoa na plataforma, a espera é de 14 dias até ela confirmar", async () => {
    com({ ha_outra_pessoa: true });
    fireEvent.click(await screen.findByRole("radio", { name: /Ana/ }));
    expect(screen.getByText(/A espera será de 14 dias.*cai para 7 dias/)).toBeTruthy();
    cleanup();
    com({
      ha_outra_pessoa: true,
      candidatas: [{ ...candidata, sem_papel: true, guardada: true, sem_espera: true, canais: [] }],
    });
    fireEvent.click(await screen.findByRole("radio", { name: /Ana/ }));
    expect(screen.getByText(/A espera será de 7 dias.*a espera acaba na hora/)).toBeTruthy();
  });

  it("a segunda pessoa confirma; quem aprovou só vê que falta", async () => {
    const espera: Partial<Resgate> = {
      estado: "em_espera",
      falta_segunda: true,
      conta: "Ana",
      decidido_por: "Rui",
      decidido_em: "2026-12-27T15:00:00Z",
    };
    com({ ...espera, fui_eu_que_aprovei: true });
    expect(await screen.findByText(/Falta outra pessoa/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirmar a aprovação" })).toBeNull();
    cleanup();
    com(espera);
    respostas.brizu_confirmar_resgate = "2027-01-03T15:00:00Z";
    fireEvent.click(await screen.findByRole("button", { name: "Confirmar a aprovação" }));
    const dialogo = within(await screen.findByRole("alertdialog"));
    expect(dialogo.getByText(/Você confirma que Rui conferiu/)).toBeTruthy();
    fireEvent.click(dialogo.getByRole("button", { name: "Confirmar" }));
    await waitFor(() =>
      expect(m.rpc).toHaveBeenCalledWith("brizu_confirmar_resgate", { _id: "r1" }),
    );
  });

  it("aviso que falhou aparece aberto; entrada antiga pede para entrar de novo", async () => {
    com({ estado: "em_espera", avisos: [{ rodada: 1, canal: "telefone", estado: "falhou" }] });
    expect(await screen.findByText("Avisos: 1 não chegou a sair")).toBeTruthy();
    cleanup();
    respostas.brizu_lista_do_resgate = new Error("LOGIN_RECENTE_NECESSARIO");
    abrir(Plataforma);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(m.pedirConfirmacao).toHaveBeenCalled();
  });
});
