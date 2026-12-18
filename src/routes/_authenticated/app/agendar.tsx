import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

export const Route = createFileRoute("/_authenticated/app/agendar")({
  component: BookFromApp,
});

type Loja = { id: string; slug: string; nome: string };
type Estado =
  | { tipo: "carregando" }
  | { tipo: "erro" }
  | { tipo: "sem_ficha" }
  | { tipo: "fora_da_vitrine" }
  | { tipo: "lojas"; lojas: Loja[] };

/**
 * Agendar a partir do app do cliente. Antes lia o endereço da loja em
 * public.shops, que o cliente puro não pode ler (RLS só de membros e da dona):
 * ele sempre via "não vinculada". Agora as lojas das fichas do cliente vêm da
 * vitrine pública (marketplace_shops), a mesma do "agendar de novo" do
 * histórico: só a loja que está recebendo agendamento ganha o link.
 */
function BookFromApp() {
  const { user } = useAuth();
  // o efeito depende do id, não do objeto (uma referência nova a cada render
  // recarregaria sem parar)
  const uid = user?.id ?? null;
  const [estado, setEstado] = useState<Estado>({ tipo: "carregando" });
  // só a resposta da leitura mais recente vale
  const ultima = useRef(0);

  const carregar = useCallback(async (uid: string) => {
    const minha = ++ultima.current;
    const vale = () => ultima.current === minha;
    setEstado({ tipo: "carregando" });
    try {
      const fichas = await supabase
        .from("clients")
        .select("shop_id")
        .or(`auth_user_id.eq.${uid},user_id.eq.${uid}`);
      if (fichas.error || !Array.isArray(fichas.data)) throw fichas.error ?? new Error("sem lista");
      // ids nulos não vão ao filtro; cada loja uma vez só
      const ids = [
        ...new Set(
          (fichas.data as Array<{ shop_id: string | null }>)
            .map((f) => f.shop_id)
            .filter((id): id is string => !!id),
        ),
      ];
      if (ids.length === 0) {
        if (vale()) setEstado({ tipo: "sem_ficha" });
        return;
      }
      const vitrine = await supabase
        .from("marketplace_shops")
        .select("id, slug, name")
        .in("id", ids);
      if (vitrine.error || !Array.isArray(vitrine.data))
        throw vitrine.error ?? new Error("sem lista");
      const porLoja = new Map<string, Loja>();
      for (const l of vitrine.data) {
        if (l.id && l.slug && !porLoja.has(l.id))
          porLoja.set(l.id, { id: l.id, slug: l.slug, nome: l.name ?? "Estabelecimento" });
      }
      const lojas = [...porLoja.values()].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
      if (!vale()) return;
      setEstado(lojas.length === 0 ? { tipo: "fora_da_vitrine" } : { tipo: "lojas", lojas });
    } catch (e) {
      // o motivo técnico fica no console; a tela mostra só a frase
      console.error("[app/agendar] leitura das lojas falhou", {
        motivo:
          e instanceof Error
            ? e.message
            : ((e as { message?: string } | null)?.message ?? "desconhecido"),
      });
      if (vale()) setEstado({ tipo: "erro" });
    }
  }, []);

  useEffect(() => {
    if (!uid) {
      // sem usuário (saiu da conta): nada do anterior fica na tela
      ultima.current += 1;
      setEstado({ tipo: "carregando" });
      return;
    }
    void carregar(uid);
    return () => {
      ultima.current += 1;
    };
  }, [uid, carregar]);

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Agendar</h1>
      {estado.tipo === "carregando" ? (
        <div className="flex justify-center p-8" role="status" aria-label="Carregando">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden="true" />
        </div>
      ) : estado.tipo === "erro" ? (
        <Card className="p-6 text-center space-y-3" role="alert">
          <AlertTriangle className="h-6 w-6 mx-auto text-destructive" aria-hidden="true" />
          <p className="text-sm text-muted-foreground">
            Não foi possível carregar seus estabelecimentos agora.
          </p>
          <Button
            variant="outline"
            size="sm"
            className="min-h-11"
            onClick={() => uid && void carregar(uid)}
          >
            Tentar de novo
          </Button>
        </Card>
      ) : estado.tipo === "sem_ficha" ? (
        <Card className="p-6 text-center text-sm text-muted-foreground" role="status">
          Sua conta ainda não está vinculada a um estabelecimento. Faça um primeiro agendamento pelo
          link do estabelecimento.
        </Card>
      ) : estado.tipo === "fora_da_vitrine" ? (
        <Card className="p-6 text-center text-sm text-muted-foreground" role="status">
          O estabelecimento onde você tem cadastro não está recebendo agendamentos pelo app agora.
          Fale direto com ele para marcar.
        </Card>
      ) : (
        <div className="text-center space-y-3">
          <p className="text-sm text-muted-foreground">
            {estado.lojas.length === 1
              ? "Marque um novo horário no seu estabelecimento."
              : "Escolha em qual estabelecimento quer marcar o horário."}
          </p>
          <ul className="flex flex-col items-center gap-2">
            {estado.lojas.map((l) => (
              <li key={l.id}>
                <a
                  href={`/agendar/${l.slug}`}
                  className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 any-pointer-coarse:min-h-11 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                >
                  {estado.lojas.length === 1 ? "Abrir agendamento" : `Agendar em ${l.nome}`}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
