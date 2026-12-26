import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/*
 * R64: UPDATE ou DELETE feito com a sessão da pessoa passa pela RLS. Linha que a política esconde
 * simplesmente não muda: o banco responde sem erro, com zero linhas, e a tela dizia "salvo". Este teste
 * varre src e reprova toda gravação dessas que não peça de volta a linha mudada: `.select(...)` depois
 * da gravação, ou `count`, com `data` ou `count` lido (só `error` não basta, a não ser com `.single()`,
 * que devolve erro quando não há linha). Zero linhas é erro na tela.
 *
 * Limites: a varredura vê se o resultado foi pedido, não se o código o tratou direito; e reconhece o
 * cliente do servidor pelo nome (algo com "admin").
 */

/**
 * Gravações antigas ainda sem conferência, por arquivo, com o comando e a tabela. SÓ DIMINUI: gravação
 * nova confere a linha, e quem corrigir uma destas a tira da lista (exceção sobrando também reprova).
 */
const SEM_CONFERENCIA: Record<string, string[]> = {
  // Plataforma, em outra fatia da R64: cobrança.
  "src/lib/plataforma/billing-override.functions.ts": ["update subscription_overrides"],

  // Painel do estabelecimento: quem não é dono ou admin, ou plano sem escrita, vê "salvo" sem efeito (V10).
  "src/components/admin/simple-crud.tsx": ["update table as never", "delete table as never"], // editar e excluir de todas as tabelas dessa tela
  "src/components/shop/ramos-editor.tsx": ["update shops"],
  "src/components/shop/shop-reviews.tsx": [
    "update shop_reviews",
    "update shop_reviews",
    "delete shop_reviews",
  ], // resposta do dono, resposta do cliente, excluir avaliação
  "src/routes/_authenticated/admin/blog.tsx": [
    "delete blog_posts",
    "update blog_posts",
    "update blog_posts",
    "delete blog_categories",
  ],
  "src/routes/_authenticated/admin/configuracoes.tsx": [
    "update shops",
    "update no_show_rules",
    "update shops",
  ],
  "src/routes/_authenticated/admin/galeria.tsx": ["update shop_photos", "update shops"], // ordem das fotos e localização
  "src/routes/_authenticated/admin/profissionais.tsx": ["update professionals"], // desativar profissional
  "src/routes/_authenticated/admin/servicos.tsx": ["update services", "update services"],
  "src/lib/loja/professionals-core.functions.ts": ["delete professional_services"], // tirar serviço do profissional
  "src/lib/sofia/sofia-barber.functions.ts": ["update whatsapp_conversations"], // pausar a Sofia numa conversa

  // A própria pessoa na própria linha: a política deixa, o risco é a linha não existir.
  "src/routes/_authenticated/app/perfil.tsx": ["update clients"],
  "src/routes/_authenticated/professional.perfil.tsx": ["update profiles"],
  "src/routes/_authenticated/admin/preferencias.tsx": ["update profiles"],
  "src/components/admin-nav-state.ts": ["update profiles"],
  "src/components/human-alert-center.tsx": ["update profiles"],
  "src/lib/sofia/sofia-threads.functions.ts": ["delete sofia_threads"],
  "src/routes/api/sofia/chat.ts": ["update sofia_threads"], // só a data da conversa; nada é dito à pessoa
};

/** Funções que recebem a resposta inteira e lançam erro sem a linha gravada. Leia a função antes de pôr aqui. */
const CONFEREM_A_RESPOSTA = ["assertAutoReplyPersistence"];

const chamada = (no: ts.Node, nomes: string[]): no is ts.CallExpression =>
  ts.isCallExpression(no) &&
  ts.isPropertyAccessExpression(no.expression) &&
  nomes.includes(no.expression.name.text);

type Achada = { linha: number; alvo: string };

