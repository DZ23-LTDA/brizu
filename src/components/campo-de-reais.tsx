import type { ComponentProps } from "react";
import { Input } from "@/components/ui/input";
import { AVISO_FORMATO_REAIS, centavosDoCampo, centavosParaTexto } from "@/lib/financeiro/dinheiro";

type Props = Omit<ComponentProps<typeof Input>, "value" | "onChange" | "type" | "id"> & {
  id: string;
  value: string;
  onValueChange: (texto: string) => void;
  /** Ajuda mostrada enquanto o campo está vazio (ex.: "0,00 se o caixa abre sem troco"). */
  dicaQuandoVazio?: string;
  /** Teto de negócio do fluxo (o mesmo do servidor que grava), em centavos. */
  maxCentavos?: number;
};

/**
 * Campo de dinheiro em reais: texto (não `type="number"`, que no navegador pt-BR some com o
 * valor digitado com vírgula ou milhar), teclado decimal no celular e aviso de formato quando o
 * valor é ambíguo. A leitura é sempre a de `reaisParaCentavos` (só inteiros).
 */
export function CampoDeReais({
  id,
  value,
  onValueChange,
  dicaQuandoVazio,
  maxCentavos,
  ...resto
}: Props) {
  const lido = centavosDoCampo(value);
  const invalido = Number.isNaN(lido ?? 0);
  const acima = maxCentavos !== undefined && lido !== null && !invalido && lido > maxCentavos;
  const mostraDica = !!dicaQuandoVazio && value.trim() === "";
  return (
    <>
      <Input
        {...resto}
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        aria-invalid={invalido || acima || resto["aria-invalid"] || undefined}
        aria-describedby={
          [
            invalido ? `${id}-formato` : null,
            acima ? `${id}-maximo` : null,
            mostraDica ? `${id}-dica` : null,
            resto["aria-describedby"],
          ]
            .filter(Boolean)
            .join(" ") || undefined
        }
      />
      {invalido && (
        <p id={`${id}-formato`} className="mt-1 text-xs text-destructive">
          {AVISO_FORMATO_REAIS}
        </p>
      )}
      {acima && (
        <p id={`${id}-maximo`} className="mt-1 text-xs text-destructive">
          Valor máximo: R$ {centavosParaTexto(maxCentavos)}.
        </p>
      )}
      {mostraDica && (
        <p id={`${id}-dica`} className="mt-1 text-xs text-muted-foreground">
          {dicaQuandoVazio}
        </p>
      )}
    </>
  );
}
