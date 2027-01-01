import { createFileRoute, Link } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";

import { DiasEspeciais } from "@/components/admin/dias-especiais";
import { HorarioDoProfissional } from "@/components/admin/horario-do-profissional";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Card } from "@/components/ui/card";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { useHorariosDaEquipe } from "@/hooks/use-horarios-da-equipe";
import { relogioDaLoja } from "@/lib/shop-clock";

export const Route = createFileRoute("/_authenticated/admin/horarios-da-equipe")({
  component: HorariosDaEquipePage,
});

// o mesmo que is_shop_manager no banco; papel ainda desconhecido, e a recepção, só leem
const PAPEIS_QUE_EDITAM = new Set(["owner", "admin", "manager"]);

function HorariosDaEquipePage() {
  const { shop } = useActiveShop({ kind: "admin" });
  const shopId = shop?.id ?? null;
  const { contexts } = useUserContexts();
  const papel = contexts.find((c) => c.kind === "admin" && c.shopId === shopId)?.role;
  const podeEditar = !!papel && PAPEIS_QUE_EDITAM.has(papel);
  const { lidos, falhou, recarregar } = useHorariosDaEquipe(shopId);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Horário da equipe</h1>
        <p className="max-w-prose text-sm text-muted-foreground">
          {podeEditar
            ? "Quem trabalha em dias ou horas diferentes do estabelecimento tem o próprio horário. Só dá para reservar o que cabe nos dois."
            : "Os dias e as horas de cada profissional. Quem muda é a gestão."}
        </p>
      </div>

      {falhou ? (
        <AvisoDeErro
          mensagem="Não foi possível carregar o horário da equipe."
          onTentar={() => void recarregar()}
        />
      ) : !lidos ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Carregando…
        </p>
      ) : lidos.equipe.length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          Nenhum profissional ativo.
          {podeEditar && (
            <>
              {" "}
              <Link to="/admin/profissionais" className="text-primary underline">
                Cadastrar profissional
              </Link>
            </>
          )}
        </Card>
      ) : (
        <div className="space-y-4">
          {lidos.equipe.map((p) => (
            <HorarioDoProfissional
              key={`${p.professional_id}-${p.versao}`}
              pessoa={p}
              daLoja={lidos.daLoja}
              fuso={relogioDaLoja(shop)}
              podeEditar={podeEditar}
              onMudou={() => void recarregar()}
            />
          ))}
        </div>
      )}

      {/* a gestão vê e muda em Horário de funcionamento, que a recepção não abre */}
      {shopId && papel && !podeEditar && (
        <DiasEspeciais key={shopId} shopId={shopId} fuso={relogioDaLoja(shop)} podeEditar={false} />
      )}
    </div>
  );
}
