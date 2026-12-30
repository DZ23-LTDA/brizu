import { useEffect, useState } from "react";
import { lerMinhasNotas, type MinhaNota } from "@/lib/fiscal/baixar-nota";

const NADA = { notas: [] as MinhaNota[], falhou: false };

/** Uma leitura só para a tela inteira. "falhou" vira o aviso FaltouUmaParte, que não fala em nota. */
export function useMinhasNotas(usuarioId: string | undefined) {
  const [lido, setLido] = useState<{ notas: MinhaNota[]; falhou: boolean }>(NADA);
  const [tentativa, setTentativa] = useState(0);
  useEffect(() => {
    let cancelado = false;
    setLido(NADA);
    if (usuarioId)
      void lerMinhasNotas().then((notas) => {
        if (!cancelado) setLido({ notas: notas ?? [], falhou: notas === null });
      });
    return () => {
      cancelado = true;
    };
  }, [usuarioId, tentativa]);
  return { ...lido, tentar: () => setTentativa((n) => n + 1) };
}
