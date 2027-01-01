/**
 * Specs cuja URL carrega um token VÁLIDO (check-in, convite): o erro de uma falha vai para o relatório
 * e para o log, então o token é trocado por <token> na mensagem e na pilha, e o erro novo não leva o
 * original em `cause`. Os arquivos desses specs também desligam trace, vídeo e captura de tela (a URL
 * apareceria neles); isso é feito no topo de cada arquivo, porque test.use não vale dentro de describe.
 */
export async function semToken<T>(segredos: string[], corpo: () => Promise<T>): Promise<T> {
  try {
    return await corpo();
  } catch (erro) {
    const limpar = (texto: string) =>
      segredos.reduce((t, s) => (s ? t.split(s).join("<token>") : t), texto);
    const original = erro instanceof Error ? erro : new Error(String(erro));
    const novo = new Error(limpar(original.message));
    novo.name = original.name;
    novo.stack = limpar(original.stack ?? original.message);
    throw novo;
  }
}
