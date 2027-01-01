import { useState } from "react";

import { custoDasFaltas, faltasDoCampo, MAX_PRECO_CENTAVOS } from "@/lib/comum/custo-das-faltas";
import { centavosDoCampo } from "@/lib/financeiro/dinheiro";

/** O que foi digitado e o que dá para calcular com isso. */
export function useCalculadoraDeFaltas(inicial: { faltas: string; preco: string }) {
  const [faltasTexto, setFaltasTexto] = useState(inicial.faltas);
  const [precoTexto, setPrecoTexto] = useState(inicial.preco);
  const lidas = faltasDoCampo(faltasTexto);
  const lido = centavosDoCampo(precoTexto);
  const faltas = lidas !== null && Number.isFinite(lidas) ? lidas : null;
  const preco = lido !== null && Number.isFinite(lido) && lido <= MAX_PRECO_CENTAVOS ? lido : null;
  return {
    faltasTexto,
    setFaltasTexto,
    precoTexto,
    setPrecoTexto,
    faltasInvalidas: Number.isNaN(lidas),
    faltas,
    preco,
    custo: faltas !== null && preco !== null ? custoDasFaltas(faltas, preco) : null,
  };
}

export type Calculadora = ReturnType<typeof useCalculadoraDeFaltas>;
