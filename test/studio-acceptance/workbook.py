"""Generate one synthetic workbook without evaluating input as code or macros."""
import json
import os
import re
import sys
from io import BytesIO
from pathlib import Path

import openpyxl
import xlsxwriter


root = Path(os.environ['TEMP']).resolve()
target = Path(sys.argv[1]).resolve()
assert root == Path.cwd().resolve() and (root / '.owned').is_file()
assert re.fullmatch(r'whale-studio-qa-[A-Za-z0-9]{6}', root.name)
assert target == root / 'A' / '核算.xlsx'
tables = json.loads(sys.argv[2])
buffer = BytesIO()
with xlsxwriter.Workbook(buffer, {'in_memory': True, 'strings_to_urls': False, 'strings_to_formulas': False}) as book:
    for name, table in tables.items():
        sheet = book.add_worksheet(name)
        for i, row in enumerate(table):
            sheet.write_row(i, 0, row)
    trial = book.add_worksheet('未发布')
    trial.write('A1', '手工试算')
    # An intentionally stale cached result. This sheet is not a source of truth.
    trial.write_formula('A2', '=3*5-4', None, 217)
binary = buffer.getvalue()
for cached in (True, False):
    check = openpyxl.load_workbook(BytesIO(binary), data_only=cached)
    for name, rows in tables.items():
        assert [list(r) for r in check[name].values] == rows
    assert check['未发布']['A2'].value == (217 if cached else '=3*5-4')
    check.close()
with target.open('xb') as out:
    out.write(binary)
