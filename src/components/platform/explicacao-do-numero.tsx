/** As linhas pequenas embaixo de um número do painel da plataforma. */
export function ExplicacaoDoNumero({ linhas }: { linhas: string[] }) {
  return linhas.map((linha) => (
    <p key={linha} className="mt-1 text-xs text-muted-foreground">
      {linha}
    </p>
  ));
}
