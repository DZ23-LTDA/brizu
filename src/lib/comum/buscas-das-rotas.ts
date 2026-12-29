/**
 * Parâmetros de busca (?a=b) das rotas, sem zod (G6 item 9, O4). Ficam aqui, e
 * não dentro de cada arquivo de rota, para o teste de equivalência
 * (tests/unit/validar-busca.test.ts) exercitar exatamente o que as rotas usam.
 */
import { CICLOS_VENDIDOS, TIERS } from "@/lib/financeiro/billing/catalog";
import { FORMATO_DO_SLUG } from "@/lib/loja/slugs-reservados";
import {
  esquemaDeBusca,
  opcaoOpcional,
  semAusentes,
  textoOpcional,
  uuidOpcional,
  uuidOuAusente,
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

/**
 * /contato: assunto de até 200 caracteres. `loja` (R086) é o slug da página da loja que
 * abriu o contato; fora do formato vira ausente, sem erro: o contato nunca deixa de abrir.
 */
export const buscaDoContato = esquemaDeBusca((b) =>
  semAusentes(
    {
      assunto: textoOpcional("assunto", b.assunto, 200),
      loja: typeof b.loja === "string" && FORMATO_DO_SLUG.test(b.loja) ? b.loja : undefined,
    },
    b,
  ),
);

/** /admin/atendimento: conversa aberta, como UUID; `aba=fila` abre nas que ninguém assumiu. */
export const buscaDoAtendimento = esquemaDeBusca((b) =>
  semAusentes(
    {
      conversation: uuidOpcional("conversation", b.conversation),
      aba: opcaoOpcional("aba", b.aba, ["fila"]),
    },
    b,
  ),
);

/** /platform/entrar-na-conta: a pessoa ou o estabelecimento, como UUID; fora disso vira ausente. */
export const buscaDoSuporte = esquemaDeBusca((b) =>
  semAusentes({ usuario: uuidOuAusente(b.usuario), loja: uuidOuAusente(b.loja) }, b),
);

/** /platform/ficha-do-estabelecimento: o estabelecimento, como UUID; fora disso vira ausente. */
export const buscaDaFicha = esquemaDeBusca((b) => semAusentes({ loja: uuidOuAusente(b.loja) }, b));
