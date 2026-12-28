import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import * as matchers from "@testing-library/jest-dom/matchers";
import { ThemeProviderContext } from "@/components/theme-context";
import { VitrineCabecalho, VitrineRodape } from "@/components/vitrine/vitrine-isolada";
import { iniciais } from "@/lib/loja/vitrine-isolada";
import {
  guardarLojaDoPagamento,
  guardarToken,
  lerLojaDoPagamento,
  lerToken,
  novaChaveDePagamento,
} from "@/lib/financeiro/pagamento-agendamento";

expect.extend(matchers);

/*
 * Vitrine isolada (G1): quem abre o link de uma loja só vê a identidade dela.
 * Nenhum link para o diretório (/sou-cliente, /buscar, /saloes) nem para outra loja.
 */
const DIRETORIO = /\/(sou-cliente|buscar|saloes|barbearias|esteticas)(\/|\?|$)/;

function comTema(ui: React.ReactNode) {
  return (
    <ThemeProviderContext.Provider
      value={{ theme: "light", resolvedTheme: "light", setTheme: () => {} }}
    >
      {ui}
    </ThemeProviderContext.Provider>
  );
}

function hrefs(container: HTMLElement): string[] {
  return [...container.querySelectorAll("a")]
    .map((a) => a.getAttribute("href") ?? "")
    .filter((h) => h !== "#conteudo");
}

afterEach(() => sessionStorage.clear());

