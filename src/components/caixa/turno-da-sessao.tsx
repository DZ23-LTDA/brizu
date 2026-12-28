import { dataPuraBR, formatCents } from "@/lib/comum/format";
import {
  fraseDaDiferenca,
  nomeOu,
  type DiaDoCaixa,
  type Turno,
} from "@/lib/financeiro/turnos-do-caixa";

/** De quem é o turno, quem contou e o que ficou registrado. O que a pessoa não pode ver não vem do banco. */
export function TurnoDaSessao({ turno }: { turno: Turno }) {
  const dono = nomeOu(turno.de_quem);
  const { passagem } = turno;
  return (
    <div className="space-y-1 text-sm text-muted-foreground">
      <p>
        Turno de {dono}.
        {!turno.aberto && turno.contado_por ? ` Quem contou: ${turno.contado_por}.` : ""}
      </p>
      {turno.de_outro_dia && (
        <p className="text-status-aviso-fg">
          Este turno começou em {dataPuraBR(turno.dia)} e continua aberto.
        </p>
      )}
      {turno.aguarda && (
        <p className="text-status-aviso-fg">
          {turno.aberto
            ? `Falta ${dono} conferir o dinheiro.`
            : `${dono} não conferiu o dinheiro que recebeu.`}
        </p>
      )}
      {turno.explicacao && <p>Explicação: {turno.explicacao}</p>}
      {(turno.contagens ?? 0) > 1 && turno.primeira_contagem_cents !== null && (
        <p>
          Contou {turno.contagens} vezes. Na primeira, {formatCents(turno.primeira_contagem_cents)}.
        </p>
      )}
      {passagem && passagem.contado_cents !== passagem.esperado_cents && (
        <p>
          Diferença na passagem: contou {formatCents(passagem.contado_cents)} e o esperado era{" "}
          {formatCents(passagem.esperado_cents)}.{" "}
          {fraseDaDiferenca(passagem.contado_cents - passagem.esperado_cents)} Não foi atribuída a
          ninguém.
        </p>
      )}
    </div>
  );
}

/** A soma do dia, para a gestão. Com um turno só, a diferença dele já diz tudo. */
export function SomaDoDia({ dia }: { dia: DiaDoCaixa }) {
  const total = dia.fechados + dia.abertos;
  if (total < 2) return null;
  const frase = fraseDaDiferenca(dia.diferenca_cents + dia.passagem_cents);
  return (
    <p className="text-sm font-medium">
      {dataPuraBR(dia.dia)}: {total} turnos
      {dia.abertos > 0
        ? `, ${dia.abertos} ainda aberto. ${frase.slice(0, -1)} nos que fecharam.`
        : `. ${frase}`}
    </p>
  );
}
