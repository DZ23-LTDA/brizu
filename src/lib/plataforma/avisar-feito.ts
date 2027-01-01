import { toast } from "sonner";

/**
 * Ação da plataforma que JÁ aconteceu. Sem o registro na auditoria a tela não fica calada: diz que foi
 * feita e o que fazer com a falta do registro (R64 V15). O aviso fica até a pessoa fechar.
 */
export function avisarFeito(texto: string, registrado: boolean) {
  if (registrado) {
    toast.success(texto);
    return;
  }
  toast.warning(
    `${texto}. Atenção: a ação foi feita, mas NÃO ficou registrada na auditoria. Anote a data, o motivo e quem foi afetado.`,
    { duration: Infinity },
  );
}
