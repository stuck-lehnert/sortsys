export const embeddedText = "Embedded inspection report";
export const scanLines = ["Lieferschein Müller", "Beton 123.45", "Delivery note"];

export async function makeScanImage(page, mime = "image/jpeg", rotation = 0) {
  return page.evaluate(({ mime, rotation, scanLines }) => {
    const width = 1400;
    const height = 520;
    const canvas = document.createElement("canvas");
    const quarterTurn = Math.abs(rotation) === 90;
    canvas.width = quarterTurn ? height : width;
    canvas.height = quarterTurn ? width : height;

    const context = canvas.getContext("2d");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.translate(canvas.width / 2, canvas.height / 2);
    context.rotate(rotation * Math.PI / 180);
    context.translate(-width / 2, -height / 2);

    context.fillStyle = "black";
    context.font = "64px sans-serif";
    scanLines.forEach((line, index) => {
      context.fillText(line, 60, 100 + index * 130);
    });

    return canvas.toDataURL(mime, 0.95);
  }, { mime, rotation, scanLines });
}

export async function makeScanPdf(page, pages) {
  const scan = await makeScanImage(page);
  await page.evaluate(({ pages, embeddedText, scan }) => {
    document.body.replaceChildren();

    for (const [index, kind] of pages.entries()) {
      const section = document.createElement("section");
      if (index > 0) section.style.breakBefore = "page";

      if (kind === "text") {
        section.textContent = embeddedText;
      } else {
        const image = document.createElement("img");
        image.src = scan;
        image.width = 700;
        section.append(image);

        if (kind === "marked") {
          const footer = document.createElement("footer");
          footer.textContent = "Seite 1";
          section.append(footer);
        }
      }
      document.body.append(section);
    }
  }, { pages, embeddedText, scan });

  return page.pdf({ width: "750px", height: "320px" });
}
