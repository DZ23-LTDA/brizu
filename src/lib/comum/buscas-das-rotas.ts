/**
 * Parâmetros de busca (?a=b) das rotas, sem zod (G6 item 9, O4). Ficam aqui, e
 * não dentro de cada arquivo de rota, para o teste de equivalência
 * (tests/unit/validar-busca.test.ts) exercitar exatamente o que as rotas usam.
 */
import { CICLOS_VENDIDOS, TIERS } from "@/lib/financeiro/billing/catalog";
import {
  esquemaDeBusca,
  opcaoOpcional,
  semAusentes,
  textoOpcional,
  uuidOpcional,
} from "@/lib/comum/validar-busca";

/** /blog: como z.string().optional().catch(""): ausente segue ausente; outro tipo vira "". */
export const buscaDoBlog = esquemaDeBusca((b) =>
  semAusentes(
    {
      category:
        b.category === undefined ? undefined : typeof b.category === "string" ? b.category : "",
    },
    b,
  ),
);

/** /checkout: plano e ciclo de listas fechadas, loja como UUID; fora disso é erro. */
export const buscaDoCheckout = esquemaDeBusca((b) =>
  semAusentes(
    {
      plan: opcaoOpcional("plan", b.plan, TIERS),
      cycle: opcaoOpcional("cycle", b.cycle, CICLOS_VENDIDOS),
      shop_id: uuidOpcional("shop_id", b.shop_id),
    },
    b,
  ),
);

/** /contato: assunto de até 200 caracteres. */
export const buscaDoContato = esquemaDeBusca((b) =>
  semAusentes({ assunto: textoOpcional("assunto", b.assunto, 200) }, b),
);

/** /admin/atendimento: conversa aberta, como UUID. */
export const buscaDoAtendimento = esquemaDeBusca((b) =>
  semAusentes({ conversation: uuidOpcional("conversation", b.conversation) }, b),
);
