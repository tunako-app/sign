"""The signing work of Tunako Sign: draw the signers' marks on a frozen PDF, then seal it (PAdES) with the
organization certificate. Stateless: every call carries what it needs, nothing is stored here.

Why a Python sidecar: pyHanko is the one maintained open source library that writes PAdES signatures as
incremental updates, so the original bytes stay untouched and every earlier signature stays valid."""

import base64
import dataclasses
import datetime
import io

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID
from PIL import Image
from pyhanko.pdf_utils import generic, layout
from pyhanko.pdf_utils.font.basic import SimpleFontEngineFactory
from pyhanko.pdf_utils.images import PdfImage
from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
from pyhanko.pdf_utils.text import TextBoxStyle
from pyhanko.pdf_utils.writer import PdfFileWriter
from pyhanko.sign import fields, signers, timestamps
from pyhanko.stamp import TextStamp, TextStampStyle


class SealError(Exception):
    """A problem with the input, reported as a 422 by the server."""


def b64(data):
    return base64.b64decode(data.encode('ascii'))


def make_certificate(organization, years=10):
    """A self-signed PKCS#12 for the organization seal, when none is configured. The passphrase is chosen by
    the caller, who stores both. Returns (p12 bytes, subject text, not-after date)."""
    key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    name = x509.Name(
        [
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, organization[:60]),
            x509.NameAttribute(NameOID.COMMON_NAME, ('Tunako Sign seal, ' + organization)[:64]),
        ]
    )
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(days=365 * years))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        # contentCommitment (non-repudiation) is what a seal for documents asks for.
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=True,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=False,
                crl_sign=False,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .sign(key, hashes.SHA256())
    )
    return key, cert, name.rfc4514_string(), cert.not_valid_after_utc.date().isoformat()


def certificate_bundle(organization, passphrase):
    key, cert, subject, until = make_certificate(organization)
    p12 = pkcs12.serialize_key_and_certificates(
        b'tunako-sign-seal',
        key,
        cert,
        None,
        serialization.BestAvailableEncryption(passphrase.encode('utf-8')),
    )
    return {'p12': base64.b64encode(p12).decode('ascii'), 'subject': subject, 'validUntil': until}


def load_signer(p12_b64, passphrase):
    try:
        return signers.SimpleSigner.load_pkcs12_data(
            b64(p12_b64), other_certs=None, passphrase=(passphrase or '').encode('utf-8') or None
        )
    except Exception as error:
        raise SealError('The sealing certificate cannot be opened: %s' % error) from error


def page_box(writer, index):
    """(width, height) of a page, following /Parent for an inherited MediaBox."""
    _, page = writer.find_page_for_modification(index)
    node = page.get_object() if hasattr(page, 'get_object') else page
    while node is not None:
        if '/MediaBox' in node:
            box = [float(v) for v in node['/MediaBox']]
            return abs(box[2] - box[0]), abs(box[3] - box[1]), min(box[0], box[2]), min(box[1], box[3])
        parent = node.raw_get('/Parent') if '/Parent' in node else None
        node = parent.get_object() if parent is not None else None
    return 595.0, 842.0, 0.0, 0.0


def sans_style(text, size):
    return TextStampStyle(
        stamp_text=text,
        border_width=0,
        background_opacity=1,
        text_box_style=TextBoxStyle(font_size=max(5, round(size)), font=SimpleFontEngineFactory.default_factory()),
    )


def latin(text):
    """The built-in Helvetica reads WinAnsi: keep what it can show, replace the rest."""
    return text.encode('cp1252', 'replace').decode('cp1252')


def inspect(req):
    """Page count and sizes (points) of a PDF: what the field editor needs, and a check that it is a PDF."""
    try:
        writer = IncrementalPdfFileWriter(io.BytesIO(b64(req['pdf'])), strict=False)
        count = int(writer.root['/Pages']['/Count'])
        sizes = [page_box(writer, i)[:2] for i in range(count)]
    except Exception as error:
        raise SealError('The document is not a readable PDF: %s' % error) from error
    if writer.prev.encrypted if hasattr(writer.prev, 'encrypted') else False:
        raise SealError('The PDF is encrypted')
    return {'pages': count, 'sizes': sizes}


