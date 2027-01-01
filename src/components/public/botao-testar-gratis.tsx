import { Link } from "@tanstack/react-router";
import { Store } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TRIAL_LABEL } from "@/lib/financeiro/billing/trial";
import { cn } from "@/lib/utils";

type Props = {
  /** O ícone de loja antes do texto (decorativo: o nome acessível não muda). */
  icone?: boolean;
  /**
   * "padrao": o botão grande das páginas públicas.
   * "largo": ocupa a largura do cartão em que está (cartão do retorno, em /planos).
   */
  formato?: "padrao" | "largo";
};

/**
 * O botão dourado "Testar grátis por 30 dias" das páginas públicas: um texto, um
 * destino (o cadastro em /login) e as mesmas cores em toda página. Página pública
 * nenhuma monta este botão à mão (tests/unit/botao-testar-gratis.test.ts).
 *
 * Sem className de fora, de propósito: as cores do botão entram na conferência de
 * contraste sobre foto e textura (CLASSES_DE_COMPONENTE em
 * tests/unit/contraste-tokens.test.ts), e uma cor trocada por quem usa passaria
 * sem conferir. Variante nova entra aqui, não na página.
 */
export function BotaoTestarGratis({ icone = false, formato = "padrao" }: Props) {
  const largo = formato === "largo";
  return (
    <Button
      asChild
      size={largo ? "default" : "lg"}
      className={cn(
        "bg-gold text-gold-foreground hover:bg-gold/90",
        largo && "h-14 w-full rounded-xl text-sm font-bold",
      )}
    >
      <Link to="/login" search={{ cadastro: true }}>
        {icone && <Store className="mr-2 h-5 w-5" aria-hidden="true" />}
        Testar grátis por {TRIAL_LABEL}
      </Link>
    </Button>
  );
}
