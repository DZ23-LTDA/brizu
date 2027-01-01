/**
 * O arquivo do cupom no aparelho: baixar ou compartilhar. No app (Capacitor) a página não consegue salvar um
 * arquivo gerado nela, então lá só o compartilhar do aparelho vale; sem ele, diz isso em vez de fingir que salvou.
 */
export type ResultadoDoArquivo =
  | "baixado"
  | "compartilhado"
  | "cancelado"
  | "sem-compartilhar"
  | "falhou-compartilhar"
  | "no-app";

const TIPO = "application/pdf";

export function baixarPdf(nome: string, bytes: Uint8Array<ArrayBuffer>): "baixado" | "no-app" {
  if (document.documentElement.hasAttribute("data-app-nativo")) return "no-app";
  const url = URL.createObjectURL(new Blob([bytes], { type: TIPO }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nome;
  a.click();
  // alguns navegadores de celular ainda estão lendo o arquivo quando o click volta
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return "baixado";
}

/** Sem compartilhamento de arquivo no aparelho, ou se ele falhar, baixa. */
export async function compartilharPdf(
  nome: string,
  titulo: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<ResultadoDoArquivo> {
  const dados = { title: titulo, files: [new File([bytes], nome, { type: TIPO })] };
  let resultado: ResultadoDoArquivo = "sem-compartilhar";
  try {
    if (typeof navigator.share === "function" && navigator.canShare?.(dados)) {
      await navigator.share(dados);
      return "compartilhado";
    }
  } catch (erro) {
    // fechar a janela de compartilhar não é erro
    if (erro instanceof Error && erro.name === "AbortError") return "cancelado";
    resultado = "falhou-compartilhar";
  }
  return baixarPdf(nome, bytes) === "no-app" ? "no-app" : resultado;
}
