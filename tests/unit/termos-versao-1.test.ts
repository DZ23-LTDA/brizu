import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import { blocosDosTermos, versaoEmVigor } from "@/lib/conteudo/termos";

const texto = readFileSync(
  "supabase/migrations/20261124003449_brizu_aceite_dos_termos.sql",
  "utf8",
).split("$termos$")[1]!;

/**
 * O aceite prova o texto que a pessoa leu. A versão 1 é o que estava escrito em /termos desde 21/06/2026, palavra por palavra:
 * a conferência com a página foi feita quando o texto saiu do código para o banco (20261124003449), e o resumo a mantém.
 */
it("a versão 1 dos termos não muda", () => {
  expect(createHash("sha256").update(texto).digest("hex")).toBe(
    "ff7dec8a8863114729a81be56ac116c3a50f632e7144fa7c5d75ebcb1ebf4763",
  );
  const blocos = blocosDosTermos(texto);
  expect(blocos.filter((b) => b.titulo).map((b) => b.texto)).toEqual([
    "1. Aceitação",
    "2. Cadastro e conta",
    "3. Planos e pagamentos",
    "4. Uso aceitável",
    "5. Disponibilidade",
    "6. Limitação de responsabilidade",
    "7. Alterações",
    "8. Foro",
  ]);
  expect(blocos).toHaveLength(16);
});

it("em vigor é a última que já vale; a publicada para depois ainda não", () => {
  const v = (numero: number, vale_desde: string) => ({ numero, vale_desde, resumo: "" });
  const versoes = [v(3, "2027-03-01T00:00:00Z"), v(2, "2027-01-01T00:00:00Z"), v(1, "2026-06-21")];
  expect(versaoEmVigor(versoes, Date.parse("2027-02-01T00:00:00Z"))).toBe(2);
  expect(versaoEmVigor(versoes, Date.parse("2027-03-01T00:00:00Z"))).toBe(3);
  expect(versaoEmVigor([], 0)).toBe(0);
});

it("texto com marcação de página sai como texto, e não some", () => {
  expect(blocosDosTermos("## Um\r\n\r\n<script>x</script>\n\n\n##Sem espaço")).toEqual([
    { titulo: true, texto: "Um" },
    { titulo: false, texto: "<script>x</script>" },
    { titulo: false, texto: "##Sem espaço" },
  ]);
});

/** Texto legal só vai ao ar com a aprovação da dona: nenhuma migração publica versão nova, e o pré-voo acusa o que falta aprovar. */
it("nenhuma migração cria outra versão dos termos, e a trava de lançamento cobre a versão 1 e a cláusula", () => {
  const pasta = "supabase/migrations";
  const criam = readdirSync(pasta).filter((f) =>
    /INSERT INTO public\.brizu_termos_versoes|SELECT public\.brizu_publicar_termos/.test(
      readFileSync(`${pasta}/${f}`, "utf8"),
    ),
  );
  expect(criam).toEqual(["20261124003449_brizu_aceite_dos_termos.sql"]);
  // o número aposentado: a 20261124003477 recria brizu_meus_termos e apagaria o prazo
  expect(readdirSync(pasta).filter((f) => f.startsWith("20261124003450"))).toEqual([]);

  const trava = readFileSync("docs/deploy/pre-voo-migracoes.sql", "utf8")
    .split("-- 0d)")[1]!
    .split(/\n-- 1\)/)[0]!;
  expect(trava).toContain("versão 1 dos termos de uso");
  expect(trava).toContain("cláusula da contestação de cartão");
  expect(trava.match(/(null|'\d{4}-\d{2}-\d{2}')::date/g)).toHaveLength(2);
  expect(trava).toContain("BLOQUEADOR");
});

/** Prazo vencido para só a venda nova: devolver dinheiro, tratar contestação e receber falta combinada não podem perguntar. */
it("no servidor, só três arquivos perguntam se a venda online está liberada", () => {
  const usam = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f))
    .filter((f) => readFileSync(join("src", f), "utf8").includes("venda-online-liberada.server"))
    .map((f) => f.replaceAll("\\", "/"))
    .sort();
  expect(usam).toEqual([
    "lib/financeiro/cobranca-cliente.server.ts",
    "lib/financeiro/pagamento-agendamento.server.ts",
    "lib/loja/politica-publica.server.ts",
  ]);
});
