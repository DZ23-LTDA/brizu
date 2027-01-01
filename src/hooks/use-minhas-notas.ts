import { useEffect, useState } from "react";
import { useAtualizacaoSilenciosa } from "@/hooks/use-atualizacao-silenciosa";
import { lerMinhasNotas, type MinhaNota } from "@/lib/fiscal/baixar-nota";

const NADA = { notas: [] as MinhaNota[], falhou: false };

/** Uma leitura só para a tela inteira. "falhou" vira o aviso FaltouUmaParte, que não fala em nota. */
export function useMinhasNotas(usuarioId: string | undefined) {
  const [lido, setLido] = useState({ ...NADA, de: usuarioId });
  const [tentativa, setTentativa] = useState(0);
  const { atualizar, terminar } = useAtualizacaoSilenciosa(() => setTentativa((n) => n + 1));
  useEffect(() => {
    let cancelado = false;
    if (usuarioId)
      void lerMinhasNotas().then((notas) => {
        if (cancelado) return;
        // relendo, a falha não apaga as notas que já estão na tela
        setLido((antes) => ({
          notas: notas ?? (antes.de === usuarioId ? antes.notas : []),
          falhou: notas === null,
          de: usuarioId,
        }));
        terminar(notas !== null);
      });
    return () => {
      cancelado = true;
    };
  }, [usuarioId, tentativa, terminar]);
  // nota de outra conta nunca aparece enquanto a desta não chega
  const atual = lido.de === usuarioId ? lido : NADA;
  return { notas: atual.notas, falhou: atual.falhou, atualizar, tentar: () => void atualizar() };
}
