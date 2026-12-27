/**
 * Os lotes que a pessoa já abriu numa busca (R58 F0.3). O primeiro lote vem de fora; trocou o
 * primeiro (outra busca, outro raio), a lista recomeça dele e a resposta pendente é descartada.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { LoteDoCatalogo } from "@/lib/loja/lote-do-catalogo";

type ComId = { profile_id: string };
type Estado<T> = {
  primeiro: LoteDoCatalogo<T>;
  lotes: T[][];
  cursor: string | null;
  temMais: boolean;
  fase: "parado" | "carregando" | "falha";
  /** quantos entraram no último pedido (null = nada a anunciar) */
  novos: number | null;
  /** para onde vai o foco depois do último pedido; `recomecou` = a lista voltou ao começo */
  foco: { id: string; recomecou: boolean } | null;
};

const comecar = <T>(primeiro: LoteDoCatalogo<T>): Estado<T> => ({
  primeiro,
  lotes: [primeiro.items],
  cursor: primeiro.proximo_cursor,
  temMais: primeiro.tem_mais,
  fase: "parado",
  novos: null,
  foco: null,
});

/** Soma o lote que chegou, sem repetir loja; se a busca recomeçou, ele substitui a lista. */
function somar<T extends ComId>(antes: Estado<T>, lote: LoteDoCatalogo<T>): Estado<T> {
  const recomecou = lote.recomecou === true;
  const naTela = new Set(recomecou ? [] : antes.lotes.flat().map((p) => p.profile_id));
  const novos = lote.items.filter((p) => !naTela.has(p.profile_id));
  const primeira = novos[0];
  return {
    primeiro: antes.primeiro,
    lotes: recomecou ? [novos] : novos.length ? [...antes.lotes, novos] : antes.lotes,
    cursor: lote.proximo_cursor,
    temMais: lote.tem_mais,
    fase: "parado",
    novos: recomecou ? null : novos.length,
    foco: primeira ? { id: primeira.profile_id, recomecou } : null,
  };
}

export function useMaisResultados<T extends ComId>(
  primeiro: LoteDoCatalogo<T>,
  pedir: (cursor: string) => Promise<LoteDoCatalogo<T>>,
  /** a pessoa está nesta lista; fora dela, um lote que chega não move o foco nem é anunciado */
  aVista = true,
) {
  const inicial = useMemo(() => comecar(primeiro), [primeiro]);
  const [guardado, setGuardado] = useState(inicial);
  const estado = guardado.primeiro === primeiro ? guardado : inicial;
  // o pedido em andamento, se houver: impede o segundo toque e identifica a resposta que ainda vale
  const emAndamento = useRef<symbol | null>(null);
  const vigente = useRef({ estado, pedir, aVista });
  // junto com a tela, não um instante depois: um toque nesse meio-tempo pediria pela lista velha
  useLayoutEffect(() => {
    vigente.current = { estado, pedir, aVista };
  });
  // saiu da lista: ao voltar, o foco e o aviso do último pedido não se repetem
  useEffect(() => {
    if (aVista) return;
    setGuardado((antes) => ({ ...antes, novos: null, foco: null }));
  }, [aVista]);
  useLayoutEffect(() => {
    // outra busca, ou a tela saiu: o pedido em andamento deixa de valer
    return () => {
      emAndamento.current = null;
    };
  }, [primeiro]);

  /**
   * Pede até `quantos` lotes, um depois do outro. `quieto`: sem foco nem aviso (volta da loja).
   * Devolve false se não completou: um pedido falhou, ou já havia outro em andamento.
   */
  const pedirLotes = useCallback(async (quantos: number, quieto: boolean): Promise<boolean> => {
    if (emAndamento.current) return false;
    let atual = vigente.current.estado;
    if (!atual.cursor) return true;
    const este = Symbol();
    emAndamento.current = este;
    let falhou = false;
    const { pedir: pedirEste } = vigente.current;
    setGuardado({ ...atual, fase: "carregando", novos: null, foco: null });
    for (let i = 0; i < quantos && atual.cursor; i++) {
      let lote: LoteDoCatalogo<T> | null;
      try {
        lote = await pedirEste(atual.cursor);
      } catch {
        lote = null;
      }
      if (emAndamento.current !== este) return false; // não vale mais: nada muda na tela
      if (!lote) {
        falhou = true;
        // na volta da loja ninguém pediu nada: fica o que já veio, com o botão no fim
        atual = { ...atual, fase: quieto ? "parado" : "falha", novos: null, foco: null };
        break;
      }
      atual = somar(atual, lote);
      if (lote.recomecou) break;
    }
    emAndamento.current = null;
    const calado = quieto || !vigente.current.aVista;
    setGuardado(calado ? { ...atual, novos: null, foco: null } : atual);
    return !falhou;
  }, []);

  const mostrarMais = useCallback(() => pedirLotes(1, false), [pedirLotes]);
  const refazer = useCallback((quantos: number) => pedirLotes(quantos, true), [pedirLotes]);
  return { ...estado, mostrarMais, refazer };
}
