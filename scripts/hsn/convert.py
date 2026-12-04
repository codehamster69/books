"""Converts the GST portal's HSN/SAC master (HSN_SAC.xlsx) into
regional/in/hsn/hsn-sac.json.

Source: https://tutorial.gst.gov.in/downloads/HSN_SAC.xlsx
Run:    python3 scripts/hsn/convert.py HSN_SAC.xlsx   (needs openpyxl)
"""
import json
import re
import sys
from datetime import date
from pathlib import Path

import openpyxl

OUT = Path(__file__).resolve().parents[2] / 'regional/in/hsn/hsn-sac.json'


def clean(text):
    return re.sub(r'\s+', ' ', str(text or '')).strip()


def rows(sheet, width):
    out = {}
    for code, desc, *_ in list(sheet.iter_rows(values_only=True))[1:]:
        if code is None:
            continue
        code = str(code).strip()
        if code.isdigit() and len(code) < width and len(code) % 2:
            code = code.zfill(len(code) + 1)  # Excel dropped a leading 0
        if code.isdigit() and clean(desc):
            out[code] = clean(desc)
    return out


def main(path):
    wb = openpyxl.load_workbook(path, read_only=True)
    hsn = rows(wb['HSN_MSTR'], 8)
    sac = rows(wb['SAC_MSTR'], 6)
    data = {
        'source': 'https://tutorial.gst.gov.in/downloads/HSN_SAC.xlsx',
        'converted': date.today().isoformat(),
        'hsn': sorted(hsn.items()),
        'sac': sorted(sac.items()),
    }
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n')
    print(f'{len(hsn)} HSN and {len(sac)} SAC codes -> {OUT}')


if __name__ == '__main__':
    main(sys.argv[1])
