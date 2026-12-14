import { nomeEncurtado } from "./nome-encurtado";

/**
 * Nome de arquivo na tela. Nome que cabe inteiro vai como texto comum (o aviso
 * fica com uma frase só). Nome cortado: o trecho visível fica fora da leitura do
 * leitor de tela, que lê o nome inteiro (texto sr-only); o `title` mostra o nome inteiro.
 */
export function NomeDoArquivo({ nome }: { nome: string }) {
  const curto = nomeEncurtado(nome);
  if (curto === nome) return <>{nome}</>;
  return (
    <span title={nome}>
      <span aria-hidden="true">{curto}</span>
      <span className="sr-only">{nome}</span>
    </span>
  );
}
