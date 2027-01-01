/**
 * Erro cuja mensagem já é a frase certa para a tela (em português, sem detalhe técnico).
 * O ConfirmarAcao a mostra como está; qualquer outro erro passa por mensagemDeErroParaTela.
 */
export class ErroComMensagemPronta extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ErroComMensagemPronta";
  }
}
