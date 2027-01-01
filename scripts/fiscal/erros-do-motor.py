"""Os corpos de erro do motor fiscal (LMPrado-DZ23/open_notas_br), montados pelas funções DELE, sem emitir nada.

Recusa do órgão, dúvida e cancelamento na rede não saem do dublê da SEFIN. Aqui o motor monta o erro com as mesmas classes que as
rotas usam (ErroSefin, ErroDeCliente, de_http_exception) e o JSON vira a prova de tests/unit/contrato-do-motor.test.ts.

Uso, com as dependências do motor instaladas:  python scripts/fiscal/erros-do-motor.py <pasta do motor>
"""

import json
import os
import pathlib
import subprocess
import sys

RAIZ = pathlib.Path(sys.argv[1]).resolve()
SAIDA = pathlib.Path(__file__).resolve().parents[2] / "tests/fixtures/motor-fiscal/erros.json"
os.environ.update(ENVIRONMENT="test", NFSE_ADAPTER="mock", LOG_LEVEL="ERROR")
sys.path[:0] = [str(RAIZ), str(RAIZ / "src")]

from app.core.catalogo_erros import CodigoErro, problema  # noqa: E402
from app.core.errors import de_http_exception  # noqa: E402
from app.nfse import cancelamento_em_voo, tentativa  # noqa: E402
from app.nfse.errors import ErroSefin, MensagemSefin, TipoErroFiscal  # noqa: E402

CPF = "111.444.777-35"


def da_sefin(tipo: TipoErroFiscal, codigo: str | None = None) -> ErroSefin:
    mensagens = [MensagemSefin(codigo, f"recusa sobre o CPF {CPF}")] if codigo else []
    return ErroSefin(tipo, "a SEFIN respondeu", mensagens, ambiente="2")


def http(status: int, detalhe: object) -> dict:
    return {"status": status, "corpo": de_http_exception(status, detalhe).para_dict()}


def de_cliente(erro) -> dict:
    corpo = problema(erro.codigo, detalhe=erro.detalhe, **erro.extras)
    return {"status": corpo.status, "corpo": corpo.para_dict()}


def do_catalogo(codigo: CodigoErro) -> dict:
    corpo = problema(codigo)
    return {"status": corpo.status, "corpo": corpo.para_dict()}


# como app/api/v1/integracoes.py (emissão) e app/api/v1/emissoes.py (cancelamento) levantam cada um
emissao = {
    tipo.value: http(422, {"motivo": tipo.value, "mensagem": str(da_sefin(tipo, "E0207"))})
    for tipo in TipoErroFiscal
}
for motivo in ("tenant_sem_pre_requisito", "certificado_invalido", "pedido_recusado"):
    emissao[motivo] = http(422, {"motivo": motivo, "mensagem": "texto do motor"})
for codigo in ("AUSENTE", "VENCIDO", "CADEIA_INVALIDA", "REVOGADO"):
    emissao[f"CERTIFICADO_{codigo}"] = do_catalogo(CodigoErro[f"CERTIFICADO_{codigo}"])
emissao["IDEMPOTENCIA_CONFLITO"] = do_catalogo(CodigoErro.IDEMPOTENCIA_CONFLITO)
emissao["IDEMPOTENCIA_EM_ANDAMENTO"] = de_cliente(tentativa.em_andamento("emissão na rede"))

cancelamento = {tipo.value: http(502, da_sefin(tipo, "E0001").as_dict()) for tipo in TipoErroFiscal}
cancelamento["prazo"] = http(502, da_sefin(TipoErroFiscal.REJEICAO, "E0822").as_dict())
cancelamento["na_rede"] = de_cliente(tentativa.em_andamento("cancelamento na rede"))
cancelamento["concluido_por_outra"] = de_cliente(cancelamento_em_voo.concluido_por_outra())
cancelamento["em_texto"] = http(409, "a nota não pode ser cancelada")

versao = subprocess.run(
    ["git", "-C", str(RAIZ), "rev-parse", "HEAD"], capture_output=True, text=True, check=True
).stdout.strip()
SAIDA.write_text(
    json.dumps(
        {"motor": versao, "emissao": emissao, "cancelamento": cancelamento},
        ensure_ascii=False,
        indent=2,
    )
    + "\n",
    encoding="utf-8",
    newline="\n",
)
print(f"{SAIDA}: {len(emissao)} de emissão, {len(cancelamento)} de cancelamento")