def draw_mark(writer, mark):
    """One mark of a signer in its field. Positions are fractions of the page from the top left."""
    index = mark['page'] - 1
    try:
        width, height, left, bottom = page_box(writer, index)
    except Exception as error:
        raise SealError('Unknown page %s' % mark['page']) from error
    w, h = mark['width'] * width, mark['height'] * height
    x = left + mark['x'] * width
    y = bottom + height - (mark['y'] + mark['height']) * height
    box = layout.BoxConstraints(width=max(1, round(w)), height=max(1, round(h)))
    if mark.get('image'):
        try:
            image = Image.open(io.BytesIO(b64(mark['image']))).convert('RGBA')
        except Exception as error:
            raise SealError('The mark image is not a readable picture') from error
        # Transparent background drawn on white so a PNG with alpha does not show black.
        flat = Image.new('RGB', image.size, (255, 255, 255))
        flat.paste(image, mask=image.split()[3])
        style = dataclasses.replace(
            sans_style('', 6),
            background=PdfImage(flat, writer=writer),
            background_opacity=1,
            background_layout=layout.SimpleBoxLayoutRule(
                x_align=layout.AxisAlignment.ALIGN_MID,
                y_align=layout.AxisAlignment.ALIGN_MID,
                margins=layout.Margins.uniform(1),
            ),
        )
        stamp = TextStamp(writer, style, text_params={}, box=box)
    else:
        size = max(6, min(14, round(h * 0.55)))
        stamp = TextStamp(writer, sans_style(latin(mark.get('text') or ''), size), text_params={}, box=box)
    stamp.apply(index, x, y)


def seal(req):
    """req: pdf (b64), marks [], p12 (b64), passphrase, reason, location, signerName, timestampUrl, sealBox.
    Returns the sealed PDF (b64) plus what the proof writes down."""
    data = b64(req['pdf'])
    try:
        writer = IncrementalPdfFileWriter(io.BytesIO(data), strict=False)
    except Exception as error:
        raise SealError('The document is not a readable PDF: %s' % error) from error
    for mark in req.get('marks', []):
        draw_mark(writer, mark)
    signer = load_signer(req['p12'], req.get('passphrase'))
    last = int(writer.root['/Pages']['/Count']) - 1
    box = req.get('sealBox') or {'x': 0.04, 'y': 0.958, 'width': 0.6, 'height': 0.032}
    width, height, left, bottom = page_box(writer, last)
    x1 = left + box['x'] * width
    y2 = bottom + height - box['y'] * height
    y1 = y2 - box['height'] * height
    field_name = req.get('fieldName') or 'TunakoSeal'
    spec = fields.SigFieldSpec(
        field_name,
        on_page=last,
        box=(round(x1), round(y1), round(x1 + box['width'] * width), round(y2)),
    )
    timestamper = None
    if req.get('timestampUrl'):
        timestamper = timestamps.HTTPTimeStamper(req['timestampUrl'], timeout=15)
    meta = signers.PdfSignatureMetadata(
        field_name=field_name,
        subfilter=fields.SigSeedSubFilter.PADES,
        md_algorithm='sha256',
        reason=req.get('reason') or 'Signed with Tunako Sign',
        location=req.get('location'),
        name=req.get('signerName'),
        embed_validation_info=False,
    )
    style = sans_style(latin(req.get('stampText') or 'Sealed with Tunako Sign'), 6)
    pdf_signer = signers.PdfSigner(meta, signer=signer, timestamper=timestamper, stamp_style=style)
    fields.append_signature_field(writer, spec)
    out = io.BytesIO()
    try:
        pdf_signer.sign_pdf(writer, output=out)
    except Exception as error:
        # A time stamp authority that does not answer must not look like a broken document.
        raise SealError('Sealing failed: %s' % error) from error
    sealed = out.getvalue()
    cert = signer.signing_cert
    return {
        'pdf': base64.b64encode(sealed).decode('ascii'),
        'subject': cert.subject.human_friendly,
        'timestamped': timestamper is not None,
    }


