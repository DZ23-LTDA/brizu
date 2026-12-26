import { config } from "zod/v4/core";

/**
 * CSP (R64): o zod experimenta `new Function` para acelerar a validação. A política do site
 * barra isso, e a tentativa vira violação em toda página com formulário. No navegador ele
 * fica sem a tentativa, que já não funcionava lá; no servidor nada muda. Importe antes de
 * tudo o que monta um esquema.
 */
if (typeof window !== "undefined") config({ jitless: true });
