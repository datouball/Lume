"""Regenerate the original two-page fixture. Only needed when editing the example."""
import json
from pathlib import Path
from reportlab.lib.colors import HexColor
from reportlab.pdfgen import canvas
from reportlab.lib.utils import simpleSplit

root = Path(__file__).resolve().parent.parent
sentences = [row[0] for row in json.loads((root / "demo/reading.json").read_text())]
pdf = canvas.Canvas(str(root / "tests/fixtures/routing.pdf"), pagesize=(540, 690), invariant=1)
pdf.setTitle("Choosing a Model at the Right Time")
pdf.setAuthor("Lume")
teal = "#236459"
ink = "#1E2928"
muted = "#586762"
light = "#B7CCC3"

def word(x, y, s, face="Helvetica", size=9, color=ink):
    pdf.setFont(face, size)
    pdf.setFillColor(HexColor(color))
    pdf.drawString(x, y, s)

def rule(x, y, x2, color=light):
    pdf.setStrokeColor(HexColor(color))
    pdf.setLineWidth(.65)
    pdf.line(x, y, x2, y)

def layout(n):
    word(48, 649, "L U M E    /    R E A D I N G   N O T E S", "Helvetica-Bold", 8, teal)
    word(401, 649, "MACHINE LEARNING", "Helvetica", 8, muted)
    rule(48,637,492)
    rule(48,49,492)
    word(48, 31, "Illustrative text for bilingual reading", "Times-Italic", 10, muted)
    word(466, 31, "0" + str(n) + " / 02", "Helvetica", 8, muted)

def body(ids, x, y, w, size=13):
    for l in simpleSplit(" ".join(sentences[i] for i in ids),"Times-Roman",size,w):
        word(x,y,l,"Times-Roman",size)
        y -= 1.46 * size
    return y - 6

def title(x, y, s):
    word(x, y, s, "Times-Bold", 17, ink)

layout(1)
word(48,578, "Choosing a Model at the Right Time","Times-Bold", 27)
word(49,552, "A short introduction to event-driven routing", "Times-Italic", 15, muted)
word(48,499, "ABSTRACT", "Helvetica-Bold", 9, teal)
body(range(3),48,475,444)
title(48, 386, "1    Signals from an agent")
y = body(range(3,6),48,359,444)
y = body([6],48,y-4,444)
title(48, y-21, "2    Defining a baseline")
body([7,8],48,y-48,444)
# Diagram with a fixed-flow baseline and an event marker.
for left, label in [(48,"Read input"),(218,"Run test"),(388,"Choose model")]:
    pdf.setFillColor(HexColor("#EEF5F2"))
    pdf.roundRect(left,118,104,33,5,fill=1,stroke=0)
    pdf.setFont("Helvetica",10)
    pdf.setFillColor(HexColor(teal))
    pdf.drawCentredString(left+52,131,label)
for x in (154,324):
    rule(x,134,x+58,teal)
    pdf.line(x+54,137,x+58,134)
    pdf.line(x+54,131,x+58,134)
word(48,91,"Figure 1.", "Times-Bold", 10)
word(91,91,"A test result can inform the next routing decision.","Times-Italic",10,muted)
pdf.showPage()
layout(2)
word(48,578,"Comparing routing policies","Times-Bold",26)
word(48,551,"An example with two columns and a repeated sentence.","Times-Italic",14,muted)
title(48, 501, "3    Matched inputs")
y = body([9,10],48,471,206,12.5)
body([11],48,y-6,206,12.5)
title(285,501,"4    Error reporting")
y = body([12,13],285,471,207,12.5)
body([14,15],285,y-6,207,12.5)
rule(48,256,492)
word(48,224,"READING CHECK", "Helvetica-Bold",9,teal)
word(48,193,sentences[16],"Times-Italic",17)
word(48,150,"The line above also appears in Section 3. Selecting each occurrence should retain","Times-Roman",12,muted)
word(48,132,"its own location, even when the translation is identical.","Times-Roman",12,muted)
pdf.showPage()
pdf.save()
