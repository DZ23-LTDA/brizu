/** Atalho para "Excluir minha conta" (Apple 5.1.1(v), Google Play, LGPD). */
import { Link } from "@tanstack/react-router";
import { Trash2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

export function CartaoExcluirConta() {
  return (
    <Card className="space-y-3 p-5">
      <div>
        <h2 className="font-semibold">Excluir minha conta</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Apaga sua conta e seus dados pessoais do Brizu. Isso não pode ser desfeito.
        </p>
      </div>
      <Button asChild variant="outline" className="text-destructive">
        <Link to="/conta/excluir">
          <Trash2 className="mr-2 h-4 w-4" />
          Excluir minha conta
        </Link>
      </Button>
    </Card>
  );
}
