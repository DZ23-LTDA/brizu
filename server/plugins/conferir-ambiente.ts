/**
 * Plugin de partida do Nitro (M10-A, A4): roda quando o servidor de produção
 * SOBE, antes do primeiro pedido. O `src/server.ts` só é carregado no primeiro
 * pedido (o Nitro importa o SSR sob demanda), então a conferência mora aqui.
 *
 * Uma fonte só: a lista de nomes e as regras estão em
 * `src/lib/config/ambiente.server.ts`. Aqui só se decide derrubar o processo:
 * mensagem com os NOMES (nunca valores) e saída com código 1.
 *
 * Os valores do Supabase embutidos no build entram na conferência: com eles, a
 * válvula de teste sem banco é recusada (o cliente os usa antes dos do processo).
 * Em dev e nos testes não roda: o ambiente deles é montado por partes.
 */
import { definePlugin } from "nitro";

import { conferirAmbienteNaPartida } from "../../src/lib/config/ambiente.server";

export default definePlugin(() => {
  if (process.env.NODE_ENV !== "production") return;
  try {
    conferirAmbienteNaPartida({
      ...process.env,
      VITE_SUPABASE_URL: import.meta.env.VITE_SUPABASE_URL,
      VITE_SUPABASE_PUBLISHABLE_KEY: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
    });
  } catch (erro) {
    console.error(erro instanceof Error ? erro.message : "[ambiente] conferência falhou");
    process.exit(1);
  }
});
