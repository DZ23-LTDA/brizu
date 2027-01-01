import { VitrineRodape } from "@/components/vitrine/vitrine-isolada";

/** 1.206: perfil escondido pela plataforma. Não diz o motivo nem aponta outros estabelecimentos. */
export function PerfilIndisponivel() {
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <main className="grid flex-1 place-items-center p-6 text-center">
        <div className="max-w-md">
          <h1 className="titulo-tela">Este perfil não está disponível no momento</h1>
          <p className="mt-2 text-muted-foreground">
            Se você já tem um horário marcado, fale direto com o estabelecimento.
          </p>
        </div>
      </main>
      <VitrineRodape />
    </div>
  );
}
