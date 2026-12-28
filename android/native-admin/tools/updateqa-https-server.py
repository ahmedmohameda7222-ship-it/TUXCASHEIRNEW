#!/usr/bin/env python3
"""Runner-local disposable HTTPS file server, no external traffic or credentials."""
import http.server,ssl,sys
from pathlib import Path
root=Path(sys.argv[1]);cert=sys.argv[2];key=sys.argv[3]
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path not in ("/stable.manifest","/new.apk"):
            self.send_error(404);return
        file=root/self.path[1:]
        self.send_response(200);self.send_header("Content-Length",str(file.stat().st_size));self.send_header("Content-Type","application/octet-stream");self.end_headers()
        with file.open("rb") as stream:
            while chunk:=stream.read(65536):self.wfile.write(chunk)
    def log_message(self,fmt,*args):super().log_message(fmt,*args)
server=http.server.ThreadingHTTPServer(("127.0.0.1",443),Handler)
ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);ctx.load_cert_chain(cert,key)
server.socket=ctx.wrap_socket(server.socket,server_side=True)
server.serve_forever()
