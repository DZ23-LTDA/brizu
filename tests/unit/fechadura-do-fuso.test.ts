import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/*
 * Fechadura do fuso (R62): hora de loja sai no relógio da loja. O `src` é lido pela árvore do TypeScript e cada
 * jeito de escapar disso só passa nos arquivos listados aqui, com o motivo. Arquivo que deixou de precisar da
 * exceção também reprova: a lista não envelhece.
 *
 * Limite: a leitura é da forma do código. O fuso que vai errado por uma variável é o tsc que barra, porque todo
 * parâmetro de fuso é `string` obrigatório. Nas bibliotecas de data, um instante guardado em variável e formatado
 * só com o dia, num arquivo já listado, também não aparece aqui.
 */
const RAIZ = join(__dirname, "../../src");

type Regra =
  | "relogio-da-plataforma"
  | "relogio-do-aparelho"
  | "data-de-calendario"
  | "biblioteca-de-data"
  | "outra-biblioteca-de-data"
  | "fuso-opcional";

const EXCECOES: Record<Regra, Record<string, string>> = {
  // cita FUSO_PLATAFORMA, DEFAULT_TZ ou "America/Sao_Paulo"
  "relogio-da-plataforma": {
    "lib/comum/datetime.ts": "define o fuso da plataforma e a reserva do fuso inválido",
    "lib/shop-clock.ts": "reexporta, e usa enquanto a loja da tela carrega",
    "lib/loja/fuso-da-loja.ts": "nomes dos fusos e a comparação com o de Brasília",
    "components/blog/blog-post-card.tsx": "blog da plataforma",
    "routes/blog.$slug.tsx": "blog da plataforma",
    "lib/conteudo/blog.server.ts": "blog da plataforma",
    "lib/conteudo/agendamento-do-post.ts": "blog da plataforma; a rotina das 8h é de Brasília",
    "components/shop/shop-reviews.tsx": "data de publicação das avaliações, pública",
    "lib/conta/pedido-do-numero.ts": "espera da conta de WhatsApp, sem loja; o texto diz o fuso",
    "components/conta/faixa-de-resgate.tsx": "recuperação de conta, sem loja; a tela diz o fuso",
    "components/plataforma/resgates/pedido-de-resgate.tsx": "painel da plataforma",
    "components/platform/indicacoes-entre-estabelecimentos.tsx": "painel da plataforma",
    "components/platform/devolver-mensalidade.tsx": "painel da plataforma; cobrança do plano",
    "components/plataforma/termos/publicar-termos.tsx": "painel da plataforma; a tela diz o fuso",
    "routes/_authenticated/platform.termos.tsx": "painel da plataforma",
    "routes/termos.tsx": "data dos termos da plataforma, sem loja",
    "lib/conta/resgate.server.ts": "aviso de segurança da conta, sem loja",
    "components/conta/cartao-faturas-anteriores.tsx": "faturas do plano, da plataforma",
    "lib/avisos/avisos-por-email.server.ts": "aviso de segurança da conta, sem loja",
    "lib/conta/passkeys-aviso.server.ts": "aviso de segurança da conta, sem loja",
    "lib/financeiro/billing/aviso-pagamento-desfeito.server.ts": "cobrança do plano",
    "lib/financeiro/billing/checkout-do-plano.server.ts": "cobrança do plano",
    "lib/financeiro/billing/devolucao-do-plano.server.ts": "cobrança do plano",
    "lib/financeiro/billing/lembretes-cobranca.server.ts": "cobrança do plano",
    "lib/lgpd/datas.ts": "pedidos LGPD, da plataforma",
    "lib/loja/tem-horario-pagina.ts": "busca em várias lojas: o dia escolhido é o da plataforma",
    "lib/loja/tem-horario.ts": "busca em várias lojas: o dia escolhido é o da plataforma",
    "lib/sofia/sofia-texto-base.ts": "troca o fuso escrito no texto padrão pelo da loja",
    "lib/sofia/sofia-relationship-dashboard.functions.ts": "painel da plataforma",
    "lib/plataforma/licencas.server.ts": "contagem de licenças, painel da plataforma",
    "lib/plataforma/licencas.ts": "prazo do excesso, painel da plataforma",
    "lib/sofia/teto-da-ia.ts": "teto mensal da IA, da plataforma",
    "lib/sofia/ai/modelo-indisponivel.server.ts": "aviso diário da plataforma, sem loja",
    "routes/_authenticated/platform.contestacoes.tsx": "painel da plataforma",
    "routes/_authenticated/platform.denuncias.tsx": "painel da plataforma",
    "routes/_authenticated/platform.destaques.tsx": "painel da plataforma",
    "routes/_authenticated/platform.exclusoes.tsx": "painel da plataforma",
    "lib/plataforma/custos-de-ia.server.ts": "meses dos custos, painel da plataforma",
    "routes/_authenticated/platform.remocoes-do-catalogo.tsx": "painel da plataforma",
    "routes/_authenticated/platform.comunicados.tsx": "painel da plataforma",
    "components/comunicados/formulario-do-comunicado.tsx": "painel da plataforma",
    "lib/plataforma/comunicado-formulario.ts":
      "comunicado escrito na hora de Brasília pela plataforma",
    "routes/api/sofia/chat.ts": "conversa da plataforma, sem loja",
  },
  // data formatada sem timeZone: sai no relógio de quem olha
  "relogio-do-aparelho": {
    "components/app/minhas-confirmacoes.tsx": "perfil do cliente: o dia no relógio de quem lê",
    "components/conta/acessos-do-suporte.tsx": "acessos do suporte à conta, sem loja",
    "components/conta/fichas-abertas-pelo-suporte.tsx":
      "vários estabelecimentos na mesma lista; a tela diz o relógio",
    "components/conta/faixa-do-suporte.tsx": "fim do acesso, no relógio de quem está atendendo",

    "components/booking-wizard/ConfirmarNumero.tsx":
      "prazo para mandar a mensagem agora: no relógio de quem está na página",
    "components/platform/emitir-convite.tsx": "painel da plataforma",
    "components/ui/calendar.tsx": "dia de calendário do seletor",
    "lib/cliente/fuso-da-loja.ts": "lê o fuso do aparelho",
    "lib/conta/passkeys-tela.ts": "chaves de acesso da conta, sem loja",
    "routes/_authenticated/admin/blog.tsx": "blog da plataforma",
    "routes/_authenticated/platform.barbershops.tsx": "painel da plataforma",
    "routes/_authenticated/platform.billing.tsx": "painel da plataforma",
    "routes/_authenticated/platform.customer-success.tsx": "painel da plataforma",
    "routes/_authenticated/platform.errors.tsx": "painel da plataforma",
    "routes/_authenticated/platform.health.tsx": "painel da plataforma",
    "routes/_authenticated/platform.imports.tsx": "painel da plataforma",
    "routes/_authenticated/platform.notifications.tsx": "painel da plataforma",
    "routes/_authenticated/platform.security.tsx": "painel da plataforma",
    "routes/_authenticated/platform.sofia-qualidade.tsx": "painel da plataforma",
    "routes/_authenticated/platform.sofia-recomendacoes.tsx": "painel da plataforma",
    "routes/_authenticated/platform.sofia.tsx": "painel da plataforma",
    "routes/_authenticated/platform.users.tsx": "painel da plataforma",
    "routes/ativar.$token.tsx": "convite da plataforma",
    "routes/index.tsx": "novidades publicadas na página inicial",
  },
  // getDay(), getDate(), setHours()...: dependem do relógio de quem roda
  "data-de-calendario": {
    "components/booking-wizard/BookingWizardSteps.tsx": "dias ao meio-dia (hojeNoFuso)",
    "components/booking-wizard/decisoes-do-assistente.ts": "dias ao meio-dia (hojeNoFuso)",
    "components/booking-wizard/horarios-adiantados.ts": "dias ao meio-dia (hojeNoFuso)",
    "components/public/public-footer.tsx": "ano do rodapé",
    "lib/comum/data-do-rascunho.ts": "dias ao meio-dia",
    "lib/comum/datetime.ts": "dias ao meio-dia",
    "lib/lgpd/arquivo-do-titular.ts": "nome do arquivo baixado, no dia de quem baixa",
    "routes/agendar.$shopSlug.tsx": "dias ao meio-dia (hojeNoFuso)",
  },
  // import comum do date-fns, que formata e lê no relógio do aparelho
  "biblioteca-de-data": {
    "components/agenda/agenda-side-panel.tsx": "dia clicado no calendário",
    "components/booking-wizard/BookingProgress.tsx": "dia escolhido, ao meio-dia",
    "components/booking-wizard/BookingWizardSteps.tsx": "dias ao meio-dia (hojeNoFuso)",
    "components/booking-wizard/horarios-adiantados.ts": "dias ao meio-dia (hojeNoFuso)",
    "routes/agendar.$shopSlug.tsx": "dias ao meio-dia (hojeNoFuso)",
    "routes/_authenticated/admin/assinaturas.tsx": "vencimento: data pura, ao meio-dia",
  },
  // dayjs, luxon, moment..., ou o date-fns por import(), require() e reexportação: a regra do format() não os alcança
  "outra-biblioteca-de-data": {},
  // parâmetro ou propriedade de fuso com padrão ou que dá para esquecer
  "fuso-opcional": {
    "routes/api/public/evolution-webhook/$instanceId.ts":
      "resposta do banco, conferida antes do uso",
    "lib/comum/datetime.ts": "fusoValido: é quem trata o fuso ausente",
    "lib/cliente/fuso-da-loja.ts": "loja não lida: vale o relógio do aparelho, nunca Brasília",
    "lib/comum/data-do-rascunho.ts": "sem fuso, o rascunho não pula para a confirmação",
    "lib/atendimento/pedidos-de-avaliacao.ts": "sem fuso, o pedido não sai",
    "lib/availability.server.ts": "omitido, o motor lê a loja; vazio, não oferece horário",
    "lib/google/google-calendar.server.ts": "evento do Google, conferido antes do uso",
    "lib/sofia/sofia-briefing-builder.server.ts": "sem fuso, a Sofia não fala de hoje",
  },
};

