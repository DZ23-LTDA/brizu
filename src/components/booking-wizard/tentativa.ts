/**
 * Identidade da tentativa em curso. Quem dispara uma consulta chama `iniciar()`
 * e, antes de mexer em tela, rascunho ou aviso com a resposta, pergunta se a
 * tentativa ainda é a atual: uma resposta atrasada de uma escolha que a pessoa
 * já trocou (ou abandonou) é descartada.
 */
export function criarTentativa() {
  let atual = 0;
  return {
    iniciar(): () => boolean {
      const esta = ++atual;
      return () => esta === atual;
    },
    /** Voltar, trocar de loja ou sair da tela: nenhuma resposta pendente vale. */
    invalidar(): void {
      atual += 1;
    },
  };
}
