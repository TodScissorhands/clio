"""Five one-page PDFs that need PDF.js's own data files to render.

jpx.pdf, jbig2.pdf, ccitt.pdf: a 64 x 64 picture with a centred 32 x 32 square
(red on green, or black on white), drawn over the whole 200 x 200 page.
cjk.pdf: Japanese text in a font that is not embedded, in the predefined CMap
90ms-RKSJ-H. symbol.pdf: Symbol and ZapfDingbats, not embedded.
The picture data was drawn and compressed for this test; nothing is third-party.
"""
from base64 import b64decode
from pathlib import Path
import sys

folder = Path(sys.argv[1])
folder.mkdir(parents=True, exist_ok=True)
JPX = b64decode(
    "/0//UQAvAAAAAABAAAAAQAAAAAAAAAAAAAAAQAAAAEAAAAAAAAAAAAADBwEBBwEBBwEB/1IADAAAAAEBAQQEAAH/XAAHQEBISFD/"
    "ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjD/kAAKAAAAAAOTAAH/k8Pn1QC22QNJLrvXC6DaIfENHwvYHLPw"
    "d2G239i0APx/5VZfOthj7mqcYj9Ej43b2g7sNtuHo6JiWcBv/2EEK0nv/3/9wPBK/NXjEaNbvDu4XQGEhL/4X0djwAACcDCbgABQ"
    "AzfwAAr4borMzMzMy40Ang83VwjeBmszaiMIb9Zmu+UREoz0B6jbJOwSUGMBhIRZhAwkJBvCAwkIswgYSEg3hAYSEUQYBlIS/3/H"
    "1WUAEVBUr/6/Kk+7gAAAAAwkIswgYSEhAaAYSEe4YMJCQgNAMJCPcMGEhIQGgGEhHMFjCQl/zidDMlppIauEbwNQ/kIgG3dG223D"
    "bN96DgA5mrgBgAUVwAI/xln0CAAAAwkJfEJaGrhG8DNZtP5CQrbeG2224ejomJZwG/94QQN//hBA3/9CCBv/eEEK0nv/f/84WCis"
    "fU4jeBmszM2ojvOYAAAADCQizCBhISEBoBhIR7hgwkJCA0AwkI9wwYSEhAaAYSEcwgBlIS//f9+GnIARUFSv3nohg8NKR5H1+wbP"
    "ngtavgmM4/aQP7BgkW9Cqg6pCp49XCN4GauLCAfwGhQVmhq4RvAzdP5CIJhuUcreo24bcAHiRj3FpHMhFmEAAMJCMQTkcyEWYQom"
    "MhGIJQefpb1G2yX2NiwQz7BjEQJJ/wVUxZIT/qHs4RvAzVxSIDaB3sqAAAAwkJfBqLtbAP5wM1mZmZcXPRMoU37Sdg4AB+P+53oO"
    "AAVyaImZmZmZmXH7ww01YjeBmszNTowq8gAAGEhL47dw1cI3gZtOh5gQn7m22224bYhtQcAHM1cAMACiuEhL+kF9P0h5i20kNXCN"
    "4Gbp/vVAb1HK3qNuJwxQI1RSRzIRZiUjmQizEpHMhFmJSOZCLMSmQ9Aeo22TvRaJGfMI3gZrMzU6MbVXveAjab8PL7nf9VnPwPkK"
    "QPkKQD4SQLX0o10FP9+T40I17FQrMzzIR7EjlSgoVfQ7HA5dYKG2pQiSBQPyYEuUA/w6XRPO3d7A+QnA+QpAPhJAtXQ7lwUW1v2m"
    "N2zuxvkS47BE1JYjJ5pkkxi9SfDer/KdrVni5C/jlBl8el0TzwIpz8CGfgRw+0MAtcmi3QU/35k9ZnmTqXz0EYxjrtqgaJEZI8uJ"
    "WY9JUzsPlRKoFfQ7HA5dqnXsaiSO/aGA072T0gMZzhMD08y/kDpjoMeUGXx6XRPPAjyr/XP/2Q==")
JBIG2 = b64decode(
    "AAAAADAAAQAAABMAAABAAAAAQAAAAAAAAAAAAQAAAAAAASYAAQAAAC8AAABAAAAAQAAAAAAAAAAAAAAD//3/Av7+/qsU2ajThh38"
    "cGT/f/9//0ppfWn/rA==")
CCITT = b64decode(
    "JqB4b/////yC43////////////////////+P////8AEAEA==")


def write(name, resources, content, extra):
    stream = lambda entries, data: f"<< {entries} /Length {len(data)} >>\nstream\n".encode() + data + b"\nendstream"
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << {resources} >> /Contents 4 0 R >>".encode(),
        stream("", content),
    ] + [stream(*item) if isinstance(item, tuple) else item for item in extra]
    pdf, offsets = bytearray(b"%PDF-1.7\n"), []
    for index, item in enumerate(objects, 1):
        offsets.append(len(pdf))
        pdf += f"{index} 0 obj\n".encode() + item + b"\nendobj\n"
    xref = len(pdf)
    pdf += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    pdf += b"".join(f"{offset:010} 00000 n \n".encode() for offset in offsets)
    pdf += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF".encode()
    (folder / name).write_bytes(pdf)


def picture(name, entries, data):
    write(name, "/XObject << /I 5 0 R >>", b"q 200 0 0 200 0 0 cm /I Do Q",
          [(f"/Type /XObject /Subtype /Image /Width 64 /Height 64 {entries}", data)])


JAPANESE = "\u65e5\u672c\u8a9e\u306e\u672c".encode("cp932").hex()
gray = "/ColorSpace /DeviceGray /BitsPerComponent 1"
picture("jpx.pdf", "/Filter /JPXDecode", JPX)
picture("jbig2.pdf", f"{gray} /Filter /JBIG2Decode", JBIG2)
picture("ccitt.pdf", f"{gray} /Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns 64 /Rows 64 /BlackIs1 true >>", CCITT)
write("cjk.pdf", "/Font << /J 5 0 R >>", b"BT /J 20 Tf 20 100 Td <" + JAPANESE.encode() + b"> Tj ET", [
    b"<< /Type /Font /Subtype /Type0 /BaseFont /Ryumin-Light /Encoding /90ms-RKSJ-H /DescendantFonts [6 0 R] >>",
    b"<< /Type /Font /Subtype /CIDFontType0 /BaseFont /Ryumin-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /FontDescriptor 7 0 R /DW 1000 >>",
    b"<< /Type /FontDescriptor /FontName /Ryumin-Light /Flags 6 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>",
])
write("symbol.pdf", "/Font << /S 5 0 R /Z 6 0 R >>", b"BT /S 24 Tf 20 120 Td (abgd) Tj ET BT /Z 24 Tf 20 60 Td (4ln) Tj ET", [
    b"<< /Type /Font /Subtype /Type1 /BaseFont /Symbol >>",
    b"<< /Type /Font /Subtype /Type1 /BaseFont /ZapfDingbats >>",
])