const NOME_DE_FUSO = /^(fuso|fusoDaLoja|tz|timezone|timeZone)$/;
const PARTES = /^(get|set)(Hours|Minutes|Day|Date|Month|FullYear)$/;
const BIBLIOTECA_DE_DATA =
  /^(date-fns(?!\/locale(\/|$))|@date-fns|dayjs|luxon|moment|@js-joda|@js-temporal|@internationalized\/date)(-|\/|$)/;
// letras de hora e de fuso nos formatos do date-fns
const FORMATO_COM_HORA = /[abBhHkKmsSpXxOztT]/;
const OPCOES_DE_DATA = /day|month|year|hour|minute|weekday|dateStyle|timeStyle/;

/** Está na forma de uma resposta lida com `as { ... }`? Ali a coluna pode faltar, e quem lê confere. */
function lidoComAs(no: ts.Node): boolean {
  for (let n = no.parent; n; n = n.parent) {
    if (ts.isAsExpression(n)) return true;
    if (!ts.isTypeNode(n) && !ts.isPropertySignature(n)) return false;
  }
  return false;
}

/** Texto do módulo em `import`, `export ... from`, `import x = require()`, `import()` e `require()`. */
function moduloPedido(no: ts.Node): string | null {
  let alvo: ts.Node | undefined;
  if (ts.isImportDeclaration(no) || ts.isExportDeclaration(no)) alvo = no.moduleSpecifier;
  else if (ts.isExternalModuleReference(no)) alvo = no.expression;
  else if (
    ts.isCallExpression(no) &&
    (no.expression.kind === ts.SyntaxKind.ImportKeyword || no.expression.getText() === "require")
  )
    alvo = no.arguments[0];
  return alvo && ts.isStringLiteralLike(alvo) ? alvo.text : null;
}

