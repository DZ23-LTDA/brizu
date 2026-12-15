import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Card } from "@/components/ui/card";

export const Route = createFileRoute("/_authenticated/app/agendar")({
  component: BookFromApp,
});

function BookFromApp() {
  const { user } = useAuth();
  const [shopSlug, setShopSlug] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) return;
    (async () => {
      const { data: clients } = await supabase
        .from("clients")
        .select("shop_id")
        .or(`auth_user_id.eq.${user.id},user_id.eq.${user.id}`)
        .limit(1)
        .maybeSingle();
      const shopId = (clients as { shop_id: string } | null)?.shop_id;
      if (!shopId) {
        setLoading(false);
        return;
      }
      const { data: shop } = await supabase
        .from("shops")
        .select("slug")
        .eq("id", shopId)
        .maybeSingle();
      const slug = (shop as { slug: string } | null)?.slug ?? null;
      setShopSlug(slug);
      setLoading(false);
    })();
  }, [user]);

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Agendar</h1>
      {loading ? (
        <div className="flex justify-center p-8">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : !shopSlug ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">
          Sua conta ainda não está vinculada a um estabelecimento. Faça um primeiro agendamento pelo
          link do estabelecimento.
        </Card>
      ) : (
        <div className="text-center space-y-3">
          <p className="text-sm text-muted-foreground">
            Marque um novo horário no seu estabelecimento.
          </p>
          <a
            href={`/agendar/${shopSlug}`}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 any-pointer-coarse:min-h-11 text-sm font-medium text-primary-foreground hover:bg-primary/90"
          >
            Abrir agendamento
          </a>
        </div>
      )}
    </div>
  );
}
