// Keeps the links on the subscribe pages up to date.

/** The links, addresses and calendar names that have an alternative. */
const swappable = document.querySelectorAll<HTMLElement>("[data-other]");

document
  .querySelector("#include-rest-of-uk")
  ?.addEventListener("change", () => {
    for (const element of swappable) {
      const other = element.dataset.other!;
      if (element instanceof HTMLAnchorElement) {
        const current = element.getAttribute("href")!;
        if (element.textContent === current) element.textContent = other;
        element.setAttribute("href", other);
        element.dataset.other = current;
      } else {
        element.dataset.other = element.textContent!;
        element.textContent = other;
      }
    }
  });

// On staging, subscribe to staging instead of the live site.
const live = "cicalendar.uk";
if (location.hostname !== live && location.hostname !== `www.${live}`) {
  const replace = (text: string) =>
    text
      .replaceAll(`//${live}/`, `//${location.host}/`)
      .replaceAll(
        encodeURIComponent(`//${live}/`),
        encodeURIComponent(`//${location.host}/`),
      );
  for (const a of document.querySelectorAll<HTMLAnchorElement>(".text a")) {
    a.setAttribute("href", replace(a.getAttribute("href")!));
    a.textContent = replace(a.textContent!);
    if (a.dataset.other) a.dataset.other = replace(a.dataset.other);
  }
}