/** format() do date-fns com hora no formato, formato que não dá para ler, ou instante lido ali mesmo. */
function formataInstante(chamada: ts.CallExpression): boolean {
  const [data, formato] = chamada.arguments;
  if (!data || !formato || !ts.isStringLiteralLike(formato)) return true;
  // o que está entre aspas simples é texto, não formato
  if (FORMATO_COM_HORA.test(formato.text.replace(/'[^']*'/g, ""))) return true;
  return (
    (ts.isNewExpression(data) && (data.arguments?.length ?? 0) < 2) ||
    /^(\w+\.)?(parseISO|toDate)\(/.test(data.getText())
  );
}

/** As regras que um arquivo quebra, com a linha. */
function infracoes(nome: string, texto: string): Array<{ regra: Regra; linha: number }> {
  const fonte = ts.createSourceFile(
    nome,
    texto,
    ts.ScriptTarget.Latest,
    true,
    nome.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const achadas: Array<{ regra: Regra; linha: number }> = [];
  const anotar = (regra: Regra, no: ts.Node) =>
    achadas.push({
      regra,
      linha: fonte.getLineAndCharacterOfPosition(no.getStart()).line + 1,
    });
  // como o arquivo chama o format() do date-fns
  const formatadores = new Set<string>();
  const visitar = (no: ts.Node): void => {
    const modulo = moduloPedido(no) ?? "";
    const daBiblioteca = BIBLIOTECA_DE_DATA.test(modulo);
    if (daBiblioteca)
      anotar(
        ts.isImportDeclaration(no) && /^date-fns(\/|$)/.test(modulo)
          ? "biblioteca-de-data"
          : "outra-biblioteca-de-data",
        no,
      );
    if (ts.isImportDeclaration(no)) {
      const nomes = no.importClause?.namedBindings;
      if (daBiblioteca && nomes) {
        if (ts.isNamespaceImport(nomes)) formatadores.add(`${nomes.name.text}.format`);
        else
          for (const e of nomes.elements)
            if ((e.propertyName ?? e.name).text === "format") formatadores.add(e.name.text);
      }
      // importar com outro nome esconderia o uso
      if (nomes && ts.isNamedImports(nomes))
        for (const e of nomes.elements)
          if (e.propertyName && /^(FUSO_PLATAFORMA|DEFAULT_TZ)$/.test(e.propertyName.getText()))
            anotar("relogio-da-plataforma", e);
      return;
    }
    if (
      (ts.isIdentifier(no) && /^(FUSO_PLATAFORMA|DEFAULT_TZ)$/.test(no.text)) ||
      (ts.isStringLiteralLike(no) && no.text === "America/Sao_Paulo") ||
      ((ts.isTemplateHead(no) || ts.isTemplateMiddleOrTemplateTail(no)) &&
        no.text.includes("America/Sao_Paulo"))
    )
      anotar("relogio-da-plataforma", no);
    if (
      (ts.isParameter(no) || ts.isPropertySignature(no) || ts.isBindingElement(no)) &&
      ts.isIdentifier(no.name) &&
      NOME_DE_FUSO.test(no.name.text) &&
      !lidoComAs(no) &&
      ((!ts.isBindingElement(no) && no.questionToken) ||
        (!ts.isBindingElement(no) && /\bundefined\b/.test(no.type?.getText() ?? "")) ||
        (!ts.isPropertySignature(no) && no.initializer))
    )
      anotar("fuso-opcional", no);
    if (ts.isCallExpression(no) && formatadores.has(no.expression.getText()) && formataInstante(no))
      anotar("relogio-do-aparelho", no);
    if (
      (ts.isCallExpression(no) || ts.isNewExpression(no)) &&
      ts.isPropertyAccessExpression(no.expression)
    ) {
      const metodo = no.expression.name.text;
      const opcoes = no.arguments?.[1]?.getText() ?? "";
      const comFuso = /timeZone/.test(no.arguments?.[1] ? opcoes : "");
      const deData =
        /^toLocale(Date|Time)String$/.test(metodo) ||
        metodo === "DateTimeFormat" ||
        (metodo === "toLocaleString" &&
          (/new Date\(|\.date$/.test(no.expression.expression.getText()) ||
            /^date$/.test(no.expression.expression.getText()) ||
            OPCOES_DE_DATA.test(opcoes) ||
            // opções vindas de fora da chamada: não dá para ver o fuso
            (!!no.arguments?.[1] && !ts.isObjectLiteralExpression(no.arguments[1]))));
      if (deData && !comFuso) anotar("relogio-do-aparelho", no);
      if (PARTES.test(metodo)) anotar("data-de-calendario", no);
    }
    ts.forEachChild(no, visitar);
  };
  visitar(fonte);
  return achadas;
}

function arquivos(pasta: string): string[] {
  return readdirSync(pasta, { withFileTypes: true }).flatMap((e) => {
    const caminho = join(pasta, e.name);
    if (e.isDirectory()) return arquivos(caminho);
    return /\.tsx?$/.test(e.name) ? [caminho] : [];
  });
}

describe("fechadura do fuso", () => {
  it("nenhum arquivo do src escapa do relógio da loja fora da lista, e a lista não tem sobra", () => {
    const usadas = new Set<string>();
    const fora: string[] = [];
    for (const caminho of arquivos(RAIZ)) {
      const nome = relative(RAIZ, caminho).replaceAll("\\", "/");
      // arquivos gerados
      if (nome === "integrations/supabase/types.ts" || nome === "routeTree.gen.ts") continue;
      for (const { regra, linha } of infracoes(nome, readFileSync(caminho, "utf8"))) {
        if (nome in EXCECOES[regra]) usadas.add(`${regra}: ${nome}`);
        else fora.push(`${regra}: src/${nome}:${linha}`);
      }
    }
    expect(fora).toEqual([]);
    const listadas = Object.entries(EXCECOES).flatMap(([regra, lista]) =>
      Object.keys(lista).map((nome) => `${regra}: ${nome}`),
    );
    expect(listadas.filter((l) => !usadas.has(l))).toEqual([]);
  }, 60_000);

  it.each<[Regra, string]>([
    ["relogio-da-plataforma", 'const h = horarioNaLoja(i, "America/Sao_Paulo");'],
    ["relogio-da-plataforma", "const f = shop?.timezone ?? FUSO_PLATAFORMA;"],
    ["relogio-da-plataforma", "const f = shop.timezone || DEFAULT_TZ;"],
    ["relogio-do-aparelho", 'new Date(i).toLocaleTimeString("pt-BR");'],
    ["relogio-do-aparelho", 'new Date(i).toLocaleString("pt-BR", { hour: "2-digit" });'],
    ["relogio-do-aparelho", 'new Intl.DateTimeFormat("pt-BR", { day: "2-digit" });'],
    ["data-de-calendario", "const d = new Date(i).getDay();"],
    ["data-de-calendario", "agora.setHours(0, 0, 0, 0);"],
    ["fuso-opcional", "function hora(i: string, fuso?: string) {}"],
    ["fuso-opcional", 'function hora(i: string, tz: string = "UTC") {}'],
    ["fuso-opcional", "function Tela({ fuso = padrao }: { fuso: string }) {}"],
    ["fuso-opcional", "type Props = { fuso?: string };"],
    ["fuso-opcional", "type Props = { fuso: string | undefined };"],
    ["relogio-da-plataforma", 'import { DEFAULT_TZ as TZ } from "@/lib/comum/datetime";'],
    ["relogio-do-aparelho", 'i.toLocaleString("pt-BR", OPCOES);'],
    ["biblioteca-de-data", 'import { format } from "date-fns";'],
    ["biblioteca-de-data", 'import { parseISO } from "date-fns/parseISO";'],
    ["outra-biblioteca-de-data", 'import { formatInTimeZone } from "date-fns-tz";'],
    ["outra-biblioteca-de-data", 'import { TZDate } from "@date-fns/tz";'],
    ["outra-biblioteca-de-data", 'import dayjs from "dayjs";'],
    ["outra-biblioteca-de-data", 'import utc from "dayjs/plugin/utc";'],
    ["outra-biblioteca-de-data", 'import { DateTime } from "luxon";'],
    ["outra-biblioteca-de-data", 'import moment from "moment-timezone";'],
    ["outra-biblioteca-de-data", 'export { format } from "date-fns";'],
    ["outra-biblioteca-de-data", 'const { format } = await import("date-fns");'],
    ["outra-biblioteca-de-data", 'const moment = require("moment");'],
    ["outra-biblioteca-de-data", 'import df = require("date-fns");'],
  ])("pega %s em: %s", (regra, codigo) => {
    expect(infracoes("exemplo.tsx", codigo).map((i) => i.regra)).toEqual([regra]);
  });

  it.each([
    "function hora(i: string, fuso: string) {}",
    'new Date(i).toLocaleDateString("pt-BR", { timeZone: fuso });',
    'const n = total.toLocaleString("pt-BR");',
    "const d = data.getUTCDay();",
    "const f = (loja as { timezone?: string | null } | null)?.timezone;",
    'import { ptBR } from "date-fns/locale";',
    'import { ptBR } from "date-fns/locale/pt-BR";',
    'import { momentoDaLoja } from "@/lib/moment";',
  ])("não acusa: %s", (codigo) => {
    expect(infracoes("exemplo.ts", codigo)).toEqual([]);
  });

  // a exceção do arquivo vale para dia de calendário; hora e instante continuam barrados
  const noArquivoListado = (codigo: string, importacao = "{ format }") =>
    infracoes("exemplo.ts", `import ${importacao} from "date-fns";\n${codigo}`)
      .filter((i) => i.regra !== "biblioteca-de-data")
      .map((i) => i.regra);

  it.each([
    'format(inicio, "HH:mm");',
    "format(inicio, \"d 'às' HH:mm\");",
    'format(inicio, "Pp");',
    "format(inicio, FORMATO);",
    'format(new Date(a.starts_at), "dd/MM/yyyy");',
    'format(new Date(), "yyyy-MM-dd");',
    'format(parseISO(a.starts_at), "dd/MM/yyyy");',
  ])("arquivo listado: pega %s", (codigo) => {
    expect(noArquivoListado(codigo)).toEqual(["relogio-do-aparelho"]);
  });

  it("arquivo listado: pega o format com outro nome", () => {
    expect(noArquivoListado('f(i, "HH:mm");', "{ format as f }")).toEqual(["relogio-do-aparelho"]);
    expect(noArquivoListado('df.format(i, "HH:mm");', "* as df")).toEqual(["relogio-do-aparelho"]);
  });

  it.each([
    "format(dia, \"EEEE, d 'de' MMMM\", { locale: ptBR });",
    "format(dia, \"dd 'de' MMMM, yyyy\");",
    'format(new Date(ano, mes - 1, dia, 12), "yyyy-MM-dd");',
  ])("arquivo listado: aceita %s", (codigo) => {
    expect(noArquivoListado(codigo)).toEqual([]);
  });
});
