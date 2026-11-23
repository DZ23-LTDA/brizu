import { EMPRESA, MARCA } from "@/lib/marca";

/** Identificação da empresa controladora dos dados, para as páginas legais. */
export function ControladorDados() {
  return (
    <>
      <h2>Controlador dos dados</h2>
      <p>
        O Brizu ({MARCA.dominio}) é operado por <strong>{EMPRESA.razaoSocial}</strong> (
        {EMPRESA.nomeFantasia}), CNPJ {EMPRESA.cnpj}, com sede em {EMPRESA.endereco},{" "}
        {EMPRESA.cidadeUf}, CEP {EMPRESA.cep}. Contato e encarregado (DPO):{" "}
        <a href={`mailto:${MARCA.emailContato}`}>{MARCA.emailContato}</a>.
      </p>
    </>
  );
}
