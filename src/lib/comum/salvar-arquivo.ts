/** Salva um arquivo no aparelho de quem está usando. */
export function salvarArquivo(conteudo: Blob, nome: string): void {
  const url = URL.createObjectURL(conteudo);
  const a = document.createElement("a");
  a.href = url;
  a.download = nome;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // o navegador do celular pode ler o link depois do clique: solta só em seguida
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
