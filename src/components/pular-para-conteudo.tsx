/** Alvo do link de pular: o `<main>` da área logada. Sem ele nem a tela, vale o primeiro `<main>` da página. */
export const ID_DO_CONTEUDO = "conteudo";
/** A tela inteira, abaixo dos avisos da conta: o alvo onde não há menu (cadastro, exclusão da conta). */
export const ID_DA_TELA = "tela";

/**
 * Primeiro item focável da tela: quem usa teclado não atravessa os avisos, o cabeçalho nem o menu a cada página.
 * Só aparece com o foco. Não mexe no endereço (o roteador não recarrega a rota).
 */
export function PularParaConteudo() {
  return (
    <a
      href={`#${ID_DA_TELA}`}
      onClick={(e) => {
        e.preventDefault();
        const alvo =
          document.getElementById(ID_DO_CONTEUDO) ??
          document.getElementById(ID_DA_TELA) ??
          document.querySelector<HTMLElement>("main");
        if (!alvo) return;
        if (!alvo.hasAttribute("tabindex")) alvo.tabIndex = -1;
        alvo.focus();
      }}
      className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[61] focus:rounded-md focus:bg-gold focus:px-4 focus:py-2 focus:font-bold focus:text-gold-foreground"
    >
      Pular para o conteúdo
    </a>
  );
}
