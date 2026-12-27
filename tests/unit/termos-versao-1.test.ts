import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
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
