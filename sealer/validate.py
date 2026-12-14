"""Check the signatures of a PDF with pyHanko's own validator and print the result as JSON. Used by the
tests (and handy by hand): `python validate.py file.pdf [--trust cert.pem]`.

The sealing certificate is self-signed unless the organization brought its own, so by default it is
trusted only when `--trust` names it: `trusted` tells that, `intact`/`valid` are about the bytes."""

import json
import logging
import os
import sys

from pyhanko.pdf_utils.reader import PdfFileReader
from pyhanko.sign.validation import validate_pdf_signature
from pyhanko_certvalidator import ValidationContext


def check(path, trust_pem=None):
    logging.disable(logging.CRITICAL)  # an untrusted self-signed seal is reported in the result, not as a trace
    roots = []
    if trust_pem and trust_pem.endswith('.p12'):
        # the organization's own PKCS#12 (`path.p12:passphrase`): trust the certificate inside it
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.serialization import pkcs12

        from pyhanko.keys import load_cert_from_pemder  # noqa: F401
        from asn1crypto import x509 as asn1_x509

        _, cert, _ = pkcs12.load_key_and_certificates(open(trust_pem, 'rb').read(), (os.environ.get('P12_PASSPHRASE') or '').encode())
        roots = [asn1_x509.Certificate.load(cert.public_bytes(serialization.Encoding.DER))]
    elif trust_pem:
        from pyhanko.keys import load_cert_from_pemder

        roots = [load_cert_from_pemder(trust_pem)]
    context = ValidationContext(trust_roots=roots, allow_fetching=False) if roots else ValidationContext(
        allow_fetching=False
    )
    with open(path, 'rb') as handle:
        reader = PdfFileReader(handle)
        out = []
        for sig in reader.embedded_signatures:
            status = validate_pdf_signature(sig, context)
            out.append(
                {
                    'field': sig.field_name,
                    'intact': status.intact,
                    'valid': status.valid,
                    'trusted': status.trusted,
                    'coverage': status.coverage.name,
                    'modification_level': status.modification_level.name if status.modification_level else None,
                    'subfilter': str(sig.sig_object.get('/SubFilter')),
                    'signer': status.signing_cert.subject.human_friendly,
                    'timestamped': status.timestamp_validity is not None,
                    'bottom_line': status.bottom_line,
                }
            )
        return out


if __name__ == '__main__':
    args = sys.argv[1:]
    trust = args[args.index('--trust') + 1] if '--trust' in args else None
    print(json.dumps(check(args[0], trust)))
