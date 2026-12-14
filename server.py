#!/usr/bin/env python3
"""
Локальный сервер для Bro-Radio.

Запуск из папки с index.html:

    python server.py          # порт 8080
    python server.py 5500     # свой порт

Остановить — Ctrl+C.
"""
import sys
import webbrowser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8080


class Handler(SimpleHTTPRequestHandler):
    # В разработке кэш только мешает: правишь файл, а браузер показывает старое
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, max-age=0")
        super().end_headers()

    def log_message(self, fmt, *args):
        # Чуть более короткий лог, чем дефолтный
        sys.stdout.write("  %s\n" % (fmt % args))


def main():
    handler = partial(Handler, directory=str(ROOT))
    try:
        httpd = ThreadingHTTPServer(("127.0.0.1", PORT), handler)
    except OSError as e:
        print(f"Не удалось занять порт {PORT}: {e}")
        print("Попробуйте другой: python server.py 8081")
        return 1

    url = f"http://localhost:{PORT}/"
    print("=" * 52)
    print(f"  Bro-Radio v3.1  ->  {url}")
    print("  Ctrl+C — остановить сервер")
    print("=" * 52)

    try:
        webbrowser.open(url)
    except Exception:
        pass

    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nСервер остановлен.")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
