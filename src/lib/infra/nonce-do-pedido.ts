/**
 * O código da CSP deste pedido (R64): só o script que o traz roda na página.
 *
 * O servidor (src/server.ts) sorteia um por resposta e registra aqui como lê-lo; o
 * roteador o entrega ao TanStack (`ssr.nonce`), que o põe em todo script que ele
 * escreve. No navegador ninguém registra nada: o próprio TanStack recupera o código
 * da página. Fica fora de um arquivo .server porque o roteador vai para os dois lados.
 */
let ler: () => string | undefined = () => undefined;

export function registrarNonceDoPedido(leitor: () => string | undefined): void {
  ler = leitor;
}

export const nonceDoPedido = (): string | undefined => ler();
