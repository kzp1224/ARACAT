# -*- coding: utf-8 -*-
from docx import Document
from docx.shared import Pt
from docx.oxml.ns import qn
from datetime import datetime

doc = Document()

# Set default East Asian font so Chinese renders properly
style = doc.styles["Normal"]
style.font.name = "Microsoft YaHei"
style.font.size = Pt(12)
style._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")

title = doc.add_heading("测试3", level=0)
for run in title.runs:
    run.font.name = "Microsoft YaHei"
    run._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")

p = doc.add_paragraph("这是一份由 DeepSeek Harness 自动生成的测试文档。")
p2 = doc.add_paragraph("生成时间：" + datetime.now().strftime("%Y-%m-%d %H:%M:%S"))
p3 = doc.add_paragraph("文件名：测试3.docx")

doc.save(r"C:\Users\Administrator\Desktop\手机控制电脑ai\ARACAT\测试3.docx")
print("saved")
