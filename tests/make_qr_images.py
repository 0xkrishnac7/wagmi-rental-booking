"""Turns the test QR numbers written by tests/dev_server.ts into the pictures the browser test uploads.
All test data is made up and signed with a throwaway test key (never real Aadhaar data)."""
import io
import segno
from PIL import Image
from reportlab.pdfgen import canvas
from reportlab.lib.utils import ImageReader
from pypdf import PdfReader, PdfWriter

segno.make(open("/tmp/qr_good.txt").read().strip(), error="m").save("/tmp/qr_good.png", scale=6, border=4)
im = Image.open("/tmp/qr_good.png").convert("RGB")
bg = Image.new("RGB", (im.width + 200, im.height + 200), "white"); bg.paste(im, (100, 100)); bg.save("/tmp/qr_photo.jpg", quality=92)
segno.make(open("/tmp/qr_forged.txt").read().strip(), error="m").save("/tmp/qr_forged.png", scale=6, border=4)
buf = io.BytesIO(); c = canvas.Canvas(buf); c.drawString(72, 780, "e-Aadhaar test")
c.drawImage(ImageReader("/tmp/qr_good.png"), 72, 300, width=360, height=360); c.save()
w = PdfWriter()
for p in PdfReader(io.BytesIO(buf.getvalue())).pages: w.add_page(p)
w.encrypt("ROHA1995"); w.write("/tmp/eaadhaar.pdf")
print("test QR pictures ready")
