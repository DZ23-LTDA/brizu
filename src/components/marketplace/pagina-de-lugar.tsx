import { MarketplaceLocalPage } from "@/components/marketplace/marketplace-local-page";
import { IndicarSalao } from "@/components/marketplace/indicar-salao";
import { cidadeRasa, textosDoLugar, type DadosDoLugar, type Lugar } from "@/lib/marketplace/lugar";
import { citySlug } from "@/lib/marketplace/verticals";

/** Corpo das páginas do marketplace por lugar (regras em lib/marketplace/lugar.ts). */
export function PaginaDeLugar({ lugar, dados }: { lugar: Lugar; dados: DadosDoLugar }) {
  const t = textosDoLugar(lugar, dados);
  // G4: cidade com menos lojas do que o mínimo do índice ganha o convite para
  // indicar um salão (a mesma regra do noindex). UF não tem convite.
  const slug = lugar.tipo === "uf" ? "" : citySlug(lugar.cidade);
  const convite =
    lugar.tipo !== "uf" && slug && t.lockedCity && cidadeRasa(dados) ? (
      <IndicarSalao
        cidadeNome={t.lockedCity}
        cidadeSlug={slug}
        uf={lugar.tipo === "uf-cidade" ? lugar.uf.toUpperCase() : null}
        semLojas={dados.ok && dados.shops.length === 0}
      />
    ) : null;
  return (
    <MarketplaceLocalPage
      lugar={t.nomeNaTela}
      voltar={t.voltar}
      shops={dados.ok ? dados.shops : []}
      ok={dados.ok}
      lockedCity={t.lockedCity}
      lockedUf={t.lockedUf}
      depoisDaLista={convite}
    />
  );
}
