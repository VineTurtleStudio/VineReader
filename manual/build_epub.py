#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build the built-in VineReader manual EPUB.

Source layout:
  manual/src/xhtml/*.xhtml   (cover, titlepage, nav are OEBPS root/text; chapters in text/)
  manual/src/styles/manual.css
  manual/images/*.jpg
Output:
  public/manual/vinereader-manual.epub
"""

from __future__ import annotations

import datetime as dt
import os
import re
import sys
import uuid
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parent
SRC_XHTML = ROOT / "src" / "xhtml"
SRC_CSS = ROOT / "src" / "styles" / "manual.css"
IMAGES = ROOT / "images"
OUT = ROOT.parent / "public" / "manual" / "vinereader-manual.epub"

BOOK_ID = "urn:uuid:6a7c3c1e-8f4a-4d61-9b2e-0d2f4b8a9c31"
BOOK_TITLE = "VineReader 使用说明"
CREATOR = "VineTurtleStudio"
LANGUAGE = "zh-CN"
VERSION = "0.1.0"

CHAPTERS = [
    ("ch01-welcome", "第一章 欢迎与快速开始"),
    ("ch02-import-library", "第二章 导入与书架管理"),
    ("ch03-reading", "第三章 阅读操作"),
    ("ch04-formats", "第四章 支持格式与显示方式"),
    ("ch05-settings", "第五章 设置与个性化"),
    ("ch06-annotations-backup", "第六章 批注、备份与本地数据"),
    ("ch07-faq", "第七章 常见问题与快捷键"),
    ("ch08-closing", "第八章 结语与版本信息"),
]

FRONT_XHTML = ["cover", "titlepage", "nav"]


def esc(text: str) -> str:
    return (
        text.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def build_opf(modified: str) -> str:
    manifest = [
        '    <item id="cover-image" href="images/00-cover.jpg" media-type="image/jpeg" properties="cover-image"/>',
        '    <item id="style" href="styles/manual.css" media-type="text/css"/>',
        '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
        '    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
    ]
    spine = []

    # root-level nav.xhtml and text/*.xhtml
    for name in FRONT_XHTML:
        if name == "nav":
            spine.append('    <itemref idref="nav"/>')
            continue
        item_id = f"x-{name}"
        href = f"text/{name}.xhtml"
        manifest.append(
            f'    <item id="{item_id}" href="{href}" media-type="application/xhtml+xml"/>'
        )
        spine.append(f'    <itemref idref="{item_id}"/>')

    for name, _title in CHAPTERS:
        item_id = f"x-{name}"
        manifest.append(
            f'    <item id="{item_id}" href="text/{name}.xhtml" media-type="application/xhtml+xml"/>'
        )
        spine.append(f'    <itemref idref="{item_id}"/>')

    for image in sorted(IMAGES.glob("*.jpg")):
        # 00-cover.jpg 已作为 cover-image 声明，不能重复列入 manifest
        if image.name == "00-cover.jpg":
            continue
        item_id = f"img-{image.stem}"
        manifest.append(
            f'    <item id="{item_id}" href="images/{image.name}" media-type="image/jpeg"/>'
        )

    return f"""<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="{LANGUAGE}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">{BOOK_ID}</dc:identifier>
    <dc:title>{esc(BOOK_TITLE)}</dc:title>
    <dc:creator id="creator">{esc(CREATOR)}</dc:creator>
    <dc:language>{LANGUAGE}</dc:language>
    <dc:publisher>{esc(CREATOR)}</dc:publisher>
    <dc:date>{dt.date.today().isoformat()}</dc:date>
    <dc:description>VineReader 本地电子书与漫画阅读器的内置使用说明，包含导入书架、阅读操作、支持格式、设置、批注备份与常见问题。</dc:description>
    <meta property="dcterms:modified">{modified}</meta>
    <meta name="cover" content="cover-image"/>
  </metadata>
  <manifest>
{os.linesep.join(manifest)}
  </manifest>
  <spine toc="ncx">
{os.linesep.join(spine)}
  </spine>
</package>
"""


def build_ncx() -> str:
    points = [
        ("cover", "封面"),
        ("titlepage", "书名页"),
        ("nav", "目录"),
    ]
    points.extend(CHAPTERS)
    nav_points = []
    order = 1
    for item_id, label in points:
        href = "nav.xhtml" if item_id == "nav" else f"text/{item_id}.xhtml"
        nav_points.append(
            f"""    <navPoint id="navPoint-{order}" playOrder="{order}">
      <navLabel><text>{esc(label)}</text></navLabel>
      <content src="{href}"/>
    </navPoint>"""
        )
        order += 1

    return f"""<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="{LANGUAGE}">
  <head>
    <meta name="dtb:uid" content="{BOOK_ID}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>{esc(BOOK_TITLE)}</text></docTitle>
  <docAuthor><text>{esc(CREATOR)}</text></docAuthor>
  <navMap>
{os.linesep.join(nav_points)}
  </navMap>
</ncx>
"""


def build_container() -> str:
    return """<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
"""


def validate_files(opf: str, ncx: str) -> list[str]:
    import posixpath

    errors: list[str] = []
    xml_files = []
    for name in FRONT_XHTML:
        if name != "nav":
            xml_files.append((SRC_XHTML / f"{name}.xhtml", f"text/{name}.xhtml"))
    xml_files.append((SRC_XHTML / "nav.xhtml", "nav.xhtml"))
    for name, _title in CHAPTERS:
        xml_files.append((SRC_XHTML / f"{name}.xhtml", f"text/{name}.xhtml"))

    packaged = {"nav.xhtml", "toc.ncx", "styles/manual.css"}
    packaged.update({name for _src, name in xml_files})
    packaged.update({f"images/{image.name}" for image in IMAGES.glob("*.jpg")})

    for path, _href in xml_files:
        if not path.exists():
            errors.append(f"missing xhtml: {path}")
            continue
        try:
            ET.parse(path)
        except ET.ParseError as exc:
            errors.append(f"invalid xml in {path.name}: {exc}")

    # Validate generated metadata documents
    for label, text in (("content.opf", opf), ("toc.ncx", ncx)):
        try:
            ET.fromstring(text)
        except ET.ParseError as exc:
            errors.append(f"invalid generated {label}: {exc}")

    # Manifest 中的资源必须唯一存在，且每个 href 都必须在打包树里
    try:
        opf_root = ET.fromstring(opf)
        ns = {"o": "http://www.idpf.org/2007/opf"}
        hrefs: list[str] = []
        for item in opf_root.findall(".//o:manifest/o:item", ns):
            href = item.get("href") or ""
            hrefs.append(href)
            if href not in packaged:
                errors.append(f"manifest href missing from package: {href}")
        seen: set[str] = set()
        for href in hrefs:
            if href in seen:
                errors.append(f"duplicate manifest href: {href}")
            seen.add(href)
    except ET.ParseError:
        pass  # 上面已经记录解析错误

    # Verify every src/href in xhtml exists inside the packaged OEBPS tree
    ref_re = re.compile(r'(?:src|href)="([^"]+)"')
    for path, packaged_href in xml_files:
        if not path.exists():
            continue
        text = path.read_text(encoding="utf-8")
        base_dir = posixpath.dirname(packaged_href)
        for ref in ref_re.findall(text):
            if ref.startswith(("http://", "https://", "#", "mailto:")):
                continue
            ref_path, _, _frag = ref.partition("#")
            if not ref_path:
                continue
            resolved_href = posixpath.normpath(posixpath.join(base_dir, ref_path))
            if resolved_href not in packaged:
                errors.append(f"broken ref in {path.name}: {ref} -> {resolved_href}")
    return errors


def main() -> int:
    if not SRC_CSS.exists():
        print(f"missing css: {SRC_CSS}", file=sys.stderr)
        return 1
    modified = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    opf = build_opf(modified)
    ncx = build_ncx()

    errors = validate_files(opf, ncx)
    if errors:
        print("Validation failed:")
        for err in errors:
            print(" -", err)
        return 1

    OUT.parent.mkdir(parents=True, exist_ok=True)
    if OUT.exists():
        OUT.unlink()

    with zipfile.ZipFile(OUT, "w") as zf:
        # mimetype must be first and stored without compression
        zf.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        zf.writestr("META-INF/container.xml", build_container(), compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr("OEBPS/content.opf", opf, compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr("OEBPS/toc.ncx", ncx, compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr("OEBPS/styles/manual.css", SRC_CSS.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)

        for name in FRONT_XHTML:
            if name == "nav":
                zf.writestr("OEBPS/nav.xhtml", (SRC_XHTML / "nav.xhtml").read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
            else:
                zf.writestr(f"OEBPS/text/{name}.xhtml", (SRC_XHTML / f"{name}.xhtml").read_bytes(), compress_type=zipfile.ZIP_DEFLATED)

        for name, _title in CHAPTERS:
            zf.writestr(f"OEBPS/text/{name}.xhtml", (SRC_XHTML / f"{name}.xhtml").read_bytes(), compress_type=zipfile.ZIP_DEFLATED)

        for image in sorted(IMAGES.glob("*.jpg")):
            zf.writestr(f"OEBPS/images/{image.name}", image.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)

    size_kb = OUT.stat().st_size / 1024
    print(f"built {OUT} ({size_kb:.0f} KB)")
    with zipfile.ZipFile(OUT) as zf:
        names = zf.namelist()
        print(f"entries: {len(names)}; mimetype first+stored: {names[0] == 'mimetype' and zf.getinfo('mimetype').compress_type == zipfile.ZIP_STORED}")
        bad = zf.testzip()
        if bad:
            print(f"zip test failed at {bad}", file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())