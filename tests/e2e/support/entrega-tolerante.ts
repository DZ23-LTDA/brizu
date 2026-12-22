/*
 * Entrega de resposta interceptada que tolera a página já ter navegado.
 *
 * Quando o teste navega com pedidos no ar, o Playwright descarta o pedido
 * antigo e o fulfill dele lança "Fetch response has been disposed" (TEC-10,
 * medicao-privacidade). Isso não é falha do app: não há mais para quem
 * entregar. A ordem aqui é fixa: o pedido é REGISTRADO primeiro (as asserções
 * de privacidade leem o registro) e só depois entregue; só o erro de entrega
 * descartada é engolido, qualquer outro sobe.
 */

const ENTREGA_DESCARTADA =
  /Fetch response has been disposed|Target page, context or browser has been closed/;

export function entregaDescartada(erro: unknown): boolean {
  return ENTREGA_DESCARTADA.test(erro instanceof Error ? erro.message : String(erro));
}

/**
 * Registra `item` em `lista` e então roda `entregar`. Devolve false quando a
 * entrega foi descartada porque a página já tinha ido embora; o registro fica.
 */
export async function registrarEEntregar<T>(
  lista: T[],
  item: T,
  entregar: () => Promise<void>,
): Promise<boolean> {
  lista.push(item);
  return entregarTolerante(entregar);
}

/** Roda `entregar`, engolindo só a entrega descartada. */
export async function entregarTolerante(entregar: () => Promise<void>): Promise<boolean> {
  try {
    await entregar();
    return true;
  } catch (erro) {
    if (entregaDescartada(erro)) return false;
    throw erro;
  }
}

/*
 * Busca do pedido no app em teste (route.fetch) com nova tentativa limitada.
 *
 * Sob carga, o socket reaproveitado pelo route.fetch às vezes cai no meio do
 * pedido (ECONNRESET, "socket hang up"): o servidor fecha a conexão ociosa no
 * mesmo instante em que o pedido sai. Abortar o pedido aí deixava a página sem
 * um módulo central, sem hidratar, e o teste estourava os 30 s esperando um
 * botão. Só a queda do socket é repetida, só em método que pode ser repetido
 * (GET/HEAD), e no máximo `tentativas` vezes; qualquer outro erro sobe na hora.
 * Toda queda repetida passa por `aoRepetir`, para o teste deixá-la à vista: o
 * TEC-10 testa privacidade, não a entrega do servidor, mas uma queda recuperada
 * não some calada.
 */

const QUEDA_DO_SOCKET = /ECONNRESET|socket hang up|EPIPE/;

export function quedaDoSocket(erro: unknown): boolean {
  return QUEDA_DO_SOCKET.test(erro instanceof Error ? erro.message : String(erro));
}

export async function buscarComNovaTentativa<T>(
  buscar: () => Promise<T>,
  {
    podeRepetir,
    tentativas = 3,
    esperaMs = 100,
    aoRepetir,
  }: {
    podeRepetir: boolean;
    tentativas?: number;
    esperaMs?: number;
    aoRepetir?: (erro: unknown, tentativa: number) => void;
  },
): Promise<T> {
  for (let tentativa = 1; ; tentativa++) {
    try {
      return await buscar();
    } catch (erro) {
      if (!podeRepetir || tentativa >= tentativas || !quedaDoSocket(erro)) throw erro;
      aoRepetir?.(erro, tentativa);
      await new Promise((pronto) => setTimeout(pronto, esperaMs * tentativa));
    }
  }
}
