
from pathlib import Path
from PIL import Image, ImageDraw
import sys
folder = Path(sys.argv[1])
files = sorted(folder.glob("page-*.png"))
inch = (165, 234)
for start in range(0, len(files), 18):
    batch = files[start:start + 18]
    contact = Image.new("RGB", (6*inch[0], 3*(inch[1]+20)), "#ebedf5")
    draw = ImageDraw.Draw(contact)
    for i, file in enumerate(batch):
        thumb = Image.open(file).convert("RGB")
        thumb.thumbnail(inch)
        x,y = (i%6)*inch[0], (i//6)*(inch[1]+20)
        contact.paste(thumb,(x+(inch[0]-thumb.width)//2,y))
        draw.text((x+5,y+inch[1]+2),file.stem,fill="black")
    contact.save(folder / f"contact-{start//18 + 1}.png")

