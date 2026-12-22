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

/** Endereço de loja: as mesmas letras, números e hífens do /<slug>, até 160. */
const SLUG_DE_LOJA = /^[a-z0-9-]{1,160}$/;

/**
 * /contato: assunto de até 200 caracteres. `loja` (R086) é o slug da página da loja que
 * abriu o contato; fora do formato vira ausente, sem erro: o contato nunca deixa de abrir.
 */
export const buscaDoContato = esquemaDeBusca((b) =>
  semAusentes(
    {
      assunto: textoOpcional("assunto", b.assunto, 200),
      loja: typeof b.loja === "string" && SLUG_DE_LOJA.test(b.loja) ? b.loja : undefined,
    },
    b,
  ),
);

/** /admin/atendimento: conversa aberta, como UUID. */
export const buscaDoAtendimento = esquemaDeBusca((b) =>
  semAusentes({ conversation: uuidOpcional("conversation", b.conversation) }, b),
);
