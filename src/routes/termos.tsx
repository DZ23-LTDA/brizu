import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { ControladorDados } from "@/components/public/controlador-dados";
import { PublicLayout } from "@/components/public/public-layout";
import { TextoDosTermos } from "@/components/public/texto-dos-termos";
import { formatDateLocal } from "@/lib/comum/datetime";
import { seoMeta } from "@/lib/conteudo/seo";
import { lerTermos, type TermosLidos } from "@/lib/conteudo/termos";
import { FUSO_PLATAFORMA } from "@/lib/shop-clock";

const dia = (iso: string) => formatDateLocal(iso, FUSO_PLATAFORMA);

/** `?versao=N` abre uma versão exata: é o link de quem vai aceitar e o de quem quer reler o que aceitou. */
export const Route = createFileRoute("/termos")({
  validateSearch: (busca: Record<string, unknown>): { versao?: number } => {
    const n = Number(busca.versao);
    return Number.isInteger(n) && n > 0 && n < 100_000 ? { versao: n } : {};
  },
  loaderDeps: ({ search }) => ({ versao: search.versao }),
  loader: async ({ deps }): Promise<{ termos: TermosLidos | null; falhou: boolean }> => {
    try {
      return { termos: await lerTermos(deps.versao), falhou: false };
    } catch (erro) {
      console.error("[termos] leitura falhou", erro);
      return { termos: null, falhou: true };
    }
  },
  head: () =>
    seoMeta({
      title: "Termos de Uso — Brizu",
      description:
        "Termos de uso da plataforma Brizu: regras para clientes que agendam e para negócios que usam a agenda, os lembretes no WhatsApp e os pagamentos online.",
      path: "/termos",
    }),
  component: TermsPage,
});

function situacao({ versao, versoes, emVigor }: TermosLidos): string {
  if (versao.numero === emVigor)
    return `Versão ${versao.numero}, em vigor desde ${dia(versao.vale_desde)}.`;
  if (versao.numero > emVigor)
    return `Versão ${versao.numero}, já publicada. Passa a valer em ${dia(versao.vale_desde)}.`;
  const seguinte = versoes.find((v) => v.numero === versao.numero + 1);
  return `Versão ${versao.numero}, antiga. Valeu de ${dia(versao.vale_desde)}${seguinte ? ` a ${dia(seguinte.vale_desde)}` : ""}.`;
}

function TermsPage() {
  const { termos, falhou } = Route.useLoaderData();
  const router = useRouter();
  const [tentando, setTentando] = useState(false);

  async function tentar() {
    setTentando(true);
    try {
      await router.invalidate();
    } finally {
      setTentando(false);
    }
  }

  if (!termos) {
    return (
      <PublicLayout title="Termos de Uso">
        {falhou ? (
          <AvisoDeErro
            mensagem="Não foi possível carregar os termos agora."
            onTentar={() => void tentar()}
            tentando={tentando}
          />
        ) : (
          <p>
            Esta versão dos termos não existe.{" "}
            <Link to="/termos" className="underline">
              Ler a que está em vigor
            </Link>
          </p>
        )}
      </PublicLayout>
    );
  }

  const outras = termos.versoes.filter((v) => v.numero !== termos.versao.numero);
  return (
    <PublicLayout title="Termos de Uso" subtitle={situacao(termos)}>
      <div className="texto-de-leitura">
        {termos.versao.numero !== termos.emVigor && (
          <p>
            <Link to="/termos">Ler a versão {termos.emVigor}, que está em vigor</Link>
          </p>
        )}
        <ControladorDados />
        <TextoDosTermos texto={termos.texto} />
        {outras.length > 0 && (
          <>
            <h2>Outras versões</h2>
            <ul>
              {outras.map((v) => (
                <li key={v.numero}>
                  <Link to="/termos" search={{ versao: v.numero }}>
                    Versão {v.numero}, de {dia(v.vale_desde)}
                  </Link>
                  : {v.resumo}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </PublicLayout>
  );
}
