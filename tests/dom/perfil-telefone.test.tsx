import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * /app/perfil e o telefone (F23).
 * - Risco R4 (decisão do orquestrador, 2026-12-09): o campo do telefone fica
 *   só leitura e "Salvar" grava só o nome; o telefone nunca vai na gravação.
 * - Passo 2, fatia 3 (R111): a troca passa pelo "Trocar telefone" (código por
 *   SMS, testado em trocar-telefone.test.tsx). Depois do código, a página
 *   recarrega a ficha e o aviso diz o que a ficha mostra de fato.
 */
type Ficha = { id: string; name: string; phone: string };
const estado = vi.hoisted(() => ({
  gravacoes: [] as Array<Record<string, unknown>>,
  // 3661: perfil lê as próprias fichas por brizu_meu_contato (id, nome, telefone). Uma entrada por CHAMADA
  // (load relê a cada passo): [0] é a ficha a mostrar; o array inteiro, as fichas para a contagem. null = leitura falhou.
  contato: [] as Array<Ficha[] | null>,
  trocarPara: "61911112222",
}));

vi.mock("@/integrations/supabase/client", () => {
  return {
    supabase: {
      // só o UPDATE do nome passa pela tabela (3661); a leitura de contato é por função
      from: () => ({
        update: (patch: Record<string, unknown>) => {
          estado.gravacoes.push(patch);
          return { eq: async () => ({ error: null }) };
        },
      }),
      rpc: async (nome: string) => {
        if (nome === "brizu_minhas_fichas") return { data: [], error: null };
        if (nome !== "brizu_meu_contato") return { data: 0, error: null };
        // uma entrada por chamada; esgotou, repete a última (o estado não muda mais)
        const fichas = estado.contato.length > 1 ? estado.contato.shift() : estado.contato[0];
        return fichas === null || fichas === undefined
          ? { data: null, error: { message: "falhou" } }
          : { data: fichas, error: null };
      },
    },
  };
});
// o mesmo objeto de usuário a cada render, como no app (um novo recarregaria a página)
const USUARIO = vi.hoisted(() => ({ user: { id: "u1", phone: "5561999990000" } }));
vi.mock("@/components/conta/cartao-do-aparelho", () => ({ CartaoDoAparelho: () => null }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => USUARIO }));
vi.mock("@/components/perfil/foto-de-perfil", () => ({ FotoDePerfil: () => null }));
vi.mock("@/components/conta/cartao-excluir-conta", () => ({ CartaoExcluirConta: () => null }));
vi.mock("@/components/conta/cartao-faturas-anteriores", () => ({
  CartaoFaturasAnteriores: () => null,
}));
vi.mock("@/components/conta/cartao-email-da-conta", () => ({ CartaoEmailDaConta: () => null }));
vi.mock("@/components/conta/cartao-passkeys", () => ({ CartaoPasskeys: () => null }));
vi.mock("@/components/conta/cartao-segundo-fator", () => ({ CartaoSegundoFator: () => null }));
vi.mock("@/components/conta/cartao-lembretes", () => ({ CartaoLembretes: () => null }));
vi.mock("@/components/conta/cartao-avisos-e-ofertas", () => ({
  CartaoAvisosEOfertas: () => null,
}));
vi.mock("@/components/conta/cartao-baixar-meus-dados", () => ({
  CartaoBaixarMeusDados: () => null,
}));
// o diálogo de verdade tem teste próprio; aqui só o que a página faz depois do código
const recebido = vi.hoisted(() => ({ atuais: [] as unknown[] }));
vi.mock("@/components/conta/trocar-telefone", () => ({
  TrocarTelefone: (p: {
    atuais: unknown[];
    onTrocado: (n: string) => Promise<void>;
    onAbrir?: () => void;
  }) => {
    recebido.atuais = p.atuais;
    return (
      <>
        <button type="button" onClick={() => void p.onTrocado(estado.trocarPara)}>
          Trocar telefone
        </button>
        <button type="button" onClick={() => p.onAbrir?.()}>
          Abrir de novo
        </button>
      </>
    );
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/conta/cartao-acessos-do-suporte", () => ({
  CartaoAcessosDoSuporte: () => null,
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: Record<string, unknown>) => opcoes,
}));

import { avisoDepoisDaTroca } from "@/lib/conta/trocar-telefone";
import { Route } from "@/routes/_authenticated/app/perfil";

function renderizar() {
  const Pagina = (Route as unknown as { component: () => React.ReactElement }).component;
  return render(<Pagina />);
}

const A_ANTIGO: Ficha = { id: "c1", name: "Ana", phone: "61999990000" };
const A_NOVO: Ficha = { id: "c1", name: "Ana", phone: "61911112222" };
beforeEach(() => {
  estado.gravacoes = [];
  estado.contato = [[A_ANTIGO]];
  estado.trocarPara = "61911112222";
});
afterEach(cleanup);

