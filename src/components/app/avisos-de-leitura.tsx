import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

/**
 * Avisos das telas do cliente (/app) quando uma leitura do banco falha.
 * Falha nunca vira lista vazia: a pessoa acharia que o dado sumiu.
 */
export function FalhaAoCarregar({ oQue, onTentar }: { oQue: string; onTentar: () => void }) {
  return (
    <Card className="p-6 text-center text-sm" role="alert">
      Não foi possível carregar {oQue} agora.{" "}
      <Button variant="link" className="h-auto p-0 any-pointer-coarse:min-h-11" onClick={onTentar}>
        Tentar de novo
      </Button>
    </Card>
  );
}

/** O nome da loja é só rótulo: a lista aparece sem ele, com este aviso discreto. */
export function SemNomeDaLoja({ onTentar }: { onTentar: () => void }) {
  return (
    <p className="text-sm text-muted-foreground" role="status">
      O nome do estabelecimento não carregou agora.{" "}
      <Button variant="link" className="h-auto p-0 any-pointer-coarse:min-h-11" onClick={onTentar}>
        Tentar de novo
      </Button>
    </p>
  );
}

/** Endereço e mapa são complemento: a lista aparece sem eles, com este aviso discreto. */
export function SemEnderecoDaLoja({ onTentar }: { onTentar: () => void }) {
  return (
    <p className="text-sm text-muted-foreground" role="status">
      O endereço não carregou agora.{" "}
      <Button variant="link" className="h-auto p-0 any-pointer-coarse:min-h-11" onClick={onTentar}>
        Tentar de novo
      </Button>
    </p>
  );
}
