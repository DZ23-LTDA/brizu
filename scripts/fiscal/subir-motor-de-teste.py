"""Sobe o motor fiscal (LMPrado-DZ23/open_notas_br) neste PC para gravar o contrato com o Brizu. Nenhum byte sai da máquina.

- Só em 127.0.0.1, com NFSE_ADAPTER=mock: quem responde no lugar da SEFIN é o dublê do próprio motor.
- Toda conexão para fora é barrada e escrita na saída de erro como REDE BARRADA.
- Os endereços da SEFIN apontam para esta máquina, numa porta fechada: mesmo sem o dublê, nada chegaria ao governo.
- O motor exige certificado até com o dublê. Aqui ele é FICTÍCIO: a AC inventada e o gerador são os dos testes do motor, nasce na
  memória deste processo e some com ele. Nunca aponte este roteiro para um .pfx de verdade.
- O texto do serviço (ou a explicação do cancelamento) comanda o dublê: [queda], [recusa], [fora do ar] e [prazo].

Precisa de um PostgreSQL vazio e local, com as migrações do motor aplicadas (alembic upgrade head).

Uso:  DATABASE_URL=postgresql+asyncpg://... python scripts/fiscal/subir-motor-de-teste.py <pasta do motor> [porta]
Depois, em outro terminal:
      CONTRATO_MOTOR_URL=http://127.0.0.1:18977 npx vitest run tests/unit/contrato-do-motor.test.ts
"""

import asyncio
import ipaddress
import os
import socket
import subprocess
import sys
from urllib.parse import urlsplit

RAIZ = os.path.abspath(sys.argv[1])
PORTA = int(sys.argv[2]) if len(sys.argv) > 2 else 18977


def local(host: object) -> bool:
    texto = host.decode() if isinstance(host, bytes) else host
    if texto in (None, "", "localhost"):
        return True
    try:
        return ipaddress.ip_address(str(texto).split("%", 1)[0]).is_loopback
    except ValueError:
        return False


def barrar(host: object) -> None:
    print("REDE BARRADA", host, file=sys.stderr, flush=True)


if not local(urlsplit(os.environ.get("DATABASE_URL", "//fora")).hostname):
    sys.exit("DATABASE_URL tem de ser um banco desta máquina")

os.environ.update(
    ENVIRONMENT="test",
    NFSE_ADAPTER="mock",
    MASTER_ENCRYPTION_KEY="",
    ADMIN_BOOTSTRAP_ABERTO="true",
    LOG_LEVEL="WARNING",
    LOG_JSON="false",
    REDIS_URL="redis://127.0.0.1:1/0",
    SEFIN_BASE_URL="https://127.0.0.1:1",
    SEFIN_HOMOLOGACAO_BASE_URL="https://127.0.0.1:1",
    SEFIN_PRODUCAO_BASE_URL="https://127.0.0.1:1",
)

_resolver = socket.getaddrinfo


def resolver(host, *resto, **nomes):
    if local(host):
        return _resolver(host, *resto, **nomes)
    if str(host).endswith(".teste.invalid"):
        # o motor confere o endereço do aviso antes de guardar; este existe só aqui, e ninguém conecta nele
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]
    barrar(host)
    raise socket.gaierror(socket.EAI_NONAME, "saída de rede barrada")


def travar(nome: str) -> None:
    original = getattr(socket.socket, nome)

    def conectar(self, endereco):
        if isinstance(endereco, tuple) and not local(endereco[0]):
            barrar(endereco[0])
            raise OSError("saída de rede barrada")
        return original(self, endereco)

    setattr(socket.socket, nome, conectar)


socket.getaddrinfo = resolver
travar("connect")
travar("connect_ex")

sys.path[:0] = [RAIZ, os.path.join(RAIZ, "src")]
os.chdir(RAIZ)


