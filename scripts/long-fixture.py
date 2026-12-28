"""Repeat the project-owned sample for optional long-reader integration testing."""
from pathlib import Path
import sys

from pypdf import PdfReader, PdfWriter

source = Path(__file__).resolve().parents[1] / "tests/fixtures/routing.pdf"
reader = PdfReader(source)
assert len(reader.pages) == 2
writer = PdfWriter()
for _ in range(50):
    writer.append(reader, import_outline=False)
with Path(sys.argv[1]).open("xb") as out:
    writer.write(out)
