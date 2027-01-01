import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useTextoAtrasado } from "@/hooks/use-texto-atrasado";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import {
  Star,
  Clock,
  LayoutGrid,
  Users,
  UserSquare2,
  CalendarDays,
  MessageSquare,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { EVENTO_ABRIR_BUSCA } from "@/lib/comum/busca-do-painel";
import { filtroContemTexto, termoDeBuscaSeguro } from "@/lib/comum/busca-segura";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

type NavLeaf = { to: string; label: string };

export function CommandPalette({
  flatNav,
  favorites,
  recents,
}: {
  flatNav: NavLeaf[];
  favorites: string[];
  recents: string[];
}) {
  const doRamo = useTextoDoRamo();
  const { shop } = useActiveShop({ kind: "admin" });
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<
    {
      type: "client" | "professional" | "appointment" | "conversation";
      id: string;
      label: string;
      to: string;
    }[]
  >([]);
  // a busca de clientes passa pelo teto de leitura (20261124003661); sem atraso, CADA tecla gastaria o
  // teto. O campo mostra `query` ao vivo, mas a consulta só roda no texto já "descansado".
  const buscaAtrasada = useTextoAtrasado(query);
  // o erro da busca de clientes (teto estourado, rede) não pode virar "Nenhum resultado" em silêncio:
  // os outros resultados aparecem e um aviso diz que os clientes não puderam ser buscados.
  const [clientesFalharam, setClientesFalharam] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    const onAbrir = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(EVENTO_ABRIR_BUSCA, onAbrir);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(EVENTO_ABRIR_BUSCA, onAbrir);
    };
  }, []);

  useEffect(() => {
    if (!buscaAtrasada || buscaAtrasada.length < 2) {
      setResults([]);
      setClientesFalharam(false);
      return;
    }
    // SEC-006 (P1): a busca global consultava clients, professionals, appointments
    // e whatsapp_conversations SEM filtro de loja, devolvendo nome e telefone.
    // Era o único ponto do produto que delegava 100% do isolamento à RLS — e para
    // um usuário com acesso a mais de uma loja, misturava dados das duas na mesma
    // lista. Agora a busca é sempre escopada na loja ativa.
    const shopId = shop?.id;
    if (!shopId) {
      setResults([]);
      setClientesFalharam(false);
      return;
    }

    // O texto digitado ia cru para dentro do .or() do PostgREST: vírgula quebrava
    // o filtro e parêntese o alterava em silêncio (F24). Agora só passa o termo
    // permitido, e dentro do .or() ele vai entre aspas.
    const termoSeguro = termoDeBuscaSeguro(buscaAtrasada);
    const filtroCliente = filtroContemTexto(buscaAtrasada, ["name", "phone"]);
    const filtroConversa = filtroContemTexto(buscaAtrasada, ["contact_name", "phone"]);
    if (!termoSeguro || !filtroCliente || !filtroConversa) {
      setResults([]);
      setClientesFalharam(false);
      return;
    }
    const term = `%${termoSeguro}%`;
    const ctrl = new AbortController();
    // resultados da busca anterior (ou da loja anterior) somem já na nova busca
    setResults([]);
    (async () => {
      const [clients, pros, appts, convs] = await Promise.all([
        // 3661: o contato sai por função (com teto e registro); a busca por nome ou telefone é no servidor
        supabase.rpc("brizu_lista_de_clientes", {
          _shop_id: shopId,
          _segmento: null,
          _busca: buscaAtrasada,
          _cursor: null,
          _tamanho: 5,
        }),
        supabase
          .from("professionals")
          .select("id,name")
          .eq("shop_id", shopId)
          .ilike("name", term)
          .limit(5),
        // appointments nao tem client_name nem start_at (e `starts_at`, e o
        // nome vive em clients). Com as colunas erradas o PostgREST devolvia
        // 400 e a busca global NUNCA achava um agendamento. `!inner` e
        // obrigatorio para filtrar pelo campo do embed.
        supabase
          .from("appointments")
          .select("id,starts_at,clients!inner(name)")
          .eq("shop_id", shopId)
          .ilike("clients.name", term)
          .limit(5),
        supabase
          .from("whatsapp_conversations")
          .select("id,contact_name,phone")
          .eq("shop_id", shopId)
          .or(filtroConversa)
          .limit(5),
      ]);
      if (ctrl.signal.aborted) return;
      // o erro da busca de clientes não some: aparece como aviso, sem derrubar os outros resultados
      setClientesFalharam(Boolean(clients.error));
      const out: typeof results = [];
      const fichasCliente =
        (
          clients.data as unknown as {
            fichas?: Array<{ id: string; name: string; phone: string | null }>;
          } | null
        )?.fichas ?? [];
      fichasCliente.forEach((c) =>
        out.push({
          type: "client",
          id: c.id,
          label: `${c.name}${c.phone ? ` · ${c.phone}` : ""}`,
          to: "/admin/clientes",
        }),
      );
      pros.data?.forEach((p) =>
        out.push({ type: "professional", id: p.id, label: p.name, to: "/admin/profissionais" }),
      );
      type AppointmentSearchRow = {
        id: string;
        starts_at: string | null;
        clients: { name: string | null } | null;
      };
      (appts.data as unknown as AppointmentSearchRow[] | null)?.forEach((a) =>
        out.push({
          type: "appointment",
          id: a.id,
          label: `${a.clients?.name ?? "Agendamento"}`,
          to: "/admin/agenda",
        }),
      );
      convs.data?.forEach((c) =>
        out.push({
          type: "conversation",
          id: c.id,
          label: `${c.contact_name ?? c.phone}`,
          to: "/admin/atendimento",
        }),
      );
      setResults(out);
    })();
    return () => ctrl.abort();
  }, [buscaAtrasada, shop?.id]);

  const go = (to: string) => {
    setOpen(false);
    setQuery("");
    navigate({ to: to });
  };

  const favItems = flatNav.filter((n) => favorites.includes(n.to));
  const recentItems = recents
    .map((r) => flatNav.find((n) => n.to === r))
    .filter((x): x is NavLeaf => Boolean(x));

  return (
    <CommandDialog open={open} onOpenChange={setOpen}>
      <CommandInput
        placeholder={doRamo("Buscar módulos, clientes, profissionais, agendamentos...")}
        value={query}
        onValueChange={setQuery}
      />
      <CommandList>
        <CommandEmpty>Nenhum resultado.</CommandEmpty>

        {favItems.length > 0 && (
          <CommandGroup heading="⭐ Favoritos">
            {favItems.map((i) => (
              <CommandItem key={`f-${i.to}`} value={`fav ${i.label}`} onSelect={() => go(i.to)}>
                <Star className="mr-2 h-4 w-4 text-status-aviso-fg" />
                {i.label}
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {recentItems.length > 0 && (
          <CommandGroup heading="🕒 Recentes">
            {recentItems.map((i) => (
              <CommandItem key={`r-${i.to}`} value={`recent ${i.label}`} onSelect={() => go(i.to)}>
                <Clock className="mr-2 h-4 w-4" />
                {i.label}
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        <CommandSeparator />

        <CommandGroup heading="Módulos">
          {flatNav.map((i) => (
            <CommandItem key={i.to} value={i.label} onSelect={() => go(i.to)}>
              <LayoutGrid className="mr-2 h-4 w-4 opacity-60" />
              {i.label}
            </CommandItem>
          ))}
        </CommandGroup>

        {clientesFalharam && (
          <div role="status" className="px-3 py-2 text-xs text-status-aviso-fg">
            {doRamo(
              "Não foi possível buscar clientes agora (tente de novo em instantes). Os demais resultados aparecem abaixo.",
            )}
          </div>
        )}

        {results.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Resultados">
              {results.map((r) => {
                const Icon =
                  r.type === "client"
                    ? Users
                    : r.type === "professional"
                      ? UserSquare2
                      : r.type === "appointment"
                        ? CalendarDays
                        : MessageSquare;
                return (
                  <CommandItem
                    key={`${r.type}-${r.id}`}
                    value={`${r.type} ${r.label}`}
                    onSelect={() => go(r.to)}
                  >
                    <Icon className="mr-2 h-4 w-4 opacity-60" />
                    {r.label}
                    <span className="ml-auto text-xs">{r.type}</span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </>
        )}
      </CommandList>
    </CommandDialog>
  );
}
