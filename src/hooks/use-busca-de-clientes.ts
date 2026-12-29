import { useEffect, useRef, useState } from "react";

import { useTextoAtrasado } from "@/hooks/use-texto-atrasado";
import {
  CLIENTES_NA_LISTA,
  consultarClientes,
  type ClienteAchado,
} from "@/lib/clientes/busca-de-cliente";
import { clientesAtendidos, filtrarPorNome } from "@/lib/clientes/clientes-atendidos";

type Lido = {
  loja: string;
  /** o profissional da busca só entre atendidos */
  de: string | undefined;
  /** o texto a que esta lista responde */
  termo: string;
  linhas: ClienteAchado[];
  mais: boolean;
  erro: boolean;
};

/**
 * Busca de cliente no servidor enquanto se digita. A resposta atrasada de um
 * texto antigo ou de outra loja é descartada; o que se leu de uma loja nunca
 * aparece em outra. `releitura` muda para ler de novo (Tentar de novo).
 *
 * `atendidosPor`: a busca do profissional, só entre quem ele já atendeu. A lista é lida uma vez por
 * abertura, e o texto filtra nela.
 */
export function useBuscaDeClientes(
  aberto: boolean,
  shopId: string | undefined,
  releitura: number,
  atendidosPor?: string,
) {
  const [termo, setTermo] = useState("");
  const termoLido = useTextoAtrasado(termo);
  const [lido, setLido] = useState<Lido | null>(null);
  const [lendo, setLendo] = useState(false);

  // abrir de novo (ou trocar de loja) começa sem texto nem erro; lista e erro de
  // outra loja já ficam de fora pela própria loja em que foram lidos
  useEffect(() => {
    setTermo("");
    setLido((atual) => (atual ? { ...atual, erro: false } : null));
  }, [aberto, shopId]);

  // abrir de novo e "Tentar de novo" leem de novo. Antes da busca, que roda no mesmo desenho e já usa a lista nova
  const atendidos = useRef<ReturnType<typeof clientesAtendidos> | null>(null);
  useEffect(() => {
    atendidos.current = null;
  }, [atendidosPor, aberto, releitura]);

  useEffect(() => {
    if (!aberto || !shopId) return;
    let vivo = true;
    setLendo(true);
    const consultar = async () => {
      if (!atendidosPor) return consultarClientes(shopId, termoLido);
      atendidos.current ??= clientesAtendidos(atendidosPor);
      return { data: filtrarPorNome(await atendidos.current, termoLido), error: null };
    };
    // falha de rede (promessa rejeitada) conta como leitura que falhou
    consultar()
      .catch(() => ({ data: null, error: { message: "falha de rede" } }))
      .then(({ data, error }) => {
        if (!vivo) return;
        setLendo(false);
        const linhas = (data ?? []) as unknown as ClienteAchado[];
        setLido({
          loja: shopId,
          de: atendidosPor,
          termo: termoLido,
          linhas: linhas.slice(0, CLIENTES_NA_LISTA),
          mais: linhas.length > CLIENTES_NA_LISTA,
          erro: Boolean(error),
        });
      });
    return () => {
      vivo = false;
      setLendo(false);
    };
  }, [aberto, shopId, termoLido, releitura, atendidosPor]);

  const daLoja = lido && lido.loja === shopId && lido.de === atendidosPor ? lido : null;
  return {
    termo,
    setTermo,
    clientes: daLoja?.linhas ?? [],
    respondido: daLoja?.termo,
    mais: daLoja?.mais ?? false,
    // digitou e a resposta deste texto ainda não chegou
    buscando: lendo || termo !== termoLido,
    lendo,
    // o erro é da loja que o teve: nunca aparece em outra, nem por um instante
    erro: daLoja?.erro ?? false,
  };
}
