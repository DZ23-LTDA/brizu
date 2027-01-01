/** Tela inicial do cliente: novidades de onde ele já agendou. Sem notícia, nada aparece. */
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ListaDeNoticias } from "@/components/shop/lista-de-noticias";
import { noticiasDoCliente, type NoticiaDoCliente } from "@/lib/cliente/noticias-do-cliente";

export function NovidadesDosEstabelecimentos() {
  const [noticias, setNoticias] = useState<NoticiaDoCliente[] | "erro">([]);

  const carregar = useCallback(async () => {
    try {
      setNoticias(await noticiasDoCliente());
    } catch {
      setNoticias("erro");
    }
  }, []);
  useEffect(() => {
    void carregar();
  }, [carregar]);

  if (noticias === "erro") {
    return (
      <div
        className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
        role="status"
      >
        <span>Não foi possível carregar as novidades.</span>
        <Button size="sm" variant="outline" onClick={() => void carregar()}>
          Tentar de novo
        </Button>
      </div>
    );
  }
  if (noticias.length === 0) return null;
  return (
    <section aria-labelledby="novidades" className="space-y-2">
      <h2 id="novidades" className="titulo-bloco">
        Novidades
      </h2>
      <ListaDeNoticias
        noticias={noticias}
        rodape={(n) =>
          n.loja.slug ? (
            <a
              href={`/${n.loja.slug}`}
              className="inline-block text-sm font-semibold text-gold-ink hover:underline any-pointer-coarse:min-h-11 any-pointer-coarse:py-2"
            >
              {n.loja.nome}
            </a>
          ) : (
            <p className="text-sm font-semibold">{n.loja.nome}</p>
          )
        }
      />
    </section>
  );
}
