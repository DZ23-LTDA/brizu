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
const estado = vi.hoisted(() => ({
  gravacoes: [] as Array<Record<string, unknown>>,
  telefones: [] as string[],
  // todas as fichas da conta, lidas depois da troca (null = a leitura falhou)
  fichas: null as Array<{ phone: string | null }> | null,
  // quantas leituras da ficha falham antes de dar certo
  falhasNaLeitura: 0,
  semFicha: false,
  trocarPara: "61911112222",
}));

vi.mock("@/integrations/supabase/client", () => {
  const leitura = {
    select: () => leitura,
    eq: () => leitura,
    limit: () => leitura,
    // a lista de fichas (select("phone").eq(...) sem maybeSingle)
    then: (ok: (r: unknown) => unknown) =>
      Promise.resolve(
        estado.fichas
          ? { data: estado.fichas, error: null }
          : { data: null, error: { message: "falhou" } },
      ).then(ok),
    maybeSingle: async () => {
      if (estado.falhasNaLeitura > 0) {
        estado.falhasNaLeitura--;
        return { data: null, error: { message: "falhou" } };
      }
      if (estado.semFicha) return { data: null, error: null };
      return {
        data: { id: "c1", name: "Ana", phone: estado.telefones.shift() ?? "61999990000" },
        error: null,
      };
    },
  };
  return {
    supabase: {
      from: () => ({
        ...leitura,
        update: (patch: Record<string, unknown>) => {
          estado.gravacoes.push(patch);
          return { eq: async () => ({ error: null }) };
        },
      }),
      rpc: async () => ({ data: 0, error: null }),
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

beforeEach(() => {
  estado.gravacoes = [];
  estado.telefones = [];
  estado.fichas = [{ phone: "61911112222" }];
  estado.falhasNaLeitura = 0;
  estado.semFicha = false;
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
    estado.telefones = ["61999990000", "61911112222"];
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
    renderizar();
    const botao = await screen.findByRole("button", { name: "Trocar telefone" });
    estado.semFicha = true;
    fireEvent.click(botao);
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(avisoDepoisDaTroca(null, "61911112222")),
    );
    expect((screen.getByLabelText("Telefone") as HTMLInputElement).value).toBe("61999990000");
  });

  it("a recarga depois da troca não apaga o nome que a pessoa está editando", async () => {
    estado.telefones = ["61999990000", "61911112222"];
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
    estado.telefones = ["61999990000", "61911112222"];
    estado.fichas = [{ phone: "61911112222" }, { phone: "61999990000" }];
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Trocar telefone" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "Telefone da conta trocado. O cadastro em um dos estabelecimentos ainda mostra o número antigo; o estabelecimento vai conferir.",
      ),
    );
  });

  it("falha ao ler as fichas depois da troca: não afirma conflito nem sucesso na loja", async () => {
    estado.telefones = ["61999990000"];
    estado.fichas = null;
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Trocar telefone" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "Telefone da conta trocado. Não conseguimos conferir o cadastro no estabelecimento agora; recarregue a página daqui a pouco.",
      ),
    );
  });

  it("falha ao carregar o cadastro: diz isso (não 'sem cadastro') e deixa tentar de novo", async () => {
    estado.falhasNaLeitura = 1;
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
    estado.telefones = ["61999990000", "61911112222"];
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Trocar telefone" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).not.toBe(""));
    fireEvent.click(screen.getByRole("button", { name: "Abrir de novo" }));
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("a recarga da ficha falha depois da troca: não diz 'trocado' com o número antigo no campo", async () => {
    estado.fichas = [{ phone: "61911112222" }];
    renderizar();
    const botao = await screen.findByRole("button", { name: "Trocar telefone" });
    estado.falhasNaLeitura = 1;
    fireEvent.click(botao);
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "Telefone da conta trocado. Não conseguimos conferir o cadastro no estabelecimento agora; recarregue a página daqui a pouco.",
      ),
    );
    expect((screen.getByLabelText("Telefone") as HTMLInputElement).value).toBe("61999990000");
  });
});
