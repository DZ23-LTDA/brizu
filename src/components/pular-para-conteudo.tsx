/** Alvo do link de pular: o `<main>` da área logada, com `tabIndex={-1}`. */
export const ID_DO_CONTEUDO = "conteudo";

/**
 * Primeiro item focável da área: quem usa teclado não atravessa o menu a cada tela.
 * Só aparece com o foco. Não mexe no endereço (o roteador não recarrega a rota).
 */
export function PularParaConteudo() {
  return (
    <a
      href={`#${ID_DO_CONTEUDO}`}
      onClick={(e) => {
        e.preventDefault();
        document.getElementById(ID_DO_CONTEUDO)?.focus();
      }}
      className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:bg-gold focus:px-4 focus:py-2 focus:font-bold focus:text-gold-foreground"
    >
      Pular para o conteúdo
    </a>
  );
}
