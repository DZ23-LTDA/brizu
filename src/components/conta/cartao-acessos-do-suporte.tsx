/** Atalho para ver e encerrar os acessos da equipe do Brizu à conta. */
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

export function CartaoAcessosDoSuporte() {
  return (
    <Card className="space-y-3 p-5">
      <div>
        <h2 className="font-semibold">Acessos do suporte</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Veja quando a equipe do Brizu entrou na sua conta para ajudar, e encerre um acesso aberto.
        </p>
      </div>
      <Button asChild variant="outline">
        <Link to="/conta/suporte">Ver acessos do suporte</Link>
      </Button>
    </Card>
  );
}
