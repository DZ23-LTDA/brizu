import { Link } from "@tanstack/react-router";

/**
 * A pergunta de desativar: o que some, o que continua e o que fazer em vez disso. Fica dentro de um parágrafo, por isso só
 * <span>. A gerente também desativa, mas a tela Acessos é só da dona: para ela, o nome da tela vai sem link.
 */
export function DescricaoDeDesativar({
  aviso,
  abreAcessos,
}: {
  aviso?: string | null;
  abreAcessos: boolean;
}) {
  return (
    <>
      <span className="block">
        {["O histórico será preservado.", aviso].filter(Boolean).join(" ")} Se o Google Agenda deste
        profissional estiver conectado, ele é desligado e não volta sozinho quando você reativar.
      </span>
      <span className="mt-2 block">
        Desativar não tira o acesso ao painel: isso é em{" "}
        {abreAcessos ? (
          <Link to="/admin/acessos" className="font-medium text-foreground underline">
            Acessos
          </Link>
        ) : (
          "Acessos"
        )}
        .
      </span>
      <span className="mt-2 block">Para férias ou folga, use um bloqueio na Agenda.</span>
    </>
  );
}