/** Pontos do código com `<cliente>.from(...).update|delete(...)` pela sessão e sem a linha de volta. */
function semConferencia(nome: string, codigo: string): Achada[] {
  const tipo = nome.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const arquivo = ts.createSourceFile(nome, codigo, ts.ScriptTarget.Latest, true, tipo);
  const achadas: Achada[] = [];
  const achar = (no: ts.Node, comando: string, de: ts.CallExpression) =>
    achadas.push({
      linha: arquivo.getLineAndCharacterOfPosition(no.getStart(arquivo)).line + 1,
      alvo: `${comando} ${de.arguments[0].getText(arquivo).replace(/["'`]/g, "")}`,
    });

  const conferir = (gravacao: ts.CallExpression) => {
    const de = (gravacao.expression as ts.PropertyAccessExpression).expression;
    if (!chamada(de, ["from"])) return;
    const cliente = (de.expression as ts.PropertyAccessExpression).expression.getText(arquivo);
    if (/admin/i.test(cliente)) return;

    // update(valores, { count }) e delete({ count })
    const metodo = (gravacao.expression as ts.PropertyAccessExpression).name.text;
    const opcoes = gravacao.arguments[metodo === "delete" ? 0 : 1];
    // o que foi pedido de volta: só vale ler o campo que a gravação pediu
    const pedidos = new Set<string>();
    if (opcoes && /\bcount\s*:/.test(opcoes.getText(arquivo))) pedidos.add("count");
    let zeroEhErro = false;
    let topo: ts.Node = gravacao;
    while (
      ts.isParenthesizedExpression(topo.parent) ||
      ((ts.isPropertyAccessExpression(topo.parent) || ts.isCallExpression(topo.parent)) &&
        topo.parent.expression === topo)
    ) {
      topo = topo.parent;
      if (chamada(topo, ["select"])) pedidos.add("data");
      if (chamada(topo, ["single"])) zeroEhErro = true;
    }
    while (
      ts.isAwaitExpression(topo.parent) ||
      ts.isVoidExpression(topo.parent) ||
      ts.isParenthesizedExpression(topo.parent)
    )
      topo = topo.parent;
    // `const r = await ...` ou `r = await ...`
    const destino = ts.isVariableDeclaration(topo.parent)
      ? topo.parent.name
      : ts.isBinaryExpression(topo.parent) &&
          topo.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ? topo.parent.left
        : null;
    // só código da mesma função conta (comentário, texto ou `r.data` de outra função não): lê o campo
    // pedido ou entrega a resposta inteira a uma das que conferem
    let escopo: ts.Node = gravacao;
    while (escopo.parent && !ts.isFunctionLike(escopo)) escopo = escopo.parent;
    const lidoDepois = (variavel: string) => {
      const le = (no: ts.Node): boolean =>
        (ts.isPropertyAccessExpression(no) &&
          pedidos.has(no.name.text) &&
          no.expression.getText(arquivo).replace(/!$/, "") === variavel) ||
        (ts.isCallExpression(no) &&
          CONFEREM_A_RESPOSTA.includes(no.expression.getText(arquivo)) &&
          no.arguments.some((a) => ts.isIdentifier(a) && a.text === variavel)) ||
        (ts.forEachChild(no, le) ?? false);
      return le(escopo);
    };
    const leOPedido =
      !destino ||
      (ts.isIdentifier(destino) && lidoDepois(destino.text)) ||
      (ts.isObjectBindingPattern(destino) &&
        destino.elements.some((e) => pedidos.has((e.propertyName ?? e.name).getText(arquivo))));
    const descartada = ts.isExpressionStatement(topo.parent);
    if (pedidos.size > 0 && !descartada && (leOPedido || zeroEhErro)) return;
    achar(gravacao, metodo, de);
  };
  // `const q = cliente.from("t")` e depois `q.update(...)` escaparia da varredura, com qualquer nome de
  // cliente. Fora: o do servidor, arquivos (storage) e classes (Array.from, Buffer.from)
  const guardada = (no: ts.Node): no is ts.CallExpression => {
    if (!chamada(no, ["from"]) || !ts.isVariableDeclaration(no.parent)) return false;
    const cliente = (no.expression as ts.PropertyAccessExpression).expression.getText(arquivo);
    return !/admin/i.test(cliente) && !/^[A-Z]\w*$|\.storage$/.test(cliente);
  };
  const visitar = (no: ts.Node) => {
    if (guardada(no)) achar(no, "guardada", no);
    if (chamada(no, ["update", "delete"])) conferir(no);
    ts.forEachChild(no, visitar);
  };
  visitar(arquivo);
  return achadas;
}

describe("gravação com a sessão confere a linha mudada", () => {
  it("a varredura reprova o que diz ok sem conferir", () => {
    const ruins = [
      `await supabase.from("shops").update({ a: 1 }).eq("id", x);`,
      `const { error } = await context.supabase.from("shops").delete().eq("id", x);`,
      `const { error } = await sb.from(tabela as never).update(v as never).eq("id", x);`,
      `await supabase.from("shops").update({ a: 1 }).eq("id", x).select("id");`,
      `const { error } = await supabase.from("shops").update({ a: 1 }).eq("id", x).select("id");`,
      `const { error } = await supabase.from("shops").delete({ count: "exact" }).eq("id", x);`,
      `(await supabase.from("shops").update({ a: 1 }).eq("id", x).select("id"));`,
      `async () => { await (supabase.from("shops").update({ a: 1 }).eq("id", x).select("id")); };`,
      `const { count } = await supabase.from("shops").update({ a: 1 }).eq("id", x).select("id");`,
      `const { data } = await supabase.from("shops").delete({ count: "exact" }).eq("id", x);`,
      `const r = await supabase.from("shops").update({ a: 1 }).eq("id", x).select("id"); r.error;`,
      `const r = await supabase.from("shops").delete().eq("id", x).select("id"); // r.data`,
      `async () => { const r = await sb.from("shops").delete().eq("id", x).select("id"); }; r.data;`,
      `const r = await sb.from("shops").delete().eq("id", x).select("id"); logger.info(r);`,
      `const r = await sb.from("shops").delete().eq("id", x).select("id"); ignorar(r);`,
      `let r; r = await sb.from("shops").update(v).eq("id", x).select("id"); r.error;`,
      `const q = supabase.from("shops");`,
      `const db = context.supabase; const q = db.from("shops"); await q.update(v).eq("id", x);`,
      `void supabase.from("shops").update({ count: 1 }).eq("id", x).then(() => ok());`,
    ];
    for (const codigo of ruins) expect(semConferencia("a.ts", codigo), codigo).toHaveLength(1);
    expect(semConferencia("a.ts", ruins[0])).toEqual([{ linha: 1, alvo: "update shops" }]);
  });

  it("a varredura aceita a conferida e a do servidor", () => {
    const boas = [
      `const { data } = await supabase.from("shops").update({ a: 1 }).eq("id", x).select("id");`,
      `const { count } = await supabase.from("shops").delete({ count: "exact" }).eq("id", x);`,
      `const { count } = await supabase.from("shops").update(v, { count: "exact" }).eq("id", x);`,
      `const { data: linha, error } = await sb.from("shops").delete().eq("id", x).select("id");`,
      `const { error } = await sb.from("shops").update(v).eq("id", x).select("id").single();`,
      `const r = await supabase.from("shops").update({ a: 1 }).eq("id", x).select("id"); r.data;`,
      `const r = await sb.from("shops").update(v).eq("id", x).select("id"); assertAutoReplyPersistence(r, x);`,
      `let r; r = await sb.from("shops").update(v).eq("id", x).select("id"); r.data;`,
      `await supabaseAdmin.from("shops").update({ a: 1 }).eq("id", x);`,
      `await (await admin()).from("shops").delete().eq("id", x);`,
      `selecionados.delete(id); hash.update(texto);`,
      `const lista = Array.from(itens); const fotos = supabase.storage.from("fotos");`,
    ];
    for (const codigo of boas) expect(semConferencia("a.ts", codigo), codigo).toEqual([]);
  });

  it("src: nenhuma gravação nova sem conferência, e a lista de exceções só diminui", () => {
    const achadas: Record<string, string[]> = {};
    const onde: string[] = [];
    for (const f of readdirSync("src", { recursive: true, encoding: "utf8" })) {
      if (!/\.tsx?$/.test(f)) continue;
      const caminho = join("src", f).replaceAll("\\", "/");
      const codigo = readFileSync(caminho, "utf8");
      if (!/\.(update|delete)\(/.test(codigo)) continue;
      const restam = [...(SEM_CONFERENCIA[caminho] ?? [])];
      for (const { linha, alvo } of semConferencia(caminho, codigo)) {
        (achadas[caminho] ??= []).push(alvo);
        const i = restam.indexOf(alvo);
        if (i < 0) onde.push(`${caminho}:${linha} ${alvo}`);
        else restam.splice(i, 1);
      }
    }
    expect(onde, "peça a linha de volta (.select) e trate zero linhas como erro").toEqual([]);
    expect(achadas, "corrigiu uma? tire da lista; a ordem é a do arquivo").toEqual(SEM_CONFERENCIA);
  });
});
