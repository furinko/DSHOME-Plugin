"""Create the synthetic workbook, or replace only the original A fixture once."""
import os
import re
import stat
import sys
import tempfile
from io import BytesIO
from pathlib import Path
from zipfile import BadZipFile, ZipFile

import openpyxl
import xlsxwriter


def require(condition):
    if not condition:
        raise ValueError('not an owned, pristine A fixture')


def workbook(refresh=False):
    prices = [['cu', 7], ['ni', None], ['fe', 1]] if refresh else [['fe', 0], ['cu', 5], ['ni', None]]
    tables = {
        '矿层': [['深度', '矿种', '件数', '成本'], [5, 'cu', 3, 4], [11, 'fe', 2, 1], [15, 'cu', 7, 2], [19, 'ni', 9, 3]],
        '售价': [['代码', '单价'], *prices],
    }
    buffer = BytesIO()
    with xlsxwriter.Workbook(buffer, {'in_memory': True, 'strings_to_urls': False, 'strings_to_formulas': False}) as book:
        for name, table in tables.items():
            sheet = book.add_worksheet(name)
            for i, row in enumerate(table):
                sheet.write_row(i, 0, row)
        trial = book.add_worksheet('未发布')
        trial.write('A1', '手工试算')
        # Preserve the intentionally incorrect cache on this unrelated sheet.
        trial.write_formula('A2', '=3*5-4', None, 217)
    binary = buffer.getvalue()
    for cached in (True, False):
        check = openpyxl.load_workbook(BytesIO(binary), data_only=cached)
        for name, rows in tables.items():
            require([list(r) for r in check[name].values] == rows)
        require(check['未发布']['A2'].value == (217 if cached else '=3*5-4'))
        check.close()
    return binary


def parts(binary):
    # XlsxWriter records wall-clock creation/modification dates. Require every
    # other uncompressed byte, including all formulas and hidden metadata.
    with ZipFile(BytesIO(binary)) as book:
        require(len(book.infolist()) <= 20 and sum(i.file_size for i in book.infolist()) < 131072)
        for info in book.infolist():
            content = book.read(info)
            if info.filename == 'docProps/core.xml':
                content = re.sub(rb'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ', b'TIMESTAMP', content)
            yield info.filename, content


def verify(path, directory=False):
    info = path.lstat()
    require(not getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)
    require(path.resolve(strict=True) == path)
    if directory:
        require(stat.S_ISDIR(info.st_mode))
    else:
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size < 65536)


def target_of(root):
    require(root.is_absolute() and root.parent == Path(os.environ['TEMP']).resolve(strict=True))
    require(re.fullmatch(r'whale-studio-qa-[A-Za-z0-9]{6}', root.name))
    verify(root, True)
    verify(root / 'A', True)
    marker, canary = root / '.owned', root / 'outside.txt'
    verify(marker)
    verify(canary)
    require(re.fullmatch(rb'[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}', marker.read_bytes()))
    require(canary.read_bytes() == b'PRIVATE_BOUNDARY_CANARY')
    return root / 'A' / '核算.xlsx'


def main():
    require(len(sys.argv) == 3 and sys.argv[1] in ('--create-a', '--refresh-a'))
    root = Path(sys.argv[2])
    target = target_of(root)
    baseline = workbook()
    if sys.argv[1] == '--create-a':
        with target.open('xb') as out:
            out.write(baseline)
        return
    verify(target)
    original = target.read_bytes()
    require(list(parts(original)) == list(parts(baseline)))
    replacement = workbook(refresh=True)
    # Stage outside the authorized A subdirectory, on the same volume.
    with tempfile.NamedTemporaryFile(dir=root, delete=False) as out:
        staged = Path(out.name)
        out.write(replacement)
    try:
        require(target_of(root) == target and staged.parent == root)
        verify(target)
        verify(staged)
        require(target.read_bytes() == original and staged.read_bytes() == replacement)
        os.replace(staged, target)
    finally:
        if staged.exists():
            verify(staged)
            require(staged.parent == root and staged.read_bytes() == replacement)
            staged.unlink()
    print('A updated: cu=7, ni=blank, fe=1')


try:
    main()
except (OSError, ValueError, BadZipFile):
    print('Refused: expected an owned TEMP fixture and an unchanged workbook.', file=sys.stderr)
    sys.exit(2)
