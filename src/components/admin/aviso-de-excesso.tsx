import { Link } from "@tanstack/react-router";
import { AlertTriangle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useExcessoDeProfissionais } from "@/hooks/use-excesso-de-profissionais";
import { formatDateLocal, fusoValido } from "@/lib/comum/datetime";

/**
 * Mais profissionais ativos do que o plano permite. O prazo conta da primeira vez que a dona vê este aviso, e ele fica
 * depois do prazo: ninguém é desativado sozinho.
 */
export function AvisoDeExcesso({ shopId, fuso }: { shopId: string; fuso: string }) {
  const excesso = useExcessoDeProfissionais(shopId);
  if (!excesso) return null;
  const data = formatDateLocal(excesso.prazo, fusoValido(fuso));
  return (
    <div
      role="status"
      className={`mb-4 flex flex-col gap-3 rounded-lg border p-4 md:flex-row md:items-center md:justify-between ${
        excesso.vencido
          ? "border-destructive/50 bg-destructive/10"
          : "border-status-aviso/50 bg-status-aviso/10"
      }`}
    >
      <div className="flex min-w-0 items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <div className="min-w-0 text-sm">
          <p className="font-semibold">
            Você tem {excesso.ativos} profissionais ativos, e seu plano permite {excesso.limite}
          </p>
          <p className="text-muted-foreground">
            {excesso.vencido
              ? `O prazo para ajustar terminou em ${data}.`
              : `Você tem até ${data} para ajustar.`}{" "}
            Escolha quem fica ativo<span className="so-web"> ou mude de plano</span>. Ninguém é
            desativado sozinho.
          </p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        <Button asChild size="sm" variant="outline">
          <Link to="/admin/profissionais">Escolher quem fica ativo</Link>
        </Button>
        <Button asChild size="sm">
          <Link to="/planos">Mudar de plano</Link>
        </Button>
      </div>
    </div>
  );
}
