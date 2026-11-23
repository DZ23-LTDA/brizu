import { createFileRoute, Link } from "@tanstack/react-router";
import { Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

export const Route = createFileRoute("/_authenticated/app/pagamento/pendente")({
  component: () => (
    <div className="container max-w-md py-12">
      <Card>
        <CardContent className="pt-8 text-center space-y-4">
          <Clock className="h-16 w-16 text-yellow-700 dark:text-yellow-400 mx-auto" />
          <h1 className="text-2xl font-bold">Pagamento em análise</h1>
          <p className="text-muted-foreground">
            Vamos te avisar assim que a operação for concluída.
          </p>
          {/* "Voltar ao início" ia para /app/historico, que é o histórico de
              agendamentos, não o início. */}
          <Button asChild className="w-full">
            <Link to="/app">Voltar ao início</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  ),
});
