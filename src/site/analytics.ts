// Only count visits to the live site, not to staging or during development.
const ID = "G-G4H7QHT4TP";

declare global {
  interface Window {
    dataLayer: unknown[];
  }
}

if (/^(www\.)?cicalendar\.uk$/.test(location.hostname)) {
  window.dataLayer = [];
  // Google's script only accepts `arguments` objects, not arrays.
  const gtag: (...args: unknown[]) => void = function () {
    window.dataLayer.push(arguments);
  };
  gtag("js", new Date());
  gtag("config", ID);
  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${ID}`;
  document.head.append(script);
}

export {};
