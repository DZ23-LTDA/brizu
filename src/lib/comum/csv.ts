/**
 * O gerador de CSV do Brizu: todo CSV passa por aqui (tests/unit/csv.test.ts confere).
 *
 * Nome, observação e telefone são digitados por outras pessoas (o cliente escolhe o próprio nome), e a planilha
 * executa como fórmula a célula que começa com = + - ou @. Todo TEXTO assim ganha um apóstrofo na frente, que a
 * planilha mostra como texto. Vale também depois de um separador dentro do texto: aberto com o separador do
 * outro idioma, o arquivo quebra ali. Número de verdade (tipo number) sai como está.
 */
export type CelulaCsv = string | number | null | undefined;

const INICIO_DE_FORMULA = /(^|[;,\t\r\n])([\s"]*)([=+\-@\uFF1D\uFF0B\uFF0D\uFF20])/g;

function celula(valor: CelulaCsv): string {
  if (valor === null || valor === undefined) return "";
  if (typeof valor === "number") return String(valor);
  const texto = valor.replace(INICIO_DE_FORMULA, "$1$2'$3");
  return /[";,\t\r\n]/.test(texto) ? `"${texto.replaceAll('"', '""')}"` : texto;
}

/** As linhas (a primeira é o cabeçalho) em CSV, com BOM: sem ele o Excel quebra os acentos. */
export function gerarCsv(linhas: readonly (readonly CelulaCsv[])[], separador: ";" | "," = ";") {
  return `\uFEFF${linhas.map((linha) => linha.map(celula).join(separador)).join("\r\n")}\r\n`;
}

/** Baixa o CSV no navegador. */
export function baixarCsv(nome: string, csv: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nome;
  a.click();
  URL.revokeObjectURL(url);
}
