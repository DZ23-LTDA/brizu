/**
 * A política lida UMA vez por estabelecimento e guardada por 60 s. A tela de
 * agendar a pede assim que abre; quando o cliente chega ao passo de dados, o
 * bloco já está pronto e entra sem salto de layout. Só resposta confirmada vai
 * para o cache (erro nunca é guardado) e pedidos iguais dividem a mesma leitura.
 */
import { lerPoliticaPublica } from "@/lib/loja/politica-publica.functions";
import type { RespostaDaPolitica } from "@/lib/loja/politica-publica";

const VALIDADE_MS = 60_000;
const MAXIMO = 50;
const prontas = new Map<string, { ate: number; resposta: RespostaDaPolitica }>();
const pedidas = new Map<string, Promise<RespostaDaPolitica>>();

export type LeituraDaPolitica = (entrada: {
  data: { slug: string };
}) => Promise<RespostaDaPolitica>;

/** A resposta já lida e ainda válida, ou undefined. */
export function politicaEmCache(slug: string): RespostaDaPolitica | undefined {
  const guardada = prontas.get(slug);
  if (!guardada) return undefined;
  if (Date.now() >= guardada.ate) {
    prontas.delete(slug);
    return undefined;
  }
  return guardada.resposta;
}

export function adiantarPolitica(
  slug: string,
  ler: LeituraDaPolitica = lerPoliticaPublica,
): Promise<RespostaDaPolitica> {
  const pronta = politicaEmCache(slug);
  if (pronta) return Promise.resolve(pronta);
  const andamento = pedidas.get(slug);
  if (andamento) return andamento;
  const pedido = (async () => {
    try {
      // Promise.resolve().then: um erro SÍNCRONO de `ler` também vira rejeição (e o finally limpa)
      const resposta = await Promise.resolve().then(() => ler({ data: { slug } }));
      if (prontas.size >= MAXIMO) prontas.delete(prontas.keys().next().value as string);
      prontas.set(slug, { ate: Date.now() + VALIDADE_MS, resposta });
      return resposta;
    } finally {
      pedidas.delete(slug);
    }
  })();
  pedidas.set(slug, pedido);
  return pedido;
}

/** Só para testes. */
export function _limparPoliticasEmCache(): void {
  prontas.clear();
  pedidas.clear();
}
