"""Extrait le contenu des dépliants PDF vers data/seed/lessons.json (outil de reprise, à usage unique).

Usage : python scripts/extract_pdfs.py data/seed/pdf data/seed
Nécessite : pip install pymupdf
"""
import glob, json, os, re, site, sys
sys.path.append(site.getusersitepackages())
import pymupdf

src, out = sys.argv[1], sys.argv[2]


def clean(text):
    text = re.sub(r"[ \t\n]+", " ", text).strip()
    text = re.sub(r"(?<=\w)- (?=\w)", "-", text)  # trait d'union en fin de ligne
    text = re.sub(r" ?¶ ?", "\n", text).strip()  # listes numérotées (décalogue)
    return re.sub(r" ([.,])", r"\1", text)


def lines_of(page):
    rows = []
    for block in page.get_text("dict")["blocks"]:
        for line in block.get("lines", []):
            spans = [s for s in line["spans"] if s["text"].strip()]
            if spans:
                rows.append((line["bbox"], line["spans"]))
    col = lambda x: 0 if x < 290 else 1 if x < 575 else 2
    # La pastille du numéro est légèrement plus basse que la question : on la remonte.
    top = lambda r: r[0][1] - (6 if r[1][0]["color"] == 0xFFFFFF else 0)
    return sorted(rows, key=lambda r: (col(r[0][0]), round(top(r)), r[0][0]))


lessons = []
for path in sorted(glob.glob(os.path.join(src, "*.pdf"))):
    number = int(re.search(r"Lecon_(\d+)", path).group(1))
    doc = pymupdf.open(path)
    front, inner = doc[0], doc[1]
    lesson = {"number": number, "pdf": os.path.basename(path), "accent": "", "questions": []}

    # Volet gauche : verset à retenir
    verse, ref = [], []
    left = [r for r in lines_of(front) if r[0][0] < 290]
    # Leçons longues : ce volet contient la suite des questions, pas de verset.
    continued = any("suite et fin" in "".join(s["text"] for s in r[1]) for r in left)
    for box, spans in [] if continued else left:
        text = "".join(s["text"] for s in spans)
        if spans[0]["font"].startswith("Alegreya-"):
            verse.append(text)
        elif text.strip() not in ("Verset à retenir", "Mes notes"):
            ref.append(text)
    lesson["key_verse"], lesson["key_verse_ref"] = clean(" ".join(verse)), clean(" ".join(ref))
    lesson["title"] = clean(" ".join(
        "".join(s["text"] for s in sp) for b, sp in lines_of(front)
        if b[0] > 575 and sp[0]["font"].startswith("Alegreya-")))

    # Page intérieure : questions, versets et notes
    current, passage, last_kind = None, None, None
    for box, spans in lines_of(inner) + (left if continued else []):
        if box[1] < 40:
            continue
        for s in spans:
            text, font, size, color = s["text"], s["font"], s["size"], s["color"]
            if not text.strip():
                if passage is not None and last_kind == "body":
                    passage["text"] += text
                continue
            if color == 0xFFFFFF and text.strip().isdigit():
                current = {"number": int(text), "text": "", "passages": []}
                lesson["questions"].append(current)
                passage, last_kind = None, "num"
            elif color not in (0x1E1E22, 0xFFFFFF) and last_kind in ("num", "question"):
                current["text"] += " " + text
                lesson["accent"] = f"#{color:06x}"
                last_kind = "question"
            elif text.strip() == "R/":
                last_kind = "answer"
            elif re.fullmatch(r"\d+\.", text.strip()) and passage is not None:
                passage["text"] += f"¶{text.strip()} "
                last_kind = "body"
            elif color not in (0x1E1E22, 0xFFFFFF) and "ExtraBold" in font and current:
                if last_kind == "ref":
                    passage["ref"] += " " + text
                else:
                    passage = {"ref": text, "text": ""}
                    current["passages"].append(passage)
                last_kind = "ref"
            elif "Regular" in font and passage is not None:
                passage["text"] += (" " if s is spans[0] else "") + text
                last_kind = "body"
            else:
                print(f"  ! L{number} non classé : {font} {size:.1f} {color:#x} {text!r} {[round(v) for v in box]}")
    for q in lesson["questions"]:
        q["text"] = clean(q["text"])
        for p in q["passages"]:
            p["ref"], p["text"] = clean(p["ref"]), clean(p["text"])

    for img in front.get_images(full=True):
        data = doc.extract_image(img[0])
        if data["ext"] in ("jpeg", "jpg"):
            lesson["image"] = f"lecon-{number:02d}.jpg"
            with open(os.path.join(out, "images", lesson["image"]), "wb") as fh:
                fh.write(data["image"])
        elif number == 1:
            pix = pymupdf.Pixmap(doc, img[0])
            if img[1]:
                pix = pymupdf.Pixmap(pix, pymupdf.Pixmap(doc, img[1]))
            pix.save(os.path.join(out, "logo.png"))
    lessons.append(lesson)

with open(os.path.join(out, "lessons.json"), "w", encoding="utf-8") as fh:
    json.dump(lessons, fh, ensure_ascii=False, indent=2)
print(f"{len(lessons)} leçons, {sum(len(l['questions']) for l in lessons)} questions")
