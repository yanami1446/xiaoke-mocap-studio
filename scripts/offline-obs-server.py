#!/usr/bin/env python3
"""
Zero-dependency offline HTTP + OBS WebSocket Mirror Bridge server for Live2D Studio.

Serves the built `dist/` bundle over localhost AND implements `/api/obs/status` +
`/ws/obs-mirror` (matching `server/obsBridgeCore.ts`) using only the Python 3
standard library so OBS Browser Sources receive live face tracking, expressions,
and 3D position/zoom directly from the main Studio tab.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import mimetypes
import os
import posixpath
import socket
import struct
import threading
import urllib.parse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
OBS_STATUS_PATH = "/api/obs/status"
OBS_WS_PATH = "/ws/obs-mirror"
MAX_PAYLOAD_BYTES = 6 * 1024 * 1024

EXTRA_MIME_TYPES = {
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".wasm": "application/wasm",
    ".task": "application/octet-stream",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".m4a": "audio/mp4",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".webm": "video/webm",
}


def is_loopback_ip(addr: str | None) -> bool:
    if not addr:
        return False
    norm = addr.strip().lower()
    return norm in ("127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost")


def is_local_host_header(host: str | None) -> bool:
    if not host:
        return False
    lower = host.strip().lower()
    return (
        lower == "localhost"
        or lower.startswith("localhost:")
        or lower == "127.0.0.1"
        or lower.startswith("127.0.0.1:")
        or lower == "[::1]"
        or lower.startswith("[::1]:")
    )


def is_allowed_origin(origin: str | None) -> bool:
    if not origin:
        return True
    try:
        parsed = urllib.parse.urlparse(origin)
        if parsed.scheme not in ("http", "https"):
            return False
        host = (parsed.hostname or "").lower()
        return host in ("localhost", "127.0.0.1", "::1")
    except Exception:
        return False


def recv_exact(sock: socket.socket, n: int) -> bytes | None:
    chunks: list[bytes] = []
    remaining = n
    while remaining > 0:
        try:
            data = sock.recv(remaining)
        except OSError:
            return None
        if not data:
            return None
        chunks.append(data)
        remaining -= len(data)
    return b"".join(chunks)


def encode_ws_frame(payload: bytes, opcode: int = 0x1) -> bytes:
    header = bytearray()
    header.append(0x80 | (opcode & 0x0F))
    length = len(payload)
    if length < 126:
        header.append(length)
    elif length < 65536:
        header.append(126)
        header.extend(struct.pack("!H", length))
    else:
        header.append(127)
        header.extend(struct.pack("!Q", length))
    return bytes(header) + payload


class WsClient:
    def __init__(self, sock: socket.socket, role: str) -> None:
        self.sock = sock
        self.role = role
        self.closed = False
        self._send_lock = threading.Lock()

    def send_text(self, text: str) -> bool:
        return self.send_raw_frame(encode_ws_frame(text.encode("utf-8"), 0x1))

    def send_raw_frame(self, frame: bytes) -> bool:
        if self.closed:
            return False
        with self._send_lock:
            if self.closed:
                return False
            try:
                self.sock.sendall(frame)
                return True
            except OSError:
                self.closed = True
                return False

    def close(self) -> None:
        if self.closed:
            return
        self.closed = True
        try:
            with self._send_lock:
                self.sock.sendall(encode_ws_frame(b"", 0x8))
        except OSError:
            pass
        try:
            self.sock.close()
        except OSError:
            pass


def is_valid_stage_snapshot(state: Any) -> bool:
    if not isinstance(state, dict):
        return False
    char_id = state.get("characterId")
    view = state.get("view")
    if not isinstance(char_id, str) or not char_id or not isinstance(view, dict):
        return False
    for k in ("zoom", "panX", "panY"):
        v = view.get(k)
        if not isinstance(v, (int, float)):
            return False
    return True


def is_valid_live_frame(frame: Any) -> bool:
    if not isinstance(frame, dict):
        return False
    return isinstance(frame.get("params"), list) and isinstance(frame.get("ts"), (int, float))


class ObsBridgeHub:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.studio_clients: list[WsClient] = []
        self.obs_clients: list[WsClient] = []
        self.primary_studio: WsClient | None = None
        self.cached_state: dict[str, Any] | None = None
        self.cached_frame: dict[str, Any] | None = None

    def get_status(self) -> dict[str, Any]:
        with self._lock:
            return {
                "available": True,
                "studioCount": len(self.studio_clients),
                "obsCount": len(self.obs_clients),
            }

    def _broadcast_status_locked(self) -> list[tuple[WsClient, str]]:
        if not self.studio_clients:
            return []
        base = {
            "available": True,
            "studioCount": len(self.studio_clients),
            "obsCount": len(self.obs_clients),
        }
        out: list[tuple[WsClient, str]] = []
        for client in list(self.studio_clients):
            payload = json.dumps(
                {
                    "type": "obs:status",
                    "status": {**base, "isPrimary": client is self.primary_studio},
                },
                separators=(",", ":"),
            )
            out.append((client, payload))
        return out

    def _deliver(self, messages: list[tuple[WsClient, str]]) -> None:
        for client, payload in messages:
            client.send_text(payload)

    def register(self, client: WsClient) -> None:
        to_send: list[tuple[WsClient, str]] = []
        with self._lock:
            if client.role == "studio":
                was_empty = len(self.studio_clients) == 0
                self.studio_clients.append(client)
                self.primary_studio = client
                to_send.extend(self._broadcast_status_locked())
                if was_empty and self.obs_clients:
                    conn_msg = json.dumps({"type": "studio:connection", "connected": True})
                    for obs in list(self.obs_clients):
                        to_send.append((obs, conn_msg))
            else:
                self.obs_clients.append(client)
                has_studio = len(self.studio_clients) > 0
                to_send.append(
                    (client, json.dumps({"type": "studio:connection", "connected": has_studio}))
                )
                if self.cached_state is not None:
                    to_send.append(
                        (
                            client,
                            json.dumps(
                                {"type": "state:sync", "state": self.cached_state},
                                separators=(",", ":"),
                            ),
                        )
                    )
                if self.cached_frame is not None and has_studio:
                    to_send.append(
                        (
                            client,
                            json.dumps(
                                {"type": "frame:params", "frame": self.cached_frame},
                                separators=(",", ":"),
                            ),
                        )
                    )
                to_send.extend(self._broadcast_status_locked())
                print(
                    f"[OBS Bridge] OBS 浏览器源已连接 (当前 OBS 数: {len(self.obs_clients)}, 工作室数: {len(self.studio_clients)})",
                    flush=True,
                )
        self._deliver(to_send)

    def handle_message(self, client: WsClient, text: str) -> None:
        if client.role != "studio":
            return
        try:
            msg = json.loads(text)
        except Exception:
            return
        if not isinstance(msg, dict):
            return
        msg_type = msg.get("type")
        to_send: list[tuple[WsClient, str]] = []

        if msg_type == "state:sync":
            state = msg.get("state")
            if not is_valid_stage_snapshot(state):
                return
            with self._lock:
                promoted = self.primary_studio is not client
                self.primary_studio = client
                self.cached_state = state
                if self.obs_clients:
                    encoded = json.dumps({"type": "state:sync", "state": state}, separators=(",", ":"))
                    for obs in list(self.obs_clients):
                        to_send.append((obs, encoded))
                if promoted:
                    to_send.extend(self._broadcast_status_locked())
            self._deliver(to_send)
            return

        if msg_type == "frame:params":
            frame = msg.get("frame")
            if not is_valid_live_frame(frame):
                return
            with self._lock:
                if self.primary_studio is None:
                    self.primary_studio = client
                    to_send.extend(self._broadcast_status_locked())
                elif self.primary_studio is not client:
                    return
                self.cached_frame = frame
                if self.obs_clients:
                    encoded = json.dumps({"type": "frame:params", "frame": frame}, separators=(",", ":"))
                    for obs in list(self.obs_clients):
                        to_send.append((obs, encoded))
            self._deliver(to_send)

    def unregister(self, client: WsClient) -> None:
        to_send: list[tuple[WsClient, str]] = []
        with self._lock:
            if client.role == "studio":
                if client not in self.studio_clients:
                    return
                self.studio_clients.remove(client)
                if self.primary_studio is client:
                    self.primary_studio = self.studio_clients[-1] if self.studio_clients else None
                if not self.studio_clients:
                    self.cached_frame = None
                    if self.obs_clients:
                        disc = json.dumps({"type": "studio:connection", "connected": False})
                        for obs in list(self.obs_clients):
                            to_send.append((obs, disc))
                else:
                    to_send.extend(self._broadcast_status_locked())
            else:
                if client not in self.obs_clients:
                    return
                self.obs_clients.remove(client)
                to_send.extend(self._broadcast_status_locked())
                print(
                    f"[OBS Bridge] OBS 浏览器源已断开 (当前 OBS 数: {len(self.obs_clients)})",
                    flush=True,
                )
        self._deliver(to_send)


def run_ws_loop(client: WsClient, hub: ObsBridgeHub) -> None:
    sock = client.sock
    try:
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    except OSError:
        pass

    hub.register(client)
    fragments: list[bytes] = []
    fragment_opcode: int | None = None
    fragment_size = 0

    try:
        while not client.closed:
            hdr = recv_exact(sock, 2)
            if hdr is None:
                break
            b1, b2 = hdr[0], hdr[1]
            fin = (b1 & 0x80) != 0
            opcode = b1 & 0x0F
            masked = (b2 & 0x80) != 0
            payload_len = b2 & 0x7F

            if payload_len == 126:
                ext = recv_exact(sock, 2)
                if ext is None:
                    break
                payload_len = struct.unpack("!H", ext)[0]
            elif payload_len == 127:
                ext = recv_exact(sock, 8)
                if ext is None:
                    break
                payload_len = struct.unpack("!Q", ext)[0]

            if payload_len > MAX_PAYLOAD_BYTES:
                break

            mask_key = recv_exact(sock, 4) if masked else None
            if masked and mask_key is None:
                break

            raw_payload = recv_exact(sock, payload_len) if payload_len > 0 else b""
            if raw_payload is None:
                break

            if masked and mask_key is not None and payload_len > 0:
                payload = bytes(b ^ mask_key[i & 3] for i, b in enumerate(raw_payload))
            else:
                payload = raw_payload

            if opcode == 0x8:  # Close
                break
            if opcode == 0x9:  # Ping
                client.send_raw_frame(encode_ws_frame(payload[:125], 0xA))
                continue
            if opcode == 0xA:  # Pong
                continue

            if opcode in (0x1, 0x2):
                if fin:
                    if opcode == 0x1:
                        try:
                            hub.handle_message(client, payload.decode("utf-8"))
                        except UnicodeDecodeError:
                            pass
                else:
                    fragments = [payload]
                    fragment_opcode = opcode
                    fragment_size = len(payload)
            elif opcode == 0x0 and fragment_opcode is not None:
                fragment_size += len(payload)
                if fragment_size > MAX_PAYLOAD_BYTES:
                    break
                fragments.append(payload)
                if fin:
                    full = b"".join(fragments)
                    op = fragment_opcode
                    fragments = []
                    fragment_opcode = None
                    fragment_size = 0
                    if op == 0x1:
                        try:
                            hub.handle_message(client, full.decode("utf-8"))
                        except UnicodeDecodeError:
                            pass
    finally:
        hub.unregister(client)
        client.close()


class StudioRequestHandler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    hub: ObsBridgeHub
    dist_dir: str

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, directory=self.dist_dir, **kwargs)

    def log_message(self, format: str, *args: Any) -> None:
        # Keep console output clean for end users.
        return

    def guess_type(self, path: str) -> str:
        _, ext = posixpath.splitext(path)
        ext_lower = ext.lower()
        if ext_lower in EXTRA_MIME_TYPES:
            return EXTRA_MIME_TYPES[ext_lower]
        guessed, _ = mimetypes.guess_type(path)
        return guessed or "application/octet-stream"

    def end_headers(self) -> None:
        if self.path.endswith(".html") or self.path == "/" or "?" in self.path:
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def _is_authorized_local(self) -> bool:
        client_ip = self.client_address[0] if self.client_address else None
        if not is_loopback_ip(client_ip):
            return False
        if not is_local_host_header(self.headers.get("Host")):
            return False
        return is_allowed_origin(self.headers.get("Origin"))

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        pathname = parsed.path

        if pathname == OBS_STATUS_PATH:
            if not self._is_authorized_local():
                self._send_json(403, {"error": "LOCALHOST_ONLY"})
                return
            self._send_json(200, self.hub.get_status())
            return

        if pathname == OBS_WS_PATH:
            upgrade = (self.headers.get("Upgrade") or "").strip().lower()
            ws_key = (self.headers.get("Sec-WebSocket-Key") or "").strip()
            if upgrade != "websocket" or not ws_key:
                self._send_json(400, {"error": "WEBSOCKET_REQUIRED"})
                return
            if not self._is_authorized_local():
                self._send_json(403, {"error": "LOCALHOST_ONLY"})
                return

            qs = urllib.parse.parse_qs(parsed.query)
            role = "obs" if qs.get("role", [""])[0] == "obs" else "studio"
            accept = base64.b64encode(hashlib.sha1((ws_key + WS_GUID).encode("ascii")).digest()).decode("ascii")
            handshake = (
                "HTTP/1.1 101 Switching Protocols\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                f"Sec-WebSocket-Accept: {accept}\r\n"
                "\r\n"
            ).encode("ascii")
            self.connection.sendall(handshake)
            self.close_connection = True
            client = WsClient(self.connection, role)
            run_ws_loop(client, self.hub)
            return

        super().do_GET()


class ReusableThreadingHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def main() -> None:
    parser = argparse.ArgumentParser(description="Live2D Studio Offline Server with OBS WebSocket Bridge")
    parser.add_argument("--bind", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=18080, help="Listen port (default: 18080)")
    parser.add_argument(
        "--directory",
        default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "dist"),
        help="Static dist directory",
    )
    args = parser.parse_args()

    dist_dir = os.path.abspath(args.directory)
    hub = ObsBridgeHub()

    class BoundHandler(StudioRequestHandler):
        pass

    BoundHandler.hub = hub
    BoundHandler.dist_dir = dist_dir

    server = ReusableThreadingHTTPServer((args.bind, args.port), BoundHandler)
    print(f"Live2D Studio 已启动: http://{args.bind}:{args.port}/?char=scholar", flush=True)
    print("OBS 透明源实时镜像桥接已就绪 (/ws/obs-mirror)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
