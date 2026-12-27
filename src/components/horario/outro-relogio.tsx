import { outroRelogio } from "@/lib/cliente/fuso-da-loja";
import { formatTimeBR } from "@/lib/comum/format";

/**
 * Para o cliente que está em outro relógio que não o da loja. Quem está no mesmo não vê nada.
 *
 * NoSeuAparelho: a linha embaixo de um horário marcado. ExemploDoRelogio: em cima da grade de horários
 * livres, com o primeiro deles de exemplo ("09:00 na loja são 10:00 no seu aparelho").
 */
export function NoSeuAparelho({ inicio, fuso }: { inicio: string | Date; fuso: string }) {
  const outro = outroRelogio(inicio, fuso);
  if (!outro) return null;
  return (
    <p className="mt-1 text-sm tabular-nums text-muted-foreground">
      {outro.noAparelho} no seu aparelho
    </p>
  );
}

export function ExemploDoRelogio({
  inicio,
  fuso,
}: {
  /** o primeiro horário livre da grade; sem ele não há o que comparar */
  inicio: string | Date | undefined;
  fuso: string;
}) {
  const outro = inicio ? outroRelogio(inicio, fuso) : null;
  if (!inicio || !outro) return null;
  return (
    <p className="text-sm tabular-nums text-muted-foreground first-letter:uppercase">
      {outro.daLoja}: {formatTimeBR(inicio, fuso)} no estabelecimento são {outro.noAparelho} no seu
      aparelho.
    </p>
  );
}