describe("/app/perfil: telefone", () => {
  it("mostra o telefone sem deixar editar e explica como trocar", async () => {
    renderizar();
    const telefone = (await screen.findByLabelText("Telefone")) as HTMLInputElement;
    expect(telefone.value).toBe("61999990000");
    expect(telefone.readOnly).toBe(true);
    expect(
      screen.getByText(
        "Para trocar, confirme o número novo com o código que vamos mandar por SMS.",
      ),
    ).toBeTruthy();
    expect(telefone.getAttribute("aria-describedby")).toBe("perfil-telefone-ajuda");
    expect(screen.getByRole("button", { name: "Trocar telefone" })).toBeTruthy();
    // a região do aviso já está na página, vazia: o leitor de tela anuncia quando muda
    expect(screen.getByRole("status").textContent).toBe("");
    // o número novo precisa ser outro que o da ficha e o da conta
    expect(recebido.atuais).toEqual(["61999990000", "5561999990000"]);
  });

  it("salvar grava só o nome, nunca o telefone", async () => {
    renderizar();
    const nome = (await screen.findByLabelText("Nome")) as HTMLInputElement;
    fireEvent.change(nome, { target: { value: "Ana Paula" } });
    // mesmo que alguém force o valor no campo, ele não vai na gravação
    fireEvent.change(screen.getByLabelText("Telefone"), { target: { value: "61911112222" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(estado.gravacoes).toHaveLength(1));
    expect(estado.gravacoes[0]).toEqual({ name: "Ana Paula" });
  });

  it("depois do código: recarrega a ficha, mostra o número novo e o aviso (R111)", async () => {
    estado.contato = [[A_ANTIGO], [A_NOVO]];
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Trocar telefone" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "Telefone trocado. As mensagens do estabelecimento passam a ir para este número.",
      ),
    );
    expect((screen.getByLabelText("Telefone") as HTMLInputElement).value).toBe("61911112222");
    expect(estado.gravacoes).toHaveLength(0);
  });

  it("a recarga vem vazia (rede lenta, aparelho ainda não reconhecido): o cadastro fica na tela, sem afirmar nada", async () => {
    estado.contato = [[A_ANTIGO], []]; // a recarga depois do código vem vazia
    renderizar();
    const botao = await screen.findByRole("button", { name: "Trocar telefone" });
    fireEvent.click(botao);
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(avisoDepoisDaTroca(null, "61911112222")),
    );
    expect((screen.getByLabelText("Telefone") as HTMLInputElement).value).toBe("61999990000");
  });

  it("a recarga depois da troca não apaga o nome que a pessoa está editando", async () => {
    estado.contato = [[A_ANTIGO], [A_NOVO]];
    renderizar();
    const nome = (await screen.findByLabelText("Nome")) as HTMLInputElement;
    fireEvent.change(nome, { target: { value: "Ana Paula" } });
    fireEvent.click(screen.getByRole("button", { name: "Trocar telefone" }));
    await waitFor(() =>
      expect((screen.getByLabelText("Telefone") as HTMLInputElement).value).toBe("61911112222"),
    );
    expect((screen.getByLabelText("Nome") as HTMLInputElement).value).toBe("Ana Paula");
  });

  it("uma das lojas ficou com o número antigo (conflito): o aviso diz isso", async () => {
    // a ficha mostrada mudou, mas a de outra loja não
    estado.contato = [[A_ANTIGO], [A_NOVO, { id: "c2", name: "Ana", phone: "61999990000" }]];
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Trocar telefone" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "Telefone da conta trocado. O cadastro em um dos estabelecimentos ainda mostra o número antigo; o estabelecimento vai conferir.",
      ),
    );
  });

  it("falha ao ler as fichas depois da troca: não afirma conflito nem sucesso na loja", async () => {
    // load vai bem (vazio não, ficha antiga), mas a contagem falha
    estado.contato = [[A_ANTIGO], [A_ANTIGO], null];
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Trocar telefone" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "Telefone da conta trocado. Não conseguimos conferir o cadastro no estabelecimento agora; recarregue a página daqui a pouco.",
      ),
    );
  });

  it("falha ao carregar o cadastro: diz isso (não 'sem cadastro') e deixa tentar de novo", async () => {
    estado.contato = [null, [A_ANTIGO]]; // a 1ª leitura falha; o "Tentar de novo" relê e dá certo
    renderizar();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Não conseguimos carregar seu cadastro agora.",
    );
    expect(
      screen.queryByText("Nenhum cadastro de cliente vinculado à sua conta ainda."),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(((await screen.findByLabelText("Telefone")) as HTMLInputElement).value).toBe(
      "61999990000",
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reabrir a troca tira o aviso da troca anterior", async () => {
    estado.contato = [[A_ANTIGO], [A_NOVO]];
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Trocar telefone" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).not.toBe(""));
    fireEvent.click(screen.getByRole("button", { name: "Abrir de novo" }));
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("a recarga da ficha falha depois da troca: não diz 'trocado' com o número antigo no campo", async () => {
    // load inicial ok; a recarga depois da troca falha
    estado.contato = [[A_ANTIGO], null];
    renderizar();
    const botao = await screen.findByRole("button", { name: "Trocar telefone" });
    fireEvent.click(botao);
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "Telefone da conta trocado. Não conseguimos conferir o cadastro no estabelecimento agora; recarregue a página daqui a pouco.",
      ),
    );
    expect((screen.getByLabelText("Telefone") as HTMLInputElement).value).toBe("61999990000");
  });
});
