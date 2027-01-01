import { useCallback, useRef, useState } from "react";

/**
 * Dados de uma tela presos à loja que os carregou.
 *
 * Na troca de loja (A→B), uma tela que guarda a lista num useState comum
 * mostraria — e deixaria clicar — as linhas da A até a B responder, e uma
 * resposta atrasada da A (ou um recarregamento antigo, chamado ao fim de uma
 * gravação) poderia repor a A em cima da B. Aqui:
 *   - `dados` só sai preenchido se a loja que carregou é a atual (no próprio
 *     render, sem esperar efeito);
 *   - `iniciar(loja)` marca uma carga; o `gravar` dela só vale se nenhuma carga
 *     mais nova começou e a loja ainda é a mesma.
 *
 * `vazio` deve ser estável (constante de módulo), para não refazer memo.
 */
export function useDadosDaLoja<T>(lojaAtual: string | null, vazio: T) {
  const [estado, setEstado] = useState<{ loja: string | null; dados: T }>({
    loja: null,
    dados: vazio,
  });
  const lojaRef = useRef(lojaAtual);
  lojaRef.current = lojaAtual;
  const geracaoRef = useRef(0);

  /** os dados desta loja já chegaram (lista vazia de verdade ≠ ainda não lido / falhou) */
  const carregado = estado.loja !== null && estado.loja === lojaAtual;
  const dados = carregado ? estado.dados : vazio;

  const iniciar = useCallback((loja: string) => {
    const geracao = ++geracaoRef.current;
    const vale = () => geracao === geracaoRef.current && lojaRef.current === loja;
    return {
      /** ainda é a carga mais recente, da loja em vigor */
      vale,
      gravar: (novos: T) => {
        if (vale()) setEstado({ loja, dados: novos });
      },
    };
  }, []);

  /** a loja que está em vigor AGORA (para conferir depois de um await) */
  const emVigor = useCallback((loja: string) => lojaRef.current === loja, []);

  /** muda os dados já carregados (ex.: reordenar), só se forem da loja em vigor */
  const ajustar = useCallback((fn: (atuais: T) => T) => {
    setEstado((atual) =>
      atual.loja !== null && atual.loja === lojaRef.current
        ? { loja: atual.loja, dados: fn(atual.dados) }
        : atual,
    );
  }, []);

  return { dados, carregado, iniciar, emVigor, ajustar };
}
