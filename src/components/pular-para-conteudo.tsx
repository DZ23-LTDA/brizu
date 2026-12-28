/** Alvo do link de pular: o `<main>` da área logada, com `tabIndex={-1}`. */
export const ID_DO_CONTEUDO = "conteudo";
/** A tela inteira, abaixo dos avisos da conta: o alvo onde não há menu (cadastro, exclusão da conta). */
export const ID_DA_TELA = "tela";

/**
 * Primeiro item focável da área logada: quem usa teclado não atravessa os avisos nem o menu a cada tela.
 * Só aparece com o foco. Não mexe no endereço (o roteador não recarrega a rota).
 */
export function PularParaConteudo() {
  return (
    <a
      href={`#${ID_DA_TELA}`}
      onClick={(e) => {
        e.preventDefault();
        (document.getElementById(ID_DO_CONTEUDO) ?? document.getElementById(ID_DA_TELA))?.focus();
      }}
      className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:bg-gold focus:px-4 focus:py-2 focus:font-bold focus:text-gold-foreground"
    >
      Pular para o conteúdo
    </a>
  );
}
