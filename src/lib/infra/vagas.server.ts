/**
 * Limite de trabalhos pesados ao mesmo tempo neste processo. O limite por minuto não segura o pico de memória: sessenta
 * pedidos no mesmo segundo cabem nele. Quem passa espera a vez; fila cheia ou pessoa com pedidos demais é recusada.
 */
export function criarVagas(regra: { aoMesmoTempo: number; porPessoa: number; naFila: number }) {
  let ocupadas = 0;
  const fila: Array<() => void> = [];
  const daPessoa = new Map<string, number>();

  /** `null`: sem lugar. */
  return async function comVaga<T>(pessoa: string, trabalho: () => Promise<T>): Promise<T | null> {
    const dela = daPessoa.get(pessoa) ?? 0;
    const cheio = ocupadas >= regra.aoMesmoTempo;
    if (dela >= regra.porPessoa || (cheio && fila.length >= regra.naFila)) return null;
    daPessoa.set(pessoa, dela + 1);
    try {
      // quem sai passa a vaga direto ao próximo: a conta não muda
      if (cheio) await new Promise<void>((vez) => fila.push(vez));
      else ocupadas++;
      try {
        return await trabalho();
      } finally {
        const proximo = fila.shift();
        if (proximo) proximo();
        else ocupadas--;
      }
    } finally {
      const restam = daPessoa.get(pessoa)! - 1;
      if (restam) daPessoa.set(pessoa, restam);
      else daPessoa.delete(pessoa);
    }
  };
}

/** Arquivo do WhatsApp: cada vídeo no teto passa de 100 MB de memória enquanto é aberto e limpo. Fila curta: ninguém espera minutos. */
export const vagaParaAbrirArquivo = criarVagas({ aoMesmoTempo: 3, porPessoa: 2, naFila: 6 });
