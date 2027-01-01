import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { DIAS_NA_ETAPA_DE_DATA } from "@/lib/link-de-agendamento";

it("o banco aceita na lista de espera os mesmos dias que a página oferece", () => {
  const sql = readFileSync(
    "supabase/migrations/20261124003590_brizu_cliente_entra_na_fila.sql",
    "utf8",
  );
  expect(sql).toContain(`SELECT 3, ${DIAS_NA_ETAPA_DE_DATA} $$;`);
});
