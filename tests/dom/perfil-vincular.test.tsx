import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * R031: /app/perfil da conta SEM telefone (entrou pelo e-mail). O cartão
 * "Cadastros nos estabelecimentos" abre o diálogo de vinculação (testado em
 * vincular-cadastros.test.tsx); aqui, o que a página faz depois do código
 * certo: relê a ficha e anuncia quantas fichas da conta têm o número.
 */
type Ficha = { id: string; name: string; phone: string };
const estado = vi.hoisted(() => ({
  // 3661: perfil lê as próprias fichas por brizu_meu_contato (id, nome, telefone). Uma entrada por CHAMADA
  // (load relê a cada passo): [0] é a ficha a mostrar; o tamanho, quantas têm o número. null = a leitura falhou.
  meuContato: [] as Array<Ficha[] | null>,
  vincularCom: "61987654321",
  // fichas da conta segundo brizu_minhas_fichas (3336): só id/loja/aberta, para o "esperando confirmação"
  minhas: [] as Array<{ id: string; shop_id: string; aberta: boolean }>,
}));

vi.mock("@/integrations/supabase/client", () => {
  return {
    supabase: {
      // só o UPDATE do nome passa pela tabela; a leitura de contato é por função (3661)
      from: () => ({ update: () => ({ eq: async () => ({ error: null }) }) }),
      rpc: async (nome: string) => {
        if (nome === "brizu_minhas_fichas") return { data: estado.minhas, error: null };
        if (nome === "brizu_meu_contato") {
          // uma entrada por chamada; esgotou, repete a última (o estado não muda mais)
          const fichas =
            estado.meuContato.length > 1 ? estado.meuContato.shift() : estado.meuContato[0];
          return fichas === null || fichas === undefined
            ? { data: null, error: { message: "falhou" } }
            : { data: fichas, error: null };
        }
        return { data: 0, error: null };
      },
    },
  };
});
const USUARIO = vi.hoisted(() => ({
  atual: { user: { id: "u1", phone: "" } as { id: string; phone?: string } },
}));
vi.mock("@/components/conta/cartao-do-aparelho", () => ({ CartaoDoAparelho: () => null }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => USUARIO.atual }));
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
vi.mock("@/components/conta/cartao-dados-nas-lojas", () => ({ CartaoDadosNasLojas: () => null }));
const recebido = vi.hoisted(() => ({ atuaisVincular: [] as unknown[] }));
vi.mock("@/components/conta/trocar-telefone", () => ({
  TrocarTelefone: (p: {
    modo?: string;
    atuais: unknown[];
    onTrocado: (n: string) => Promise<void>;
    onAbrir?: () => void;
  }) => {
    if (p.modo !== "vincular") return <button type="button">Trocar telefone</button>;
    recebido.atuaisVincular = p.atuais;
    return (
      <>
        <button type="button" onClick={() => void p.onTrocado(estado.vincularCom)}>
          Vincular meus cadastros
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

import { Route } from "@/routes/_authenticated/app/perfil";
import {
  AVISO_VINCULO_A_CONFIRMAR,
  AVISO_VINCULO_NENHUM,
  AVISO_VINCULO_SEM_CONFERIR,
} from "@/lib/conta/trocar-telefone";

function renderizar() {
  const Pagina = (Route as unknown as { component: () => React.ReactElement }).component;
  return render(<Pagina />);
}

// a região de aviso da página (uma só, para a troca e para a vinculação)
const aviso = () => document.getElementById("perfil-aviso")?.textContent;

const FICHA = { id: "c1", name: "Ana", phone: "61987654321" };

beforeEach(() => {
  USUARIO.atual = { user: { id: "u1", phone: "" } };
  estado.meuContato = [[]];
  estado.vincularCom = "61987654321";
  estado.minhas = [];
});
const F2: Ficha = { id: "c2", name: "Ana", phone: "(61) 98765-4321" };
afterEach(cleanup);

describe("/app/perfil: vincular cadastros pelo telefone (R031)", () => {
  it("conta sem telefone: mostra o cartão e o botão, com a região de aviso vazia", async () => {
    renderizar();
    expect(
      await screen.findByRole("heading", { name: "Cadastros nos estabelecimentos" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Vincular meus cadastros" })).toBeTruthy();
    expect(aviso()).toBe("");
    // só o telefone da conta é recusado como "o de hoje", nunca o da ficha
    expect(recebido.atuaisVincular).toEqual([""]);
  });

  it("conta que já tem telefone: o cartão não aparece", async () => {
    USUARIO.atual = { user: { id: "u1", phone: "5561999990000" } };
    estado.meuContato = [[{ id: "c1", name: "Ana", phone: "61999990000" }]];
    renderizar();
    expect(await screen.findByLabelText("Telefone")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Cadastros nos estabelecimentos" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Vincular meus cadastros" })).toBeNull();
  });

  it("fichas em duas lojas: depois do código, a ficha aparece e o aviso conta as duas", async () => {
    // primeira leitura: nada ligado; depois do código, as duas fichas (a 2ª com o número formatado)
    estado.meuContato = [[], [FICHA, F2]];
    renderizar();
    expect(
      await screen.findByText("Nenhum cadastro de cliente vinculado à sua conta ainda."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Vincular meus cadastros" }));
    await waitFor(() =>
      expect(aviso()).toBe("Pronto: 2 cadastros com este número estão na sua conta."),
    );
    expect(((await screen.findByLabelText("Nome")) as HTMLInputElement).value).toBe("Ana");
    expect((screen.getByLabelText("Telefone") as HTMLInputElement).value).toBe("61987654321");
  });

  it("uma ficha só: o aviso no singular", async () => {
    estado.meuContato = [[], [FICHA]];
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Vincular meus cadastros" }));
    await waitFor(() =>
      expect(aviso()).toBe("Pronto: 1 cadastro com este número está na sua conta."),
    );
  });

  it("nenhuma ficha ligada (regra da loja): diz isso e manda falar com a loja", async () => {
    estado.meuContato = [[]];
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Vincular meus cadastros" }));
    await waitFor(() => expect(aviso()).toBe(AVISO_VINCULO_NENHUM));
  });

  it("ligada e esperando a confirmação: não diz que não há cadastro", async () => {
    estado.meuContato = [[]]; // brizu_meu_contato filtra a ficha fechada; ela só aparece em brizu_minhas_fichas
    // o id da conta tem de ser UUID para as fichas serem lidas
    const antes = USUARIO.atual;
    USUARIO.atual = { user: { id: "3f1c1a2e-1111-4222-8333-444455556666", phone: "" } };
    estado.minhas = [{ id: "c1", shop_id: "s1", aberta: false }];
    renderizar();
    expect(
      await screen.findByText(
        "Seu cadastro aparece aqui depois que o estabelecimento confirmar que é seu.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Vincular meus cadastros" }));
    await waitFor(() => expect(aviso()).toBe(AVISO_VINCULO_A_CONFIRMAR));
    USUARIO.atual = antes;
  });

  it("ficha antiga com outro número não conta como ligada pelo número novo", async () => {
    estado.meuContato = [[{ id: "c1", name: "Ana", phone: "61911112222" }]];
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Vincular meus cadastros" }));
    await waitFor(() => expect(aviso()).toBe(AVISO_VINCULO_NENHUM));
  });

  it("falha ao ler as fichas depois do código: não afirma que ligou nem que não ligou", async () => {
    // a leitura inicial vai bem (vazia); a conferência depois do código falha
    estado.meuContato = [[], [], null];
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Vincular meus cadastros" }));
    await waitFor(() => expect(aviso()).toBe(AVISO_VINCULO_SEM_CONFERIR));
  });

  it("o perfil tem uma região de aviso própria só, antes e depois da ficha aparecer (os outros cartões, simulados aqui, têm as deles)", async () => {
    estado.meuContato = [[], [FICHA]];
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Vincular meus cadastros" }));
    expect(screen.getAllByRole("status")).toHaveLength(1);
    await waitFor(() => expect(aviso()).toContain("Pronto"));
    expect(await screen.findByLabelText("Telefone")).toBeTruthy();
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  it("reabrir o diálogo tira o aviso anterior", async () => {
    estado.meuContato = [[]];
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Vincular meus cadastros" }));
    await waitFor(() => expect(aviso()).not.toBe(""));
    fireEvent.click(screen.getByRole("button", { name: "Abrir de novo" }));
    expect(aviso()).toBe("");
  });
});
