import { useEffect, useMemo, useState } from "react";

import { useTextoAtrasado } from "@/hooks/use-texto-atrasado";
import {
  CLIENTES_NA_LISTA,
  consultarClientes,
  type ClienteAchado,
} from "@/lib/clientes/busca-de-cliente";
import { clientesAtendidos, filtrarPorNome } from "@/lib/clientes/clientes-atendidos";

type Lido = {
  loja: string;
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

  const consultar = useMemo(() => {
    if (!atendidosPor) return consultarClientes;
    let atendidos: ReturnType<typeof clientesAtendidos> | null = null;
    return async (_loja: string, texto: string) => {
      atendidos ??= clientesAtendidos(atendidosPor);
      return { data: filtrarPorNome(await atendidos, texto), error: null };
    };
    // abrir de novo e "Tentar de novo" leem de novo
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atendidosPor, aberto, releitura]);

  useEffect(() => {
    if (!aberto || !shopId) return;
    let vivo = true;
    setLendo(true);
    // falha de rede (promessa rejeitada) conta como leitura que falhou
    Promise.resolve(consultar(shopId, termoLido))
      .catch(() => ({ data: null, error: { message: "falha de rede" } }))
      .then(({ data, error }) => {
        if (!vivo) return;
        setLendo(false);
        const linhas = (data ?? []) as unknown as ClienteAchado[];
        setLido({
          loja: shopId,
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
  }, [aberto, shopId, termoLido, releitura, consultar]);

  const daLoja = lido && lido.loja === shopId ? lido : null;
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