def montar():
    """Só no processo principal: o que desenha o PDF nasce importando este arquivo, e precisa da trava, não do motor."""
    git = ["git", "-C", RAIZ]
    commit = subprocess.check_output([*git, "rev-parse", "HEAD"], text=True).strip()
    if subprocess.check_output([*git, "status", "--porcelain", "-uno"], text=True).strip():
        sys.exit("a pasta do motor tem arquivo mudado: a fita diria uma versão que não é a dela")

    from datetime import timedelta

    from tests.icp_sintetica import PADRAO

    os.environ["CERTIFICADO_RAIZES_SINTETICAS_PEM"] = PADRAO.raiz_pem

    import httpx
    from app.api.v1 import emissoes
    from app.main import app
    from app.nfse import factory, tentativa
    from app.nfse.adapter import SefinMockAdapter
    from app.nfse.errors import ErroSefin, MensagemSefin, TipoErroFiscal
    from fastapi import Header
    from tests.test_fase2_certificado import SENHA, gerar_pfx

    def recusa(codigo: str, texto: str) -> ErroSefin:
        return ErroSefin(
            TipoErroFiscal.REJEICAO, "a SEFIN recusou", [MensagemSefin(codigo, texto)], ambiente="2"
        )

    QUEDA = (TipoErroFiscal.AMBIGUO, "a conexão caiu antes da resposta")

    class Sefin(SefinMockAdapter):
        """O dublê do motor, um só para todos os pedidos (a SEFIN é uma só), que falha quando o texto manda."""

        #: Depois de uma queda a SEFIN some até /_teste/voltar: senão o motor pergunta na hora e descobre tudo sozinho.
        sumiu = False

        def cair(self) -> None:
            self.sumiu = True
            raise ErroSefin(*QUEDA)

        def consultar_dps(self, id_dps):
            if self.sumiu:
                raise ErroSefin(*QUEDA)
            return super().consultar_dps(id_dps)

        def consultar_evento(self, chave, tipo, n_seq=1):
            if self.sumiu:
                raise ErroSefin(*QUEDA)
            return super().consultar_evento(chave, tipo, n_seq)

        def emitir(self, dps_assinada):
            if b"[recusa]" in dps_assinada:
                raise recusa("E0207", "CPF do tomador não encontrado no cadastro CPF.")
            if b"[fora do ar]" in dps_assinada:
                raise ErroSefin(TipoErroFiscal.INDISPONIVEL, "não foi possível conectar na SEFIN")
            resposta = super().emitir(dps_assinada)
            if b"[queda]" in dps_assinada:
                self.cair()  # a nota existe, e quem pediu não soube
            return resposta

        def registrar_evento(self, chave, pedido_assinado, *, operacao="o evento"):
            if b"[prazo]" in pedido_assinado:
                raise recusa("E0822", "O prazo para o cancelamento da NFS-e expirou.")
            resposta = super().registrar_evento(chave, pedido_assinado, operacao=operacao)
            if b"[queda]" in pedido_assinado:
                self.cair()
            return resposta

    SEFIN = Sefin()
    for modulo in (emissoes, factory):
        modulo.SefinMockAdapter = lambda *_, **__: SEFIN

    @app.post("/_teste/certificado")
    async def certificado_ficticio(x_api_key: str = Header(), cnpj: str = "11222333000181") -> dict:
        """Põe o certificado fictício na conta, pela rota de verdade. Ele não sai deste processo."""
        interno = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1")
        async with interno:
            r = await interno.post(
                "/v1/me/certificados",
                files={"arquivo": ("ficticio.pfx", gerar_pfx(cnpj=cnpj), "application/x-pkcs12")},
                data={"senha": SENHA.decode(), "apelido": "ficticio"},
                headers={"X-API-Key": x_api_key},
            )
        return {"status": r.status_code, "corpo": None if r.status_code == 201 else r.text}

    @app.post("/_teste/notas-na-sefin")
    async def notas_na_sefin() -> dict:
        """Quantas notas o dublê da SEFIN fez desde que subiu. É o que prova que repetir não faz duas."""
        return {"total": len(SEFIN._emitidas)}

    @app.post("/_teste/versao")
    async def versao() -> dict:
        return {"commit": commit}

    @app.post("/_teste/voltar")
    async def voltar() -> dict:
        """A SEFIN volta, e a tentativa sem resposta já pode ser retomada, sem esperar os 10 minutos do motor."""
        SEFIN.sumiu = False
        tentativa.RESERVA = timedelta(0)
        return {}

    return app


async def servir() -> None:
    import uvicorn

    await uvicorn.Server(
        uvicorn.Config(montar(), host="127.0.0.1", port=PORTA, log_level="warning")
    ).serve()


if __name__ == "__main__":
    # o laço Proactor do Windows conecta sem passar por socket.connect e furaria a trava
    fabrica = asyncio.SelectorEventLoop
    with asyncio.Runner(loop_factory=fabrica) as corredor:
        corredor.run(servir())
