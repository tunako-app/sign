"""Sealer tests, run with `.venv/bin/python -m unittest` (pyHanko's validator is the judge)."""

import base64
import io
import json
import os
import tempfile
import unittest

from PIL import Image

import seal
import validate

FIXTURE = os.path.join(os.path.dirname(__file__), '..', 'test', 'fixtures', 'contract.pdf')


def png(color=(20, 20, 120)):
    image = Image.new('RGBA', (300, 100), (0, 0, 0, 0))
    for x in range(20, 280):
        image.putpixel((x, 50 + int(20 * ((x % 40) - 20) / 20)), color + (255,))
    out = io.BytesIO()
    image.save(out, 'PNG')
    return base64.b64encode(out.getvalue()).decode('ascii')


def marks():
    return [
        {'page': 3, 'x': 0.1, 'y': 0.8, 'width': 0.3, 'height': 0.06, 'image': png()},
        {'page': 3, 'x': 0.55, 'y': 0.8, 'width': 0.3, 'height': 0.06, 'text': 'Camille Roux'},
    ]


def pem(p12_b64, passphrase, path):
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.serialization import pkcs12

    _, cert, _ = pkcs12.load_key_and_certificates(base64.b64decode(p12_b64), passphrase.encode())
    with open(path, 'wb') as handle:
        handle.write(cert.public_bytes(serialization.Encoding.PEM))


class SealTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.bundle = seal.certificate_bundle('Verdier Menuiseries', 'secret')
        self.pdf = base64.b64encode(open(FIXTURE, 'rb').read()).decode('ascii')

    def request(self, pdf, **extra):
        return {'pdf': pdf, 'marks': [], 'p12': self.bundle['p12'], 'passphrase': 'secret', **extra}

    def write(self, name, pdf_b64):
        path = os.path.join(self.dir, name)
        open(path, 'wb').write(base64.b64decode(pdf_b64))
        return path

    def test_seal_is_a_valid_pades_signature_and_keeps_the_original_bytes(self):
        out = seal.seal(self.request(self.pdf, marks=marks()))
        sealed = base64.b64decode(out['pdf'])
        original = open(FIXTURE, 'rb').read()
        self.assertEqual(sealed[: len(original)], original, 'incremental update: original bytes untouched')
        cert = os.path.join(self.dir, 'seal.pem')
        pem(self.bundle['p12'], 'secret', cert)
        result = validate.check(self.write('a.pdf', out['pdf']), cert)
        self.assertEqual(len(result), 1)
        self.assertTrue(result[0]['intact'] and result[0]['valid'] and result[0]['trusted'])
        self.assertEqual(result[0]['subfilter'], '/ETSI.CAdES.detached')
        self.assertEqual(result[0]['modification_level'], 'NONE')

    def test_untrusted_self_signed_is_intact_but_not_trusted(self):
        out = seal.seal(self.request(self.pdf))
        result = validate.check(self.write('b.pdf', out['pdf']))
        self.assertTrue(result[0]['intact'] and result[0]['valid'])
        self.assertFalse(result[0]['trusted'])

    def test_a_second_seal_keeps_the_first_valid(self):
        first = seal.seal(self.request(self.pdf, marks=marks()))
        # a second seal on the same file needs another field name: sealing twice is the proof's job
        second_req = self.request(first['pdf'])
        second = seal.seal(second_req | {'fieldName': 'Second'})
        result = validate.check(self.write('c.pdf', second['pdf']))
        self.assertEqual([r['field'] for r in result], ['TunakoSeal', 'Second'])
        self.assertTrue(all(r['intact'] and r['valid'] for r in result), result)

    def test_tampering_after_sealing_is_detected(self):
        out = seal.seal(self.request(self.pdf))
        data = bytearray(base64.b64decode(out['pdf']))
        data[200:204] = b'ABCD'  # inside the original, covered bytes
        path = os.path.join(self.dir, 'd.pdf')
        open(path, 'wb').write(bytes(data))
        try:
            result = validate.check(path)
        except Exception:
            return  # the reader may refuse the file outright: also a detection
        self.assertFalse(all(r['intact'] and r['valid'] for r in result))

    def test_the_proof_pdf_is_readable_and_can_be_sealed(self):
        doc = {
            'title': 'Preuve de signature',
            'sections': [{'heading': 'Signataires', 'rows': [['Camille Roux', 'signé le 2026-12-12, é à ç']]}] * 40,
            'footer': 'Tunako Sign',
        }
        proof = base64.b64encode(seal.proof_pdf(doc)).decode('ascii')
        out = seal.seal(self.request(proof))
        result = validate.check(self.write('e.pdf', out['pdf']))
        self.assertTrue(result[0]['intact'] and result[0]['valid'])

    def test_inspect_counts_pages(self):
        info = seal.inspect({'pdf': self.pdf})
        self.assertEqual(info['pages'], 3)
        self.assertEqual([round(v) for v in info['sizes'][0]], [595, 842])

    def test_rfc3161_time_stamp_makes_it_b_t(self):
        """A tiny time stamp authority (pyHanko's own dummy one behind HTTP): only the hash goes to it."""
        import threading
        from http.server import BaseHTTPRequestHandler, HTTPServer

        from asn1crypto import keys, tsp, x509 as ax509
        from cryptography.hazmat.primitives import serialization as ser
        from pyhanko.sign.timestamps import DummyTimeStamper
        from pyhanko_certvalidator.registry import SimpleCertificateStore

        key, cert, _, _ = seal.make_certificate('Test TSA')
        tsa_cert = ax509.Certificate.load(cert.public_bytes(ser.Encoding.DER))
        tsa_key = keys.PrivateKeyInfo.load(key.private_bytes(ser.Encoding.DER, ser.PrivateFormat.PKCS8, ser.NoEncryption()))
        store = SimpleCertificateStore()
        store.register(tsa_cert)
        dummy = DummyTimeStamper(tsa_cert, tsa_key, certs_to_embed=store)
        seen = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                req = tsp.TimeStampReq.load(self.rfile.read(int(self.headers['Content-Length'])))
                seen.append(req['message_imprint']['hashed_message'].native)
                body = dummy.request_tsa_response(req).dump()
                self.send_response(200)
                self.send_header('Content-Type', 'application/timestamp-reply')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *a):
                pass

        server = HTTPServer(('127.0.0.1', 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            out = seal.seal(self.request(self.pdf, marks=marks(), timestampUrl='http://127.0.0.1:%d/' % server.server_port))
        finally:
            server.shutdown()
        self.assertTrue(out['timestamped'])
        # one call sizes the token with a dummy hash, one stamps the real signature: both carry a bare SHA-256
        self.assertGreaterEqual(len(seen), 1)
        self.assertTrue(all(len(h) == 32 for h in seen), 'only a SHA-256 hash left the server')
        result = validate.check(self.write('t.pdf', out['pdf']))
        self.assertTrue(result[0]['timestamped'], result)
        self.assertTrue(result[0]['intact'] and result[0]['valid'])

    def test_not_a_pdf_is_a_seal_error(self):
        with self.assertRaises(seal.SealError):
            seal.seal(self.request(base64.b64encode(b'hello').decode('ascii')))

    def test_wrong_passphrase_is_a_seal_error(self):
        with self.assertRaises(seal.SealError):
            seal.seal(self.request(self.pdf) | {'passphrase': 'nope'})


if __name__ == '__main__':
    unittest.main()
