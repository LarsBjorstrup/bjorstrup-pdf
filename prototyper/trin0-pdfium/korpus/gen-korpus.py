# Billeder, tagged (LibreOffice), signeret (pyHanko, selvsigneret test-certifikat) og krypteret (pikepdf/qpdf)
import os, subprocess, datetime, shutil
from PIL import Image, ImageDraw
H = os.path.dirname(os.path.abspath(__file__))
p = lambda n: os.path.join(H, n)
im = Image.new('RGB', (400, 300), (240, 200, 80)); dr = ImageDraw.Draw(im)
dr.rectangle([40, 40, 360, 260], outline=(20, 20, 120), width=8); dr.ellipse([120, 80, 280, 220], fill=(30, 140, 60))
im.save(p('billede.jpg'), quality=85)
im2 = Image.new('RGBA', (200, 200), (0, 0, 0, 0)); d2 = ImageDraw.Draw(im2); d2.ellipse([10, 10, 190, 190], fill=(200, 30, 30, 200)); im2.save(p('billede.png'))
if __name__ == '__main__' and os.environ.get('STEP') == 'rest':
    # 03 tagged via LibreOffice
    html = p('03-tagged.html')
    open(html, 'w').write('<html lang="da"><body><h1>Testfil 03: tagged PDF</h1><p>Et afsnit med almindelig tekst. Rediger mig.</p><ul><li>Punkt et</li><li>Punkt to</li></ul><p><img src="billede.jpg" alt="Gult billede med cirkel" width="200"></p></body></html>')
    filt = 'pdf:writer_pdf_Export:{"UseTaggedPDF":{"type":"boolean","value":"true"}}'
    subprocess.run(['soffice', '--headless', '-env:UserInstallation=file:///tmp/lo-trin0', '--convert-to', filt, '--outdir', H, html], check=True, capture_output=True)
    # 04 signeret: selvsigneret certifikat kun til test
    from cryptography import x509
    from cryptography.x509.oid import NameOID
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'Bjorstrup-PDF testcertifikat (kun test)')])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(days=1))
            .not_valid_after(now + datetime.timedelta(days=3650))
            .add_extension(x509.KeyUsage(True, True, False, False, False, False, False, False, False), critical=True)
            .sign(key, hashes.SHA256()))
    os.makedirs(p('test-cert'), exist_ok=True)
    open(p('test-cert/key.pem'), 'wb').write(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    open(p('test-cert/cert.pem'), 'wb').write(cert.public_bytes(serialization.Encoding.PEM))
    from pyhanko.sign import signers
    from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
    s = signers.SimpleSigner.load(p('test-cert/key.pem'), p('test-cert/cert.pem'))
    with open(p('01-almindelig-tekst.pdf'), 'rb') as f, open(p('04-signeret.pdf'), 'wb') as o:
        w = IncrementalPdfFileWriter(f)
        signers.sign_pdf(w, signers.PdfSignatureMetadata(field_name='Signatur1', reason='Test'), signer=s, output=o)
    # 05 krypteret
    import pikepdf
    with pikepdf.open(p('06-billeder-figurer.pdf')) as pdf:
        pdf.save(p('05a-krypteret-ejer-aes256.pdf'), encryption=pikepdf.Encryption(owner='ejer123', user='', R=6, allow=pikepdf.Permissions(modify_other=False)))
    with pikepdf.open(p('01-almindelig-tekst.pdf')) as pdf:
        pdf.save(p('05b-krypteret-bruger-aes128.pdf'), encryption=pikepdf.Encryption(owner='ejer123', user='bruger123', R=4))
    print('ok')
