const isMapUrl =
  /(?:google\.com|goo\.gl)\/maps|maps\.(?:google|apple|app\.goo\.gl)/;

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

function decodeEntities(html: string): string {
  return html.replace(
    /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]+));/gi,
    (all, decimal, hex, name) => {
      if (name) return entities[name.toLowerCase()] ?? all;
      const code = decimal ? parseInt(decimal, 10) : parseInt(hex, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    },
  );
}

/**
 * Only allows secure web links. A javascript: link could run code on our site.
 * Nearly every site supports https, so we change http links to it.
 */
function webUrl(text: string | undefined): string | undefined {
  try {
    const url = new URL((text ?? "").trim().replace(/^http:/i, "https:"));
    if (url.protocol === "https:") return url.toString();
  } catch {
    // Not an absolute URL.
  }
}

/**
 * Finds the page to open for an event. Google Calendar doesn't have a URL
 * field, so this looks in the location and description too.
 */
export function findLink(event: {
  url?: string;
  location: string;
  description: string;
}): string | undefined {
  const url = webUrl(event.url);
  if (url) return url;

  // Prefer a link in the description to a map.
  const location = webUrl(event.location);
  if (location && !isMapUrl.test(location)) return location;

  let { description } = event;
  let hidden: string | undefined;
  // Google's descriptions are sometimes plain text, like:
  //     'Prev line\nhttps://domain.com/path?a=b&c=d#hash\nNext line'
  // and sometimes HTML, like:
  //     'Prev line<br><a href="https://domain.com/path?a=b&amp;c=d#hash">https://domain.com/path?a=b&amp;c=d#hash</a><br>Next line'
  // We have to detect which in order to know how to decode it!
  if (/<br>|<\/a>/.test(description)) {
    // In case the text doesn't show it, like <a href="…">Book here</a>.
    hidden = /<a [^>]*href="([^"]*)"/i.exec(description)?.[1];
    description = decodeEntities(
      description
        // These can break up an otherwise valid URL.
        .replace(/<wbr \/>/g, "")
        // Tags like <br> and <p> often act as spacing.
        .replace(/<[^>]+>/g, " "),
    );
  }
  // Search for a URL that starts with http(s):// or www., contains no spaces or
  // quotes, and ends with a unicode word character, closing parenthesis, or
  // slash. Also, hostnames must contain a dot or (IPv6) colon.
  const urls = description.match(
    /\b(?:https?:\/\/[^'"\s.]+[.:]|www\.)[^'"\s]+[\w)\/]/gu,
  );
  if (!urls) return webUrl(decodeEntities(hidden ?? "")) ?? location;

  let found = urls.find((candidate) => !isMapUrl.test(candidate)) ?? urls[0];
  found = "https://" + found.replace(/^https?:\/\//, "");
  // Remove unbalanced closing parentheses, so that (https://example.com) works
  // as well as https://en.wikipedia.org/wiki/101_(number).
  let excess = found.split(")").length - found.split("(").length;
  while (found.endsWith(")") && excess-- > 0) found = found.slice(0, -1);
  return found;
}
