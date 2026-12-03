import { MarketplaceLocalPage } from "@/components/marketplace/marketplace-local-page";
import { textosDoLugar, type DadosDoLugar, type Lugar } from "@/lib/marketplace/lugar";

/** Corpo das páginas do marketplace por lugar (regras em lib/marketplace/lugar.ts). */
export function PaginaDeLugar({ lugar, dados }: { lugar: Lugar; dados: DadosDoLugar }) {
  const t = textosDoLugar(lugar, dados);
  return (
    <MarketplaceLocalPage
      lugar={t.nomeNaTela}
      voltar={t.voltar}
      shops={dados.ok ? dados.shops : []}
      ok={dados.ok}
      lockedCity={t.lockedCity}
      lockedUf={t.lockedUf}
    />
  );
}
