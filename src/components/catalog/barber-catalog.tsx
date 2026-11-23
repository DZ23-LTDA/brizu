import { useNavigate } from "@tanstack/react-router";
import { CalendarDays, ChevronLeft, ChevronRight, MapPin, Search, Scissors } from "lucide-react";
import { FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { ResponsiveImage } from "@/components/ui/responsive-image";
import { nomesDosRamos } from "@/lib/ramos";
import type { BarberCatalogResult } from "@/lib/barber-catalog.server";

export type CatalogSearch = {
  q: string;
  uf: string;
  cidade: string;
  bairro: string;
  servico: string;
  disponibilidade: "" | "sim";
  pagina: number;
};

export function BarberCatalog({
  result,
  search,
}: {
  result: BarberCatalogResult;
  search: CatalogSearch;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState(search.q);
  const [state, setState] = useState(search.uf);
  const [city, setCity] = useState(search.cidade);
  const [neighborhood, setNeighborhood] = useState(search.bairro);
  const [service, setService] = useState(search.servico);
  const [availability, setAvailability] = useState(search.disponibilidade);
  const pageCount = Math.max(1, Math.ceil(result.total / result.page_size));

  function submit(event: FormEvent) {
    event.preventDefault();
    navigate({
      to: "/sou-cliente",
      search: {
        q: query,
        uf: state.toUpperCase(),
        cidade: city,
        bairro: neighborhood,
        servico: service,
        disponibilidade: availability,
        pagina: 1,
      },
    });
  }

  function goToPage(page: number) {
    navigate({
      to: "/sou-cliente",
      search: { ...search, pagina: Math.min(pageCount, Math.max(1, page)) },
    });
  }

  return (
    <>
      <header className="grid items-end gap-8 border-b border-border pb-8 lg:grid-cols-[1fr_560px]">
        <div>
          <h1 className="font-display text-4xl font-black uppercase tracking-tighter sm:text-6xl">
            Encontre sua <span className="text-gold-ink">barbearia</span>
          </h1>
          <p className="mt-3 text-lg text-muted-foreground">
            Busque por nome, cidade, bairro ou serviço.
          </p>
        </div>
        <form onSubmit={submit} className="relative">
          <Search
            className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            maxLength={120}
            placeholder="Nome, cidade, bairro ou serviço"
            aria-label="Pesquisar barbearias"
            className="h-14 w-full rounded-md border border-input bg-background pl-12 pr-28 text-sm outline-none focus:ring-2 focus:ring-ring"
          />
          <Button
            type="submit"
            className="absolute right-2 top-2 h-10 bg-gold text-[#141B2D] hover:bg-gold/90"
          >
            Buscar
          </Button>
        </form>
      </header>

      <form
        onSubmit={submit}
        aria-label="Filtros do catálogo"
        className="grid gap-3 border-b border-border py-5 sm:grid-cols-2 lg:grid-cols-6"
      >
        <FilterInput label="Estado" value={state} onChange={setState} maxLength={2} />
        <FilterInput label="Cidade" value={city} onChange={setCity} />
        <FilterInput label="Bairro" value={neighborhood} onChange={setNeighborhood} />
        <FilterInput label="Serviços" value={service} onChange={setService} />
        <label className="grid gap-1 text-xs font-bold uppercase tracking-wide text-muted-foreground">
          Disponibilidade
          <select
            value={availability}
            onChange={(event) => setAvailability(event.target.value as "" | "sim")}
            className="h-10 rounded-md border border-input bg-background px-3 text-sm font-normal normal-case tracking-normal text-foreground"
          >
            <option value="">Todas</option>
            <option value="sim">Agenda habilitada</option>
          </select>
        </label>
        <Button type="submit" variant="outline" className="self-end">
          Aplicar filtros
        </Button>
      </form>

      <div className="flex items-center justify-between py-5 text-sm">
        <p role="status" className="font-semibold">
          {result.total.toLocaleString("pt-BR")}{" "}
          {result.total === 1 ? "barbearia encontrada" : "barbearias encontradas"}
        </p>
        <span className="text-muted-foreground">Mais relevantes</span>
      </div>

      {result.items.length ? (
        <ul className="divide-y divide-border border-y border-border">
          {result.items.map((profile) => {
            const unclaimed = profile.claim_state === "UNCLAIMED";
            const services = (profile.services ?? [])
              .slice(0, 4)
              .map((item) => item.nome ?? item.name)
              .filter(Boolean)
              .join(", ");
            return (
              <li key={profile.profile_id}>
                <article className="grid items-center gap-5 py-5 md:grid-cols-[150px_minmax(0,1fr)_280px]">
                  <ResponsiveImage
                    src={profile.image_url ?? "/defaults/barbershop-logo.png"}
                    alt={profile.image_url ? `Foto de ${profile.name}` : "Identidade padrão Brizu"}
                    width={300}
                    height={192}
                    className="h-24 w-full border border-border object-cover"
                  />
                  <div className="min-w-0">
                    <h2 className="truncate font-display text-2xl font-black uppercase tracking-tight">
                      <a href={`/${profile.slug}`} className="hover:text-gold-ink">
                        {profile.name}
                      </a>
                    </h2>
                    {nomesDosRamos(profile.ramos) ? (
                      <p className="mt-1 text-sm font-medium text-gold-ink">
                        {nomesDosRamos(profile.ramos)}
                      </p>
                    ) : null}
                    {[profile.neighborhood, profile.city, profile.state].filter(Boolean).length ? (
                      <p className="mt-2 flex items-center gap-2 text-sm text-muted-foreground">
                        <MapPin className="h-4 w-4 shrink-0" aria-hidden="true" />
                        {[profile.neighborhood, profile.city, profile.state]
                          .filter(Boolean)
                          .join(" — ")}
                      </p>
                    ) : null}
                    {services ? (
                      <p className="mt-2 flex items-center gap-2 truncate text-sm text-muted-foreground">
                        <Scissors className="h-4 w-4 shrink-0" aria-hidden="true" /> {services}
                      </p>
                    ) : null}
                  </div>
                  <div className="border-l-0 border-border md:border-l md:pl-6">
                    {unclaimed ? (
                      <>
                        <p className="text-sm font-semibold text-gold-ink">
                          Perfil ainda não reivindicado
                        </p>
                        <Button asChild variant="outline" className="mt-3 w-full">
                          <a href={`/reivindicar/${profile.slug}`}>
                            Esta barbearia é sua? Reivindicar perfil
                          </a>
                        </Button>
                      </>
                    ) : profile.booking_enabled ? (
                      <Button asChild className="w-full bg-gold text-[#141B2D] hover:bg-gold/90">
                        <a href={`/agendar/${profile.slug}`}>
                          <CalendarDays className="mr-2 h-4 w-4" aria-hidden="true" /> Agendar agora
                        </a>
                      </Button>
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        Perfil reivindicado; agenda ainda não habilitada.
                      </p>
                    )}
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="grid min-h-72 place-items-center border-y border-border py-12 text-center">
          <div>
            <Search className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden="true" />
            <h2 className="mt-4 text-xl font-bold">Nenhuma barbearia encontrada</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              Tente ajustar sua busca ou limpar os filtros.
            </p>
            <Button asChild variant="outline" className="mt-5">
              <a href="/sou-cliente">Limpar filtros</a>
            </Button>
          </div>
        </div>
      )}

      {pageCount > 1 ? (
        <nav
          aria-label="Paginação do catálogo"
          className="mt-8 flex items-center justify-center gap-3"
        >
          <Button
            type="button"
            variant="outline"
            disabled={search.pagina <= 1}
            onClick={() => goToPage(search.pagina - 1)}
          >
            <ChevronLeft className="mr-2 h-4 w-4" aria-hidden="true" /> Anterior
          </Button>
          <span className="text-sm text-muted-foreground">
            Página {search.pagina} de {pageCount}
          </span>
          <Button
            type="button"
            variant="outline"
            disabled={search.pagina >= pageCount}
            onClick={() => goToPage(search.pagina + 1)}
          >
            Próxima <ChevronRight className="ml-2 h-4 w-4" aria-hidden="true" />
          </Button>
        </nav>
      ) : null}
    </>
  );
}

function FilterInput({
  label,
  value,
  onChange,
  maxLength = 100,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
}) {
  return (
    <label className="grid gap-1 text-xs font-bold uppercase tracking-wide text-muted-foreground">
      {label}
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        maxLength={maxLength}
        className="h-10 rounded-md border border-input bg-background px-3 text-sm font-normal normal-case tracking-normal text-foreground"
      />
    </label>
  );
}
