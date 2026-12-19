"""Stateless media processor. Only the fixed SSH relay may connect."""
import io
import os
import socket
import socketserver
import subprocess
import sys
import threading
from hashlib import sha256

SOCKET = "/run/voling-compute/media.sock"
LIMIT = 2 * 1024 * 1024
slots = {b"A": threading.BoundedSemaphore(1), b"I": threading.BoundedSemaphore(2)}


def relay():
    data = sys.stdin.buffer.read(LIMIT + 2)
    if not 1 < len(data) <= LIMIT + 1:
        return
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(6)
        sock.connect(SOCKET)
        sock.sendall(data)
        sock.shutdown(socket.SHUT_WR)
        with sock.makefile("rb") as source:
            sys.stdout.buffer.write(source.read(LIMIT + 65))


def transform(op, buf):
    if op == b"I":
        from PIL import Image
        with Image.open(io.BytesIO(buf), formats=("JPEG", "PNG", "WEBP")) as im:
            if im.width * im.height > 8000000:
                return b""
            im.thumbnail((480, 480), Image.Resampling.LANCZOS)
            out = io.BytesIO()
            im.convert("RGB").save(out, format="JPEG", quality=78)
            return out.getvalue()
    # Limit decoded audio to a minute. Longer clips stay on the origin.
    p = subprocess.run([os.environ["DECODER"], "-nostdin", "-v", "error",
        "-protocol_whitelist", "pipe", "-threads", "1", "-i", "pipe:0",
        "-map", "0:a:0", "-vn", "-t", "61", "-ac", "1", "-ar", "16000",
        "-f", "s16le", "pipe:1"], input=buf, stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL, timeout=4)
    return p.stdout if not p.returncode and len(p.stdout) <= 1920000 else b""


class Handler(socketserver.StreamRequestHandler):
    timeout = 7

    def handle(self):
        op = self.rfile.read(1)
        gate = slots.get(op)
        if gate is None or not gate.acquire(False):
            return
        try:
            data = self.rfile.read(LIMIT + 1)
            if 0 < len(data) <= LIMIT:
                result = transform(op, data)
                if result and len(result) <= LIMIT:
                    self.wfile.write(sha256(op + data).digest() + sha256(result).digest() + result)
        except Exception:
            # Never send media, paths or parser details to a journal.
            return
        finally:
            gate.release()


class Server(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True
    request_queue_size = 12


if __name__ == "__main__":
    if sys.argv[1:] == ["relay"]:
        relay()
    else:
        sys.path.insert(0, "/opt/voling-compute/deps")
        os.umask(0o007)
        if os.path.exists(SOCKET):
            os.unlink(SOCKET)
        with Server(SOCKET, Handler) as server:
            server.serve_forever()
