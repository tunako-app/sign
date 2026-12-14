"""HTTP face of the sealer. Standard library only, one thread per request, JSON in and out.

  GET  /health
  POST /certificate  {organization, passphrase}                -> {p12, subject, validUntil}
  POST /inspect      {pdf}                                     -> {pages, sizes}
  POST /seal         {pdf, marks[], p12, passphrase, ...}      -> {pdf, subject, timestamped}
  POST /proof        {title, sections[], footer}               -> {pdf}

Bytes are base64 in JSON: the simplest thing that works for documents of a few MB (Sign refuses 200 MB).
It listens on loopback by default; `SEALER_TOKEN`, when set, must come back as `X-Sealer-Token`, because
the certificate's private key travels in the request."""

import base64
import hmac
import json
import os
import sys
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import seal

TOKEN = os.environ.get('SEALER_TOKEN', '')
MAX_BODY = 400 * 1024 * 1024


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):
        sys.stderr.write('sealer: ' + fmt % args + '\n')

    def reply(self, status, body):
        data = json.dumps(body).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def allowed(self):
        return not TOKEN or hmac.compare_digest(self.headers.get('X-Sealer-Token', ''), TOKEN)

    def do_GET(self):
        if self.path == '/health':
            return self.reply(200, {'status': 'ok', 'app': 'sealer'})
        self.reply(404, {'error': 'not found'})

    def do_POST(self):
        if not self.allowed():
            return self.reply(401, {'error': 'unauthorized'})
        length = int(self.headers.get('Content-Length', '0'))
        if length > MAX_BODY:
            return self.reply(413, {'error': 'too large'})
        try:
            req = json.loads(self.rfile.read(length))
            if self.path == '/certificate':
                return self.reply(200, seal.certificate_bundle(req['organization'], req['passphrase']))
            if self.path == '/inspect':
                return self.reply(200, seal.inspect(req))
            if self.path == '/seal':
                return self.reply(200, seal.seal(req))
            if self.path == '/proof':
                return self.reply(200, {'pdf': base64.b64encode(seal.proof_pdf(req)).decode('ascii')})
            return self.reply(404, {'error': 'not found'})
        except seal.SealError as error:
            return self.reply(422, {'error': str(error)})
        except (KeyError, ValueError) as error:
            return self.reply(400, {'error': 'bad request: %s' % error})
        except Exception:
            traceback.print_exc()
            return self.reply(500, {'error': 'internal error'})


def main():
    host = os.environ.get('SEALER_HOST', '127.0.0.1')
    port = int(os.environ.get('SEALER_PORT', '5150'))
    server = ThreadingHTTPServer((host, port), Handler)
    sys.stderr.write('sealer: listening on %s:%d\n' % (host, port))
    server.serve_forever()


if __name__ == '__main__':
    main()
