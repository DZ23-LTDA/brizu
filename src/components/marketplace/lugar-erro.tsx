import { Link, useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PublicFooter } from "@/components/public/public-footer";
import { PublicHeader } from "@/components/public/public-header";
import { logger } from "@/lib/infra/logger";
import { reportLovableError } from "@/lib/infra/lovable-error-reporting";
import { recoverFailedRoute } from "@/lib/infra/route-error-recovery";

/**
 * Tela de falha das páginas do marketplace por lugar (cidade com UF, cidade,
 * UF). A leitura que falha responde 500 com esta tela (TEC-16): diz que é uma
 * falha passageira, não que o lugar não tem negócios, e oferece tentar de novo.
 * Sem ela o erro caía no componente padrão do roteador, em inglês. Fica fora
 * dos arquivos de rota pelo mesmo motivo de CatalogErro (divisão de código).
 */
export function LugarErro({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const [tentando, setTentando] = useState(false);

  // mesma telemetria da boundary raiz: a falha não some em silêncio
  useEffect(() => {
    logger.error("Marketplace place page error", error);
    reportLovableError(error instanceof Error ? error : new Error(String(error)), {
      boundary: "marketplace_lugar",
    });
  }, [error]);

  async function tentarDeNovo() {
    setTentando(true);
    try {
      await recoverFailedRoute({ invalidate: () => router.invalidate(), reset });
    } catch (e) {
      logger.error("Marketplace place retry failed", e);
    } finally {
      setTentando(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <PublicHeader />
      <main className="mx-auto grid w-full max-w-7xl flex-1 place-items-center px-4 pb-16 pt-36 text-center sm:pt-40">
        <div role="alert" className="max-w-md">
          <MapPin className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden="true" />
          <h1 className="mt-4 text-2xl font-bold">
            Não conseguimos carregar os estabelecimentos agora
          </h1>
          <p className="mt-2 text-muted-foreground">
            É uma instabilidade passageira, não falta de negócios neste lugar. Tente novamente em
            instantes.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Button onClick={() => void tentarDeNovo()} disabled={tentando}>
              {tentando ? "Tentando…" : "Tentar novamente"}
            </Button>
            <Button variant="outline" asChild>
              <Link to="/sou-cliente">Ver todas as cidades</Link>
            </Button>
          </div>
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