# ---- the proof file: a plain, readable PDF ---------------------------------------------------------------

PAGE_W, PAGE_H, MARGIN, LEADING = 595, 842, 50, 14


def pdf_escape(text):
    return latin(text).replace('\\', '\\\\').replace('(', '\\(').replace(')', '\\)')


def wrap(text, width_chars):
    lines = []
    for paragraph in text.split('\n'):
        line = ''
        for word in paragraph.split(' '):
            if len(line) + len(word) + 1 > width_chars and line:
                lines.append(line)
                line = word
            else:
                line = (line + ' ' + word).strip()
        lines.append(line)
    return lines


def proof_pdf(doc):
    """doc: {title, sections: [{heading, rows: [[label, value], ...]}], footer}. Helvetica, A4, left aligned."""
    items = [('title', doc['title'])]
    for section in doc['sections']:
        items.append(('gap', ''))
        items.append(('heading', section['heading']))
        for label, value in section['rows']:
            for i, line in enumerate(wrap('%s: %s' % (label, value) if label else value, 92)):
                items.append(('line', line if i == 0 else '    ' + line))
    items.append(('gap', ''))
    for line in wrap(doc.get('footer', ''), 100):
        items.append(('small', line))
    pages, current, y = [], [], PAGE_H - MARGIN
    for kind, text in items:
        size = {'title': 16, 'heading': 11, 'line': 9, 'small': 7.5, 'gap': 9}[kind]
        if y < MARGIN + LEADING:
            pages.append(current)
            current, y = [], PAGE_H - MARGIN
        font = 'F2' if kind in ('title', 'heading') else 'F1'
        if kind != 'gap':
            current.append('BT /%s %s Tf %d %d Td (%s) Tj ET' % (font, size, MARGIN, y, pdf_escape(text)))
        y -= LEADING + (4 if kind == 'title' else 0) if kind != 'gap' else 6
    pages.append(current)
    writer = PdfFileWriter()
    fonts = generic.DictionaryObject(
        {
            generic.pdf_name('/F1'): writer.add_object(
                generic.DictionaryObject(
                    {
                        generic.pdf_name('/Type'): generic.pdf_name('/Font'),
                        generic.pdf_name('/Subtype'): generic.pdf_name('/Type1'),
                        generic.pdf_name('/BaseFont'): generic.pdf_name('/Helvetica'),
                        generic.pdf_name('/Encoding'): generic.pdf_name('/WinAnsiEncoding'),
                    }
                )
            ),
            generic.pdf_name('/F2'): writer.add_object(
                generic.DictionaryObject(
                    {
                        generic.pdf_name('/Type'): generic.pdf_name('/Font'),
                        generic.pdf_name('/Subtype'): generic.pdf_name('/Type1'),
                        generic.pdf_name('/BaseFont'): generic.pdf_name('/Helvetica-Bold'),
                        generic.pdf_name('/Encoding'): generic.pdf_name('/WinAnsiEncoding'),
                    }
                )
            ),
        }
    )
    for ops in pages:
        stream = generic.StreamObject(stream_data='\n'.join(ops).encode('cp1252', 'replace'))
        page = generic.DictionaryObject(
            {
                generic.pdf_name('/Type'): generic.pdf_name('/Page'),
                generic.pdf_name('/MediaBox'): generic.ArrayObject(
                    [generic.NumberObject(0), generic.NumberObject(0), generic.NumberObject(PAGE_W), generic.NumberObject(PAGE_H)]
                ),
                generic.pdf_name('/Resources'): generic.DictionaryObject({generic.pdf_name('/Font'): fonts}),
                generic.pdf_name('/Contents'): writer.add_object(stream),
            }
        )
        writer.insert_page(page)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()
