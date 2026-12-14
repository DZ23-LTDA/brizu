import { useEffect, useState } from "react";

import { CLIENTES_NA_LISTA, consultarClientes, type ClienteAchado } from "@/lib/busca-de-cliente";

const ESPERA_ENTRE_TECLAS = 300;

type Lido = { loja: string; linhas: ClienteAchado[]; mais: boolean; erro: boolean };

/**
 * Busca de cliente no servidor enquanto se digita. A resposta atrasada de um
 * texto antigo ou de outra loja é descartada; o que se leu de uma loja nunca
 * aparece em outra. `releitura` muda para ler de novo (Tentar de novo).
 */
export function useBuscaDeClientes(aberto: boolean, shopId: string | undefined, releitura: number) {
  const [termo, setTermo] = useState("");
  const [termoLido, setTermoLido] = useState("");
  const [lido, setLido] = useState<Lido | null>(null);
  const [lendo, setLendo] = useState(false);

  // abrir de novo (ou trocar de loja) começa sem texto nem erro; lista e erro de
  // outra loja já ficam de fora pela própria loja em que foram lidos
  useEffect(() => {
    setTermo("");
    setTermoLido("");
    setLido((atual) => (atual ? { ...atual, erro: false } : null));
  }, [aberto, shopId]);

  useEffect(() => {
    const espera = setTimeout(() => setTermoLido(termo), termo ? ESPERA_ENTRE_TECLAS : 0);
    return () => clearTimeout(espera);
  }, [termo]);

  useEffect(() => {
    if (!aberto || !shopId) return;
    let vivo = true;
    setLendo(true);
    // falha de rede (promessa rejeitada) conta como leitura que falhou
    Promise.resolve(consultarClientes(shopId, termoLido))
      .catch(() => ({ data: null, error: { message: "falha de rede" } }))
      .then(({ data, error }) => {
        if (!vivo) return;
        setLendo(false);
        const linhas = (data ?? []) as unknown as ClienteAchado[];
        setLido({
          loja: shopId,
          linhas: linhas.slice(0, CLIENTES_NA_LISTA),
          mais: linhas.length > CLIENTES_NA_LISTA,
          erro: Boolean(error),
        });
      });
    return () => {
      vivo = false;
      setLendo(false);
    };
  }, [aberto, shopId, termoLido, releitura]);

  const daLoja = lido && lido.loja === shopId ? lido : null;
  return {
    termo,
    setTermo,
    clientes: daLoja?.linhas ?? [],
    mais: daLoja?.mais ?? false,
    // digitou e a resposta deste texto ainda não chegou
    buscando: lendo || termo !== termoLido,
    lendo,
    // o erro é da loja que o teve: nunca aparece em outra, nem por um instante
    erro: daLoja?.erro ?? false,
  };
}

export type BuscaDeClientes = ReturnType<typeof useBuscaDeClientes>;
