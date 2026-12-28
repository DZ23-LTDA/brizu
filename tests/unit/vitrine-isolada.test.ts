import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  emRotaDeVitrine,
  paginaDaLojaDoRetorno,
  ROTAS_DA_VITRINE,
} from "@/lib/loja/vitrine-isolada";

/*
 * Vitrine isolada (G1): as superfícies que o cliente abre a partir de um link da
 * loja não levam ao diretório nem a outra loja. Varredura estática do código das
 * telas; a varredura do HTML servido é feita no QA HTTP.
 */
const ler = (caminho: string) => readFileSync(resolve(__dirname, "../..", caminho), "utf8");

const SUPERFICIES = [
  "src/routes/$slug.tsx",
  "src/routes/agendar.$shopSlug.tsx",
  "src/routes/agendamento.pagamento.tsx",
  "src/routes/checkin.$token.tsx",
  "src/components/booking-wizard/BookingConfirmation.tsx",
  "src/components/booking-wizard/BookingWizardSteps.tsx",
  "src/components/vitrine/vitrine-isolada.tsx",
];

const DIRETORIO = /["'`]\/(sou-cliente|buscar|saloes|barbearias|esteticas)\b/;

describe("vitrine isolada: código das telas da loja", () => {
  it.each(SUPERFICIES)("%s não aponta para o diretório", (arquivo) => {
    expect(ler(arquivo)).not.toMatch(DIRETORIO);
  });

  it.each(SUPERFICIES)("%s não usa o cabeçalho nem o rodapé globais", (arquivo) => {
    const codigo = ler(arquivo);
    expect(codigo).not.toMatch(/\bPublicHeader\b|\bPublicFooter\b|\bAudienceSwitch\b/);
    expect(codigo).not.toMatch(/aria-label="Breadcrumb"/);
  });

  it("agendamento e pagamento não mandam para a home ('Procurar outra empresa', 'Voltar ao início')", () => {
    for (const arquivo of [
      "src/routes/agendar.$shopSlug.tsx",
      "src/routes/agendamento.pagamento.tsx",
    ]) {
      const codigo = ler(arquivo);
      expect(codigo, arquivo).not.toMatch(/to="\/"/);
      expect(codigo, arquivo).not.toMatch(/Procurar outra empresa|Voltar ao início/);
    }
  });

  it("página da loja, agendamento, confirmação e pagamento usam o cabeçalho e o rodapé da vitrine", () => {
    expect(ler("src/routes/$slug.tsx")).toMatch(
      /<VitrineCabecalho[\s\S]*<VitrineRodape slug=\{profile\.slug\} \/>/,
    );
    const agendar = ler("src/routes/agendar.$shopSlug.tsx");
    // etapas e confirmação
    expect(agendar.match(/<VitrineCabecalho loja=\{identidade\} \/>/g)).toHaveLength(2);
    // carregando e erro: identidade do perfil público quando houver
    expect(agendar.match(/<VitrineCabecalho loja=\{identidadeDoPerfil\} \/>/g)).toHaveLength(2);
    // rodapé mínimo em todos os quatro estados (carregando, erro, etapas, confirmação)
    // na etapa da tela, o rodapé fica oculto enquanto o rascunho troca a etapa (CLS)
    expect(agendar.match(/<VitrineRodape( oculto=\{restaurando\})? \/>/g)).toHaveLength(4);
    expect(agendar).toContain("<VitrineRodape oculto={restaurando} />");
    expect(ler("src/routes/agendamento.pagamento.tsx")).toMatch(/<VitrineRodape \/>/);
  });

  it("a 404 da loja não oferece busca de estabelecimentos", () => {
    const pagina = ler("src/routes/$slug.tsx");
    const inicio = pagina.indexOf("function PaginaNaoEncontrada");
    const fim = pagina.indexOf("\n}\n", inicio);
    const notFound = pagina.slice(inicio, fim);
    expect(notFound).not.toMatch(/Buscar estabelecimentos/);
    // nenhum link próprio: só o rodapé da vitrine (termos e privacidade)
    expect(notFound).not.toMatch(/href=|<Link\b/);
    expect(notFound).toMatch(/<VitrineRodape slug=\{slug\} \/>/);
  });

  it("o rodapé da vitrine só tem links legais", () => {
    const codigo = ler("src/components/vitrine/vitrine-isolada.tsx");
    const links = [...codigo.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(links).toEqual(["/termos", "/politica"]);
  });
});

describe("G1b: check-in e login vindo da loja", () => {
  it("check-in usa o cabeçalho e o rodapé da vitrine em todos os estados", () => {
    const pagina = ler("src/routes/checkin.$token.tsx");
    expect(pagina).toMatch(/<VitrineCabecalho/);
    // os dois retornos da página (cancelado e o resto) passam pela casca
    expect(pagina.match(/<Casca result=\{result\}>/g)).toHaveLength(2);
    expect(pagina).toMatch(/<VitrineRodape \/>/);
  });

  it("o check-in pede ao servidor só o endereço, o telefone comercial e o fuso da loja", () => {
    const servidor = ler("src/lib/agenda-v2.functions.ts");
    expect(servidor).toMatch(
      /\.from\("shops"\)\s*\.select\("name, slug, phone, timezone"\)\s*\.eq\("id", r\.shop_id\)/,
    );
  });

  it("logo do login: volta para a loja só quando o retorno é o agendamento dela", () => {
    expect(paginaDaLojaDoRetorno("/agendar/espaco-aurora")).toBe("/espaco-aurora");
    expect(paginaDaLojaDoRetorno("/agendar/espaco-aurora?x=1")).toBe("/espaco-aurora");
    expect(paginaDaLojaDoRetorno("/agendar/espaco-aurora/")).toBe("/espaco-aurora");
    expect(paginaDaLojaDoRetorno("/app/agendar")).toBeNull();
    expect(paginaDaLojaDoRetorno("/agendar//evil.com")).toBeNull();
    expect(paginaDaLojaDoRetorno("/agendar/Loja_X")).toBeNull();
    // nome reservado (página fixa do site) não vira "página da loja"
    expect(paginaDaLojaDoRetorno("/agendar/login")).toBeNull();
    expect(paginaDaLojaDoRetorno("/agendar/app")).toBeNull();
    expect(paginaDaLojaDoRetorno(null)).toBeNull();
    expect(paginaDaLojaDoRetorno(undefined)).toBeNull();
    const login = ler("src/routes/login.tsx");
    // o retorno passa pela sanitização (SEC-004) antes de virar link
    expect(login).toMatch(/paginaDaLojaDoRetorno\(safeRedirect\)/);
    expect(login.match(/href=\{lojaDoRetorno\}/g)).toHaveLength(2);
  });
});

describe("rotas da vitrine", () => {
  it("reconhece as rotas da loja e deixa o resto do site de fora", () => {
    for (const id of ROTAS_DA_VITRINE) expect(emRotaDeVitrine(["__root__", id])).toBe(true);
    for (const id of ["/", "/sou-cliente/", "/buscar/$uf/$cidade", "/planos", "/login"]) {
      expect(emRotaDeVitrine(["__root__", id])).toBe(false);
    }
  });

  it("as rotas listadas existem na árvore de rotas", () => {
    const arvore = ler("src/routeTree.gen.ts");
    for (const id of ROTAS_DA_VITRINE) expect(arvore).toContain(`'${id}'`);
  });

  it("o botão de suporte do Brizu some nas rotas da vitrine", () => {
    const botao = ler("src/components/public/FloatingWhatsApp.tsx");
    expect(botao).toMatch(/emRotaDeVitrine\(/);
    // a vitrine é uma das condições que escondem o botão (a outra é o painel interno)
    expect(botao).toMatch(/if \(naVitrine \|\| noPainel\) return null/);
  });
});
