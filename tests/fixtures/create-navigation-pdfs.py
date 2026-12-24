"""Create small real PDFs for contents, links and back/forward checks.

navigation.pdf: six 420x700 pages. An outline (nested, with a named
destination and a web entry) and, on page 1, link annotations: an explicit
destination with a zoom, a named destination, a NextPage action, an https
link, a tel: link (not opened) and a file: link (dropped by PDF.js).
plain.pdf: three pages without an outline.
mixed.pdf: sixty pages of different widths.
"""
from pathlib import Path
import sys

folder = Path(sys.argv[1])
folder.mkdir(parents=True, exist_ok=True)


def write(name, objects):
    pdf = bytearray(b'%PDF-1.4\n')
    offsets = []
    for index, obj in enumerate(objects, 1):
        offsets.append(len(pdf))
        pdf.extend(f'{index} 0 obj\n'.encode() + obj + b'\nendobj\n')
    xref = len(pdf)
    pdf.extend(f'xref\n0 {len(objects) + 1}\n0000000000 65535 f \n'.encode())
    pdf.extend(b''.join(f'{offset:010} 00000 n \n'.encode() for offset in offsets))
    pdf.extend(f'trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF'.encode())
    (folder / name).write_bytes(pdf)


def document(name, pages, extra_lines, outline, width=lambda index: 420):
    """Objects: 1 catalog, 2 pages, 3 font, then per page (page, content), then annotations and outline."""
    objects = [None, None, b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
    page_refs = [4 + index * 2 for index in range(pages)]
    annotation_start = 4 + pages * 2
    annotations = extra_lines(page_refs)
    annotation_refs = list(range(annotation_start, annotation_start + len(annotations)))
    for index in range(pages):
        lines = [f'BT /F1 22 Tf 40 640 Td (Navigation PDF page {index + 1}) Tj ET',
                 f'BT /F1 16 Tf 40 350 Td (Target line {index + 1}) Tj ET']
        if index in (2, 5):
            lines.append(f'BT /F1 16 Tf 40 200 Td (Deep marker {index + 1}) Tj ET')
        if index == 0:
            for label, y in [('Explicit link to page 4', 410), ('Named link to page 5', 370), ('Next page action', 290),
                             ('Web link', 250), ('Phone link', 170), ('File link', 130)]:
                lines.append(f'BT /F1 14 Tf 40 {y} Td ({label}) Tj ET')
        stream = ('\n'.join(lines) + '\n').encode()
        annots = f' /Annots [{" ".join(f"{ref} 0 R" for ref in annotation_refs)}]' if index == 0 and annotations else ''
        objects.append(f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width(index)} 700] /Resources << /Font << /F1 3 0 R >> >> /Contents {page_refs[index] + 1} 0 R{annots} >>'.encode())
        objects.append(f'<< /Length {len(stream)} >>\nstream\n'.encode() + stream + b'endstream')
    objects.extend(annotations)
    outline_root = len(objects) + 1
    catalog = '<< /Type /Catalog /Pages 2 0 R'
    if pages >= 5:
        catalog += f' /Names << /Dests << /Names [(chapter5) [{page_refs[4]} 0 R /FitH 700]] >> >>'
    if outline:
        items = outline(page_refs)
        first = outline_root + 1
        # Items are (title, action, children); children are one level deep here.
        flat = []
        for title, action, children in items:
            flat.append((title, action, None, children))
        numbers = {}
        next_number = first
        for position, (title, action, _, children) in enumerate(flat):
            numbers[position] = next_number
            next_number += 1 + len(children)
        objects.append(f'<< /Type /Outlines /First {first} 0 R /Last {numbers[len(flat) - 1]} 0 R /Count {len(flat)} >>'.encode())
        for position, (title, action, _, children) in enumerate(flat):
            number = numbers[position]
            links = f' /Parent {outline_root} 0 R'
            if position > 0:
                links += f' /Prev {numbers[position - 1]} 0 R'
            if position < len(flat) - 1:
                links += f' /Next {numbers[position + 1]} 0 R'
            if children:
                links += f' /First {number + 1} 0 R /Last {number + len(children)} 0 R /Count {len(children)}'
            objects.append(f'<< /Title ({title}){links} {action} >>'.encode())
            for child_index, (child_title, child_action) in enumerate(children):
                child = number + 1 + child_index
                child_links = f' /Parent {number} 0 R'
                if child_index > 0:
                    child_links += f' /Prev {child - 1} 0 R'
                if child_index < len(children) - 1:
                    child_links += f' /Next {child + 1} 0 R'
                objects.append(f'<< /Title ({child_title}){child_links} {child_action} >>'.encode())
        catalog += f' /Outlines {outline_root} 0 R'
    objects[0] = (catalog + ' >>').encode()
    objects[1] = f'<< /Type /Pages /Count {pages} /Kids [{" ".join(f"{ref} 0 R" for ref in page_refs)}] >>'.encode()
    write(name, objects)


def link(y, action):
    return f'<< /Type /Annot /Subtype /Link /Rect [36 {y - 6} 380 {y + 20}] /Border [0 0 0] {action} >>'.encode()


document('navigation.pdf', 6,
    lambda pages: [
        link(410, f'/Dest [{pages[3]} 0 R /XYZ 0 350 2]'),
        link(370, '/A << /S /GoTo /D (chapter5) >>'),
        link(290, '/A << /S /Named /N /NextPage >>'),
        link(250, '/A << /S /URI /URI (https://example.com/clio) >>'),
        link(170, '/A << /S /URI /URI (tel:123) >>'),
        link(130, '/A << /S /URI /URI (file:///etc/passwd) >>'),
    ],
    lambda pages: [
        ('Part One', f'/Dest [{pages[0]} 0 R /XYZ 0 700 null]', [
            ('Chapter A', f'/Dest [{pages[1]} 0 R /XYZ 0 350 null]'),
            ('Chapter B', f'/Dest [{pages[3]} 0 R /Fit]'),
        ]),
        ('Part Two', '/Dest (chapter5)', []),
        ('Web entry', '/A << /S /URI /URI (https://example.com/outline) >>', []),
    ])
document('plain.pdf', 3, lambda pages: [], None)
document('mixed.pdf', 60, lambda pages: [], None, lambda index: 420 + index % 7 * 20)
