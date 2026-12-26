import { CalendarDays } from "lucide-react";

import { Button } from "@/components/ui/button";

/**
 * "Agendar agora" à mão no celular: no pé da tela, abaixo de `lg`, onde o cartão
 * com o botão sai da vista ao rolar. O pai precisa ter a classe `group/vitrine`:
 * enquanto um campo está em foco a barra some, para não cobrir o que se digita.
 * Em tela muito baixa (celular deitado) não aparece: ali vale o botão do cartão,
 * e a página nunca mostra os dois.
 */
export function BarraDeAgendar({ slug }: { slug: string }) {
  return (
    <div
      data-testid="barra-de-agendar"
      className="sticky bottom-0 z-40 border-t border-border bg-background px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] group-has-[input:focus]/vitrine:hidden group-has-[textarea:focus]/vitrine:hidden group-has-[select:focus]/vitrine:hidden lg:hidden [@media(max-height:400px)]:hidden"
    >
      <Button asChild size="lg" className="w-full bg-gold text-gold-foreground hover:bg-gold/90">
        <a href={`/agendar/${slug}`}>
          <CalendarDays className="mr-2 h-4 w-4" aria-hidden="true" /> Agendar agora
        </a>
      </Button>
    </div>
  );
}
