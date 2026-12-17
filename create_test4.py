# -*- coding: utf-8 -*-
from datetime import datetime

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor


def set_font(style_or_run, name="Microsoft YaHei", size=None, bold=None, color=None):
    font = style_or_run.font
    font.name = name
    if size is not None:
        font.size = size
    if bold is not None:
        font.bold = bold
    if color is not None:
        font.color.rgb = color
    rpr = style_or_run._element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:eastAsia"), name)


def shade_cell(cell, fill):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    tc_pr.append(shd)


doc = Document()

# 页面与基础样式
section = doc.sections[0]
section.top_margin = Cm(2.2)
section.bottom_margin = Cm(2.2)
section.left_margin = Cm(2.4)
section.right_margin = Cm(2.4)

normal = doc.styles["Normal"]
set_font(normal, size=Pt(11), color=RGBColor(0x33, 0x33, 0x33))
normal.paragraph_format.line_spacing = 1.4
normal.paragraph_format.space_after = Pt(6)

for style_name, size in (("Title", 26), ("Heading 1", 15), ("Heading 2", 13)):
    style = doc.styles[style_name]
    style.font.color.rgb = RGBColor(0x1F, 0x3A, 0x5F)
    set_font(style, size=Pt(size), bold=True)

# 标题
title = doc.add_paragraph(style="Title")
title.alignment = WD_ALIGN_PARAGRAPH.CENTER
title_run = title.add_run("测试四")
set_font(title_run, size=Pt(28), bold=True, color=RGBColor(0x1F, 0x3A, 0x5F))

subtitle = doc.add_paragraph()
subtitle.alignment = WD_ALIGN_PARAGRAPH.CENTER
subtitle_run = subtitle.add_run("Word 文档生成与发送测试")
set_font(subtitle_run, size=Pt(12), color=RGBColor(0x66, 0x66, 0x66))

meta = doc.add_paragraph()
meta.alignment = WD_ALIGN_PARAGRAPH.CENTER
meta_run = meta.add_run(
    "生成工具：DeepSeek Harness    生成时间："
    + datetime.now().strftime("%Y-%m-%d %H:%M:%S")
)
set_font(meta_run, size=Pt(9.5), color=RGBColor(0x88, 0x88, 0x88))

# 一、文档说明
doc.add_heading("一、文档说明", level=1)
doc.add_paragraph(
    "本文档由 DeepSeek Harness 自动生成，用于测试 Word 文档的创建、保存与发送功能。"
    "文档中的文字和表格均为演示用测试数据，可以自由修改或删除。"
)

# 二、测试项目
doc.add_heading("二、测试项目", level=1)

rows = [
    ("1", "中文显示", "标题、正文及表格中的中文显示正常"),
    ("2", "段落排版", "段落缩进、行距与间距保持一致"),
    ("3", "表格内容", "表格边框、表头底色与文字完整可见"),
    ("4", "文件发送", "文件可被正常打开并下载查看"),
]

table = doc.add_table(rows=1, cols=3)
table.style = "Table Grid"
table.alignment = WD_TABLE_ALIGNMENT.CENTER
table.autofit = False
widths = (Cm(1.6), Cm(3.6), Cm(9.6))
headers = ("序号", "测试项目", "预期结果")
for idx, text in enumerate(headers):
    cell = table.rows[0].cells[idx]
    cell.text = ""
    para = cell.paragraphs[0]
    para.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = para.add_run(text)
    set_font(run, size=Pt(11), bold=True, color=RGBColor(0xFF, 0xFF, 0xFF))
    shade_cell(cell, "1F3A5F")
    cell.width = widths[idx]

for values in rows:
    cells = table.add_row().cells
    for idx, text in enumerate(values):
        cells[idx].text = ""
        para = cells[idx].paragraphs[0]
        para.alignment = (
            WD_ALIGN_PARAGRAPH.CENTER if idx == 0 else WD_ALIGN_PARAGRAPH.LEFT
        )
        run = para.add_run(text)
        set_font(run, size=Pt(10.5))
        cells[idx].width = widths[idx]

# 三、备注
doc.add_heading("三、备注", level=1)
remark = doc.add_paragraph()
remark.add_run("文件名：").bold = True
remark.add_run("测试四.docx")
remark2 = doc.add_paragraph()
remark2.add_run("文档状态：").bold = True
remark2.add_run("测试通过后可直接使用；如需调整内容，请告知。")


def add_page_number(paragraph):
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    prefix = paragraph.add_run("第 ")
    set_font(prefix, size=Pt(8.5), color=RGBColor(0x99, 0x99, 0x99))
    run = paragraph.add_run()
    fld_char_begin = OxmlElement("w:fldChar")
    fld_char_begin.set(qn("w:fldCharType"), "begin")
    instr_text = OxmlElement("w:instrText")
    instr_text.set(qn("xml:space"), "preserve")
    instr_text.text = " PAGE "
    fld_char_end = OxmlElement("w:fldChar")
    fld_char_end.set(qn("w:fldCharType"), "end")
    run._r.append(fld_char_begin)
    run._r.append(instr_text)
    run._r.append(fld_char_end)
    set_font(run, size=Pt(8.5), color=RGBColor(0x99, 0x99, 0x99))
    suffix = paragraph.add_run(" 页")
    set_font(suffix, size=Pt(8.5), color=RGBColor(0x99, 0x99, 0x99))


footer = section.footer
add_page_number(footer.paragraphs[0])

output = r"C:\Users\Administrator\Desktop\手机控制电脑ai\ARACAT\测试四.docx"
doc.save(output)
print("saved:", output)
