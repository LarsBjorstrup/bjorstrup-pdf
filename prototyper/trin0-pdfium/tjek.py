# Tjekker en PDF: kryptering, tagging (StructTreeRoot/MarkInfo, MCID i indhold), signaturer (pyHanko), tekst (pdftotext)
import sys, json, subprocess, re, warnings
warnings.filterwarnings('ignore')
import pikepdf
def tjek(path, pw=''):
    r = {'fil': path.split('/')[-1]}
    try:
        pdf = pikepdf.open(path, password=pw)
    except Exception as e:
        r['aabn_fejl'] = str(e)[:120]; return r
    r['krypteret'] = pdf.is_encrypted
    if pdf.is_encrypted:
        ei = pdf.encryption; r['krypt'] = {'R': ei.R, 'V': ei.V, 'bits': ei.bits, 'metode': str(ei.stream_method)}
    root = pdf.Root
    r['StructTreeRoot'] = '/StructTreeRoot' in root
    r['MarkInfo_Marked'] = bool(root.get('/MarkInfo', {}).get('/Marked', False)) if '/MarkInfo' in root else False
    mcid = 0; bdc = 0
    for pg in pdf.pages:
        try:
            data = pg.Contents.read_bytes() if not isinstance(pg.Contents, pikepdf.Array) else b''.join(c.read_bytes() for c in pg.Contents)
        except Exception: data = b''
        mcid += len(re.findall(rb'/MCID\s+\d+', data)); bdc += len(re.findall(rb'BDC', data))
    r['MCID_i_indhold'] = mcid; r['BDC'] = bdc
    r['sider'] = len(pdf.pages)
    pdf.close()
    try:
        from pyhanko.pdf_utils.reader import PdfFileReader
        from pyhanko.sign.validation import validate_pdf_signature
        from pyhanko_certvalidator import ValidationContext
        from asn1crypto import pem, x509
        cert = x509.Certificate.load(pem.unarmor(open(__import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)),'korpus/test-cert/cert.pem'),'rb').read())[2])
        vc = ValidationContext(trust_roots=[cert])
        with open(path, 'rb') as f:
            rd = PdfFileReader(f)
            if pw: rd.decrypt(pw)
            sigs = []
            for s in rd.embedded_signatures:
                st = validate_pdf_signature(s, vc)
                sigs.append({'intakt': st.intact, 'gyldig': st.valid, 'daekning': str(st.coverage).split('.')[-1], 'aendringer': str(st.modification_level).split('.')[-1] if st.modification_level is not None else None, 'betroet': st.trusted})
            r['signaturer'] = sigs
    except Exception as e:
        r['signatur_tjek_fejl'] = str(e)[:150]
    args = ['pdftotext', '-l', '1'] + (['-upw', pw] if pw else []) + [path, '-']
    t = subprocess.run(args, capture_output=True, text=True)
    r['tekst_s1'] = ' | '.join(l for l in t.stdout.splitlines() if l.strip())[:300]
    return r
if __name__ == '__main__':
    pw = ''
    files = [a for a in sys.argv[1:] if not a.startswith('--pw=')]
    for a in sys.argv[1:]:
        if a.startswith('--pw='): pw = a[5:]
    print(json.dumps([tjek(f, pw) for f in files], ensure_ascii=False, indent=1))
