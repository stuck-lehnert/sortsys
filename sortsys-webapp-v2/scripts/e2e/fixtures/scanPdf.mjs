export const embeddedText = "Embedded inspection report";
export const scanLines = ["Lieferschein Müller", "Beton 123.45", "Delivery note"];

export async function makeScanPdf(page, pages) {
  await page.evaluate(({ pages, embeddedText, scanLines }) => {
    document.body.replaceChildren();

    const canvas = document.createElement("canvas");
    canvas.width = 1400;
    canvas.height = 520;
    const context = canvas.getContext("2d");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "black";
    context.font = "64px sans-serif";
    scanLines.forEach((line, index) => {
      context.fillText(line, 60, 100 + index * 130);
    });
    const scan = canvas.toDataURL("image/jpeg", 0.95);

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
  }, { pages, embeddedText, scanLines });

  return page.pdf({ width: "750px", height: "320px" });
}
