"""Static server for the logo page, plus POST /lock which saves the current look to locked.json."""
import json, sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent

class Handler(SimpleHTTPRequestHandler):
    def do_POST(self):
        if self.path != "/lock":
            return self.send_error(404)
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > 16384:
            return self.send_error(413)
        try:
            data = json.loads(self.rfile.read(n))
            assert isinstance(data, dict)
        except Exception:
            return self.send_error(400)
        (HERE / "locked.json").write_text(json.dumps(data, indent=2), encoding="utf-8")
        self.send_response(204)
        self.end_headers()

port = int(sys.argv[1]) if len(sys.argv) > 1 else 4840
ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, directory=str(HERE))).serve_forever()
