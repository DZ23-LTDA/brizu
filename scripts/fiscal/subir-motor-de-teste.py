"""Sobe o motor fiscal (LMPrado-DZ23/open_notas_br) neste PC para gravar o contrato com o Brizu. Nenhum byte sai da máquina.

- Só em 127.0.0.1, com NFSE_ADAPTER=mock: quem responde no lugar da SEFIN é o dublê do próprio motor.
- Toda conexão para fora é barrada e escrita na saída de erro como REDE BARRADA.
- Não recebe, não lê e não cria certificado.

Precisa de um PostgreSQL vazio e local, com as migrações do motor aplicadas (alembic upgrade head).

Uso:  DATABASE_URL=postgresql+asyncpg://... python scripts/fiscal/subir-motor-de-teste.py <pasta do motor> [porta]
Depois, em outro terminal:
      CONTRATO_MOTOR_URL=http://127.0.0.1:18977 CONTRATO_MOTOR_VERSAO=<commit> \
        npx vitest run tests/unit/contrato-do-motor.test.ts
"""

import asyncio
import ipaddress
import os
import socket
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

import uvicorn  # noqa: E402
from app.main import app  # noqa: E402


async def servir() -> None:
    await uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=PORTA, log_level="warning")
    ).serve()


if __name__ == "__main__":
    # o laço Proactor do Windows conecta sem passar por socket.connect e furaria a trava
    fabrica = asyncio.SelectorEventLoop
    with asyncio.Runner(loop_factory=fabrica) as corredor:
        corredor.run(servir())
