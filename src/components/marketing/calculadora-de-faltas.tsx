import { useId } from "react";

import { CampoDeReais } from "@/components/campo-de-reais";
import { BotaoTestarGratis } from "@/components/public/botao-testar-gratis";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCalculadoraDeFaltas, type Calculadora } from "@/hooks/use-calculadora-de-faltas";
import {
  MAX_FALTAS_POR_SEMANA,
  MAX_PRECO_CENTAVOS,
  SEMANAS_POR_ANO,
} from "@/lib/comum/custo-das-faltas";
import { formatCents } from "@/lib/reais";
import { cn } from "@/lib/utils";

/*
 * A calculadora "quanto as faltas custam", uma só para a home (cartão compacto) e para
 * /planos (seção própria, que monta as mesmas peças no desenho dela). A conta acontece
 * no navegador: nada é enviado nem guardado.
 */

export function CamposDasFaltas({ calc, className }: { calc: Calculadora; className?: string }) {
  const id = useId();
  const idFaltas = `${id}-faltas`;
  const idPreco = `${id}-preco`;
  return (
    <div className={cn("grid gap-4 sm:grid-cols-2", className)}>
      <div>
        <Label htmlFor={idFaltas}>Faltas por semana</Label>
        <Input
          id={idFaltas}
          className="mt-1"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          placeholder="Ex.: 3"
          value={calc.faltasTexto}
          onChange={(e) => calc.setFaltasTexto(e.target.value)}
          aria-invalid={calc.faltasInvalidas || undefined}
          aria-describedby={calc.faltasInvalidas ? `${idFaltas}-erro` : undefined}
        />
        {calc.faltasInvalidas && (
          <p id={`${idFaltas}-erro`} className="mt-1 text-xs text-destructive">
            Use um número inteiro de 0 a {MAX_FALTAS_POR_SEMANA}.
          </p>
        )}
      </div>
      <div>
        <Label htmlFor={idPreco}>Preço médio do atendimento (R$)</Label>
        <CampoDeReais
          id={idPreco}
          className="mt-1"
          placeholder="Ex.: 50,00"
          value={calc.precoTexto}
          onValueChange={calc.setPrecoTexto}
          maxCentavos={MAX_PRECO_CENTAVOS}
        />
      </div>
    </div>
  );
}

/** Mês, ano e a conta escrita. `secundario` é a cor do texto de apoio no fundo em que está. */
export function ContaDasFaltas({
  calc,
  secundario,
  className,
}: {
  calc: Calculadora;
  secundario: string;
  className?: string;
}) {
  const { custo, faltas, preco } = calc;
  return (
    <div aria-live="polite" aria-atomic="true" className={className}>
      {custo && faltas !== null && preco !== null ? (
        <>
          <dl className="flex flex-wrap justify-center gap-x-8 gap-y-3 lg:justify-start">
            <div>
              <dt className={cn("text-sm", secundario)}>Perdido no mês</dt>
              <dd className="text-3xl font-bold tabular-nums">{formatCents(custo.mes)}</dd>
            </div>
            <div>
              <dt className={cn("text-sm", secundario)}>Perdido no ano</dt>
              <dd className="text-3xl font-bold tabular-nums">{formatCents(custo.ano)}</dd>
            </div>
          </dl>
          <p className={cn("mt-3 text-sm", secundario)}>
            {faltas} {faltas === 1 ? "falta" : "faltas"} por semana, a {formatCents(preco)} cada,
            vezes {SEMANAS_POR_ANO} semanas, dão {formatCents(custo.ano)} no ano. Dividido por 12
            meses, {formatCents(custo.mes)} no mês.
          </p>
        </>
      ) : (
        <p className={cn("text-sm", secundario)}>
          Preencha os dois campos para ver o valor no mês e no ano.
        </p>
      )}
    </div>
  );
}

/** O cartão compacto da home: começa vazio, só com os números da pessoa. */
export function CalculadoraDeFaltas() {
  const calc = useCalculadoraDeFaltas({ faltas: "", preco: "" });
  const titulo = useId();
  return (
    <div
      role="group"
      aria-labelledby={titulo}
      className="rounded-2xl border border-border bg-card p-5 text-card-foreground sm:p-6"
    >
      <h3 id={titulo} className="titulo-subsecao">
        Quanto as faltas custam para você?
      </h3>
      <p className="mt-1 text-sm text-muted-foreground">
        Use os seus números. A conta é feita aqui no seu aparelho.
      </p>
      <CamposDasFaltas calc={calc} className="mt-4" />
      <ContaDasFaltas
        calc={calc}
        secundario="text-muted-foreground"
        className="mt-5 border-t border-border pt-4"
      />
      <div className="mt-4">
        <BotaoTestarGratis formato="largo" />
      </div>
    </div>
  );
}