describe("cabeçalho da vitrine", () => {
  it("mostra nome, iniciais e contato da loja; só links da própria loja", () => {
    const { container } = render(
      comTema(
        <VitrineCabecalho
          loja={{
            nome: "Studio Bela Forma",
            href: "/studio-bela-forma",
            whatsapp: "https://wa.me/5511999999999?text=oi",
            telefone: "tel:+5511999999999",
          }}
        />,
      ),
    );
    expect(screen.getByText("Studio Bela Forma")).toBeInTheDocument();
    expect(screen.getByText("SB")).toBeInTheDocument();
    expect(screen.getByLabelText(/WhatsApp de Studio Bela Forma/)).toBeInTheDocument();
    expect(screen.getByLabelText("Ligar para Studio Bela Forma")).toBeInTheDocument();
    expect(screen.getByLabelText("Mudar para modo escuro")).toBeInTheDocument();
    expect(hrefs(container)).toEqual([
      "/studio-bela-forma",
      "https://wa.me/5511999999999?text=oi",
      "tel:+5511999999999",
    ]);
    expect(container.textContent).not.toMatch(/Estabelecimentos|Buscar|Teste Grátis|Entrar/);
  });

  it("sem endereço, contato nem logo: só o nome, sem nenhum link", () => {
    const { container } = render(comTema(<VitrineCabecalho loja={{ nome: "Ana" }} />));
    expect(screen.getByText("Ana")).toBeInTheDocument();
    expect(hrefs(container)).toEqual([]);
  });

  it("com logo usa a imagem decorativa no lugar das iniciais", () => {
    const { container } = render(
      comTema(<VitrineCabecalho loja={{ nome: "Ana Nails", logoUrl: "https://x.test/l.png" }} />),
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe("https://x.test/l.png");
    expect(screen.queryByText("AN")).toBeNull();
  });
});

describe("token do pagamento preso à URL", () => {
  it("agendamento A, depois B na mesma aba: a URL de A (?p=chaveA) segue com o token de A", () => {
    const chaveA = novaChaveDePagamento();
    const chaveB = novaChaveDePagamento();
    expect(chaveA).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(chaveA).not.toBe(chaveB);
    guardarToken("token-a", chaveA);
    guardarToken("token-b", chaveB);
    expect(lerToken(chaveA)).toBe("token-a");
    expect(lerToken(chaveB)).toBe("token-b");
  });

  it("URL sem ?p não consulta nenhum token (não existe mais o 'último')", () => {
    guardarToken("token-b", novaChaveDePagamento());
    sessionStorage.setItem("brizu:pagamento:ultimo", "token-antigo");
    expect(lerToken()).toBeNull();
    expect(lerToken(null)).toBeNull();
  });
});

describe("iniciais da loja", () => {
  it("duas palavras, uma palavra, acento, emoji e só símbolos", () => {
    expect(iniciais("Studio Bela Forma")).toBe("SB");
    expect(iniciais("Ateliê")).toBe("AT");
    expect(iniciais("Érica Unhas")).toBe("ÉU");
    expect(iniciais("Studio 💅")).toBe("ST");
    expect(iniciais("💅 Nails")).toBe("NA");
    expect(iniciais("💅✨")).toBe("?");
  });
});

describe("rodapé da vitrine", () => {
  it("diz quem opera o agendamento e traz só os links legais", () => {
    const { container } = render(<VitrineRodape />);
    expect(container.textContent).toContain("Agendamento por Brizu");
    expect(hrefs(container)).toEqual(["/termos", "/politica"]);
    expect(screen.getByRole("button", { name: "Preferências de cookies" })).toBeInTheDocument();
    for (const h of hrefs(container)) expect(h).not.toMatch(DIRETORIO);
  });
});

describe("loja do pagamento na sessão", () => {
  it("a loja fica presa ao pagamento: outro agendamento na aba não troca o nome", () => {
    guardarLojaDoPagamento({ slug: "loja-a", nome: "Loja A" }, "token-a", "pag-a");
    guardarLojaDoPagamento({ slug: "loja-b", nome: "Loja B" }, "token-b", "pag-b");
    expect(lerLojaDoPagamento({ pagamentoId: "pag-a" })).toEqual({
      slug: "loja-a",
      nome: "Loja A",
    });
    expect(lerLojaDoPagamento({ pagamentoId: "pag-desconhecido" })).toBeNull();
  });

  it("com ?p sem a chave do pagamento, cai no token desse pagamento (nunca na última loja)", () => {
    guardarLojaDoPagamento({ slug: "loja-a", nome: "Loja A" }, "token-a");
    guardarLojaDoPagamento({ slug: "loja-b", nome: "Loja B" }, "token-b", "pag-b");
    expect(lerLojaDoPagamento({ pagamentoId: "pag-novo-a", token: "token-a" })).toEqual({
      slug: "loja-a",
      nome: "Loja A",
    });
  });

  it("chave do pagamento corrompida: lê pela chave do token desse pagamento", () => {
    guardarLojaDoPagamento({ slug: "loja-a", nome: "Loja A" }, "token-a", "pag-a");
    sessionStorage.setItem("brizu:pagamento:loja:p:pag-a", "{quebrado");
    expect(lerLojaDoPagamento({ pagamentoId: "pag-a", token: "token-a" })).toEqual({
      slug: "loja-a",
      nome: "Loja A",
    });
  });

  it("URL sem ?p: lê pelo token do agendamento em tela, nunca a última loja guardada", () => {
    // agendamento A ficou pendente (?status=pendente, sem p); depois, na mesma aba,
    // começou um agendamento da loja B
    guardarLojaDoPagamento({ slug: "loja-a", nome: "Loja A" }, "token-a");
    guardarLojaDoPagamento({ slug: "loja-b", nome: "Loja B" }, "token-b", "pag-b");
    expect(lerLojaDoPagamento({ token: "token-a" })).toEqual({ slug: "loja-a", nome: "Loja A" });
    // sem token nem pagamento: nenhuma loja (falha fechada)
    expect(lerLojaDoPagamento({})).toBeNull();
    expect(lerLojaDoPagamento({ token: "token-desconhecido" })).toBeNull();
  });

  it("recusa valor adulterado: slug fora do formato ou nome vazio", () => {
    const chave = "brizu:pagamento:loja:t:tok";
    sessionStorage.setItem(chave, JSON.stringify({ slug: "../sou-cliente", nome: "X" }));
    expect(lerLojaDoPagamento({ token: "tok" })).toBeNull();
    sessionStorage.setItem(chave, JSON.stringify({ slug: "loja", nome: "  " }));
    expect(lerLojaDoPagamento({ token: "tok" })).toBeNull();
    sessionStorage.setItem(chave, "{quebrado");
    expect(lerLojaDoPagamento({ token: "tok" })).toBeNull();
    // a chave geral antiga ("última loja") não é mais lida
    sessionStorage.setItem("brizu:pagamento:loja", JSON.stringify({ slug: "loja-x", nome: "X" }));
    expect(lerLojaDoPagamento({})).toBeNull();
  });
});
