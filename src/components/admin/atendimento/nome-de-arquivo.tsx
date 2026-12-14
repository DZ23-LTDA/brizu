import { nomeEncurtado } from "./nome-encurtado";

/**
 * Nome de arquivo na tela: o trecho visível vai encurtado; o leitor de tela
 * lê o nome inteiro (texto sr-only), e o `title` mostra o nome inteiro ao passar o mouse.
 */
export function NomeDoArquivo({ nome }: { nome: string }) {
  return (
    <span title={nome}>
      <span aria-hidden="true">{nomeEncurtado(nome)}</span>
      <span className="sr-only">{nome}</span>
    </span>
  );
}
