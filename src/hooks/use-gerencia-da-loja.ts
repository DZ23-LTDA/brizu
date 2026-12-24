import { useUserContexts } from "@/hooks/use-contexts";
import { gerenciaALoja } from "@/lib/loja/gerencia-da-loja";

/**
 * A pessoa gerencia ESTA loja (dona, admin ou gerente nela): a régua de
 * brizu_gerencia_da_loja no banco. Para a tela não oferecer o que o banco recusaria.
 */
export function useGerenciaDaLoja(shopId: string | null | undefined): boolean {
  const { contexts } = useUserContexts();
  return gerenciaALoja(contexts, shopId);
}
