/**
 * Devolve um horário reservado (hold) com novas tentativas limitadas.
 *
 * `release_hold` é idempotente; `releaseHold` devolve `true` quando liberou e
 * `false` em erro (não lança). Numa falha passageira tenta de novo, até
 * `tentativas` vezes, com espera crescente, para o horário não ficar preso até
 * expirar. Se nenhuma tentativa der certo, devolve `false` (o hold expira sozinho).
 */
export async function devolverHold(
  id: string,
  liberar: (id: string) => Promise<boolean>,
  opcoes: { tentativas?: number; esperar?: (ms: number) => Promise<void> } = {},
): Promise<boolean> {
  const pedido = opcoes.tentativas ?? 3;
  // inteiro finito entre 1 e 5 (NaN/Infinity viram o padrão 3)
  const tentativas = Number.isFinite(pedido) ? Math.min(5, Math.max(1, Math.floor(pedido))) : 3;
  const esperar = opcoes.esperar ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let vez = 1; vez <= tentativas; vez++) {
    try {
      if ((await liberar(id)) === true) return true;
    } catch {
      // falha de rede: tenta de novo abaixo
    }
    if (vez < tentativas) {
      try {
        await esperar(1_000 * vez);
      } catch {
        // espera que falhou não interrompe as tentativas
      }
    }
  }
  return false;
}
