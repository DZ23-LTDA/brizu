import { useCallback, useEffect, useRef, useState } from "react";
import {
  lerPaginaDeComissoes,
  type Comissao,
  type CursorDeComissoes,
  type FiltroDeComissoes,
} from "@/lib/financeiro/comissoes";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

const POR_PAGINA = 20;

type Estado = {
  itens: Comissao[];
  proximo: CursorDeComissoes | null;
  fase: "carregando" | "pronto" | "falha";
};
const VAZIO: Estado = { itens: [], proximo: null, fase: "carregando" };

/**
 * A lista de comissões em páginas. Quem usa troca a `key` do componente para recomeçar (outra
 * loja, pagamento feito): aqui loja, profissional e situação não mudam.
 */
export function usePaginasDeComissoes(de: {
  loja: string;
  profissional?: string;
  situacao?: FiltroDeComissoes;
}) {
  const { loja, profissional, situacao } = de;
  const [estado, setEstado] = useState(VAZIO);
  const montado = useRef(true);
  const ocupado = useRef(false);

  const pedir = useCallback(
    async (cursor: CursorDeComissoes | null) => {
      if (ocupado.current) return;
      ocupado.current = true;
      setEstado((e) => ({ ...e, fase: "carregando" }));
      try {
        const pagina = await lerPaginaDeComissoes({
          loja,
          profissional,
          situacao,
          cursor: cursor ?? undefined,
          limite: POR_PAGINA,
        });
        if (!montado.current) return;
        setEstado((e) => ({
          itens: cursor ? [...e.itens, ...pagina.itens] : pagina.itens,
          proximo: pagina.proximo,
          fase: "pronto",
        }));
      } catch (e) {
        if (!montado.current) return;
        logger.error("Comissões: falha ao ler a lista", resumoDoErro(e));
        setEstado((antes) => ({ ...antes, fase: "falha" }));
      } finally {
        ocupado.current = false;
      }
    },
    [loja, profissional, situacao],
  );

  useEffect(() => {
    montado.current = true;
    void pedir(null);
    return () => {
      montado.current = false;
    };
  }, [pedir]);

  // a falha mantém o cursor: tentar de novo pede a mesma página
  return {
    ...estado,
    continuar: () => pedir(estado.itens.length ? estado.proximo : null),
    /** Tira da lista uma comissão que mudou de situação, sem perder as páginas já abertas. */
    tirar: (id: string) =>
      setEstado((e) => ({ ...e, itens: e.itens.filter((item) => item.id !== id) })),
  };
}
