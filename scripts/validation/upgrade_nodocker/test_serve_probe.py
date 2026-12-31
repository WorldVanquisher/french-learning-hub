"""serve_probe.py must report on ITS server only (standard library).

    python3 -B -m unittest discover -s scripts/validation/upgrade_nodocker -v
"""
import http.server
import os
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import unittest

PROBE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "serve_probe.py")

FAKE_SERVER = """#!{py}
import http.server, os
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200); self.end_headers(); self.wfile.write(b'{{"status":"ready"}}')
    def log_message(self, *a): pass
http.server.HTTPServer(("127.0.0.1", int(os.environ["PORT"])), H).serve_forever()
"""


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
    return port


def probe(binary, port):
    return subprocess.run([sys.executable, "-I", "-B", PROBE, binary, "unused.db", str(port)], capture_output=True, text=True)


class ServeProbe(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.d.cleanup()

    def fake(self):
        path = os.path.join(self.d.name, "fake-server")
        with open(path, "w") as f:
            f.write(FAKE_SERVER.format(py=sys.executable))
        os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR)
        return path

    def test_its_own_server_answering_200_exits_0(self):
        p = probe(self.fake(), free_port())
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertIn("/readyz: 200", p.stdout)

    def test_a_foreign_listener_on_the_port_is_not_taken_for_the_server(self):
        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200); self.end_headers(); self.wfile.write(b"foreign")
            def log_message(self, *a):
                pass
        srv = http.server.HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            p = probe("/bin/true", srv.server_address[1])
        finally:
            srv.shutdown(); srv.server_close()
        self.assertEqual(p.returncode, 1, p.stdout + p.stderr)
        self.assertIn("already in use", p.stdout + p.stderr)

    def test_a_server_that_exits_at_once_is_not_ok(self):
        p = probe("/bin/true", free_port())
        self.assertEqual(p.returncode, 1, p.stdout + p.stderr)


if __name__ == "__main__":
    unittest.main()
