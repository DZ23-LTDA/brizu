import { Card } from "@/components/ui/card";
import { LISTA_OCULTA } from "@/lib/conta/aba-do-suporte";

/** No lugar da lista que o banco não entrega à sessão de suporte: sem isto ela pareceria vazia. */
export function ListaOcultaAoSuporte() {
  return <Card className="p-8 text-center text-sm text-muted-foreground">{LISTA_OCULTA}</Card>;
}
