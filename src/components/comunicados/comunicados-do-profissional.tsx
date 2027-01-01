import { ComunicadosDoPainel } from "@/components/comunicados/comunicados-do-painel";
import { useActiveShop } from "@/hooks/use-active-shop";
import { relogioDaLoja } from "@/lib/shop-clock";

/** No painel do profissional o estabelecimento vem do contexto ativo; sem um escolhido, não há de quem mostrar. */
export function ComunicadosDoProfissional() {
  const { shop } = useActiveShop({ kind: "professional" });
  return <ComunicadosDoPainel shopId={shop?.id} fuso={relogioDaLoja(shop)} />;
}
