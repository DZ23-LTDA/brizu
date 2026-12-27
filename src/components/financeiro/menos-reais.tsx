/** Valor que sai, com o sinal à vista e "menos" dito pelo leitor de tela, que costuma pular o "−". */
export function MenosReais({ children }: { children: string }) {
  return (
    <span>
      <span aria-hidden="true">− </span>
      <span className="sr-only">menos </span>
      {children}
    </span>
  );
}
