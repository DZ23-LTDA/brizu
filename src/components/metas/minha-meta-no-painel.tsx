import { useQuery } from "@tanstack/react-query";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { CartaoDaMinhaMeta } from "@/components/metas/cartao-da-minha-meta";
import { useAuth } from "@/hooks/use-auth";
import { lerMinhaMeta } from "@/lib/financeiro/metas";

/** Lê a meta de quem está logado. Carregando ou sem meta, nada aparece; falha de leitura avisa, e não passa por "sem meta". */
export function MinhaMetaNoPainel({ loja }: { loja: string }) {
  const { user } = useAuth();
  const { data, isError, isFetching, refetch } = useQuery({
    // a meta é da pessoa: quem entrar depois neste aparelho não vê a do anterior
    queryKey: ["minha-meta", user?.id, loja],
    queryFn: () => lerMinhaMeta(loja),
    enabled: !!user,
  });
  return (
    <>
      {isError && (
        <AvisoDeErro
          mensagem={
            data
              ? "Não foi possível atualizar a sua meta. Os números abaixo podem estar desatualizados."
              : "Não foi possível conferir se você tem meta neste mês."
          }
          onTentar={() => void refetch()}
          tentando={isFetching}
        />
      )}
      <CartaoDaMinhaMeta minha={data ?? null} />
    </>
  );
}
