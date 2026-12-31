import {
  regionConfig,
  regionNames,
  subscriptions,
  type RegionName,
  type Subscription,
} from "../config.ts";

/** Addresses in the pages use this. The scripts replace it on staging. */
export const SITE = "https://cicalendar.uk";

export interface Assets {
  css: string;
  regionJs: string;
  subscribeJs: string;
  analyticsJs: string;
}

/** All pages, by file name. */
export function buildPages(assets: Assets): Record<string, string> {
  const pages: Record<string, string> = {
    "index.html": homePage(assets),
    "404.html": notFoundPage(assets),
  };
  for (const region of regionNames) {
    pages[`${region}.html`] = regionPage(region, assets);
    pages[`${region}/subscribe.html`] = subscribePage(region, assets);
  }
  return pages;
}

function escape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/"/g, "&quot;");
}

function layout({
  title,
  description,
  assets,
  head = "",
  body,
}: {
  title: string;
  description: string;
  assets: Assets;
  head?: string;
  body: string;
}): string {
  const image = `${SITE}/opengraph-image.jpeg`;
  return `<!doctype html>
<html lang="en-GB">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escape(title)}</title>
    <meta name="description" content="${escape(description)}" />
    <!-- For WhatsApp's requirements, see
         https://developers.facebook.com/docs/whatsapp/link-previews/ -->
    <meta property="og:title" content="${escape(title)}" />
    <meta property="og:description" content="${escape(description)}" />
    <meta property="og:image" content="${image}" />
    <meta property="og:image:type" content="image/jpeg" />
    <meta property="og:image:width" content="300" />
    <meta property="og:image:height" content="300" />
    <meta name="twitter:card" content="summary_large_image" />
    <link rel="icon" href="/icon.svg" type="image/svg+xml" sizes="any" />
    <link rel="stylesheet" href="${assets.css}" />
    <script type="module" async src="${assets.analyticsJs}"></script>${head}
  </head>
  <body>
${body}
  </body>
</html>
`;
}

function nav(html = ""): string {
  return `<div class="nav"><a href="/">CI Calendar UK</a>${html}</div>`;
}

function homePage(assets: Assets): string {
  const item = (icon: string, region: RegionName, nested = "") =>
    `<li style="--icon: '${icon}'">
            <a href="/${region}">${escape(regionConfig[region].name)}</a>${nested}
          </li>`;
  return layout({
    title: "CI Calendar UK",
    description: "Calendar of contact improvisation events in the UK",
    assets,
    body: `    <div class="column">
      ${nav()}
      <div class="text">
        <p class="intro">Weekly calendar of contact improvisation events.</p>
        <p class="no-margin-bottom">Select a region:</p>
        <ul class="regions">
          ${item("🌊", "brighton")}
          ${item("🚇", "london")}
          ${item(
            "↙️",
            "southwest",
            `
            <ul class="regions">
          ${item("🌉", "bristol")}
          ${item("🧀", "gloucestershire")}
            </ul>`,
          )}
        </ul>
        <div class="credits">
          <p>Made with 🤍 by Sim and John.</p>
          <p>
            Source code on
            <a href="https://github.com/simrun/cicalendaruk" target="_blank">Github</a>.
          </p>
        </div>
      </div>
    </div>`,
  });
}

function notFoundPage(assets: Assets): string {
  return layout({
    title: "Page not found | CI Calendar UK",
    description: "Calendar of contact improvisation events in the UK",
    assets,
    body: `    <div class="column">
      ${nav()}
      <div class="text"><p>Sorry, this page doesn’t exist.</p></div>
    </div>`,
  });
}

function regionPage(region: RegionName, assets: Assets): string {
  const { name, nameInSentence = name } = regionConfig[region];
  return layout({
    title: `${name} | CI Calendar UK`,
    description: `Calendar of Contact Improvisation events in ${nameInSentence}`,
    assets,
    head: `
    <link rel="preload" href="/events/${region}.json" as="fetch" crossorigin />
    <script type="module" src="${assets.regionJs}"></script>`,
    body: `    <div class="region">
      ${nav(`<span>&nbsp;›&nbsp;${escape(name)}</span>`)}
      <!-- Always present, as screen readers may only announce changes to it. -->
      <div id="status" role="status"></div>
      <div id="calendar" data-region="${region}">
        <noscript><p class="message">Please turn on JavaScript to see the calendar.</p></noscript>
      </div>
    </div>`,
  });
}

/** An app icon, or one of the symbols in its menus. */
function icon(file: string): string {
  return `<img src="/${file}" width="18" height="18" class="app-icon" alt="" />`;
}

/** Links that depend on which subscription is chosen. */
function linksFor({ query, calendarName }: Subscription) {
  // There isn't good documentation on how to build subscribe to ICS links for
  // the major calendar apps. This was gathered from many sources, including:
  // https://stackoverflow.com/questions/75119105/how-to-create-a-subscribtion-link-to-ics-webcal-calendars
  const https = `${SITE}/subscribe.ics?${query}`;
  const webcal = https.replace("https://", "webcal://");
  const outlook = (host: string) =>
    `https://${host}/calendar/0/addfromweb?name=${encodeURIComponent(calendarName)}&url=${encodeURIComponent(https)}`;
  return {
    name: calendarName,
    https,
    webcal,
    // Only seems to work (on desktop web) with webcal or http (not https).
    // Using /render instead of /r seems better supported on Android at first
    // glance (after the Google Calendar app opens, instead of doing nothing it
    // asks if you want to add the calendar) but this only provides false hope
    // since as of Sept 2024 adding ICS calendars on Android always fails. So
    // stick to /r which at least fails slightly more obviously.
    google: `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`,
    office: outlook("outlook.office.com"),
    outlook: outlook("outlook.live.com"),
  };
}

function subscribePage(region: RegionName, assets: Assets): string {
  const { name, nameInSentence = name } = regionConfig[region];
  const options = subscriptions.filter((s) => s.region === region);
  // Start with the one that has the most events.
  const [main, other] = options
    .toSorted((a, b) => (a.without?.length ?? 0) - (b.without?.length ?? 0))
    .map(linksFor);

  type Link = keyof typeof main;
  // The checkbox swaps these with data-other.
  const otherValue = (key: Link) =>
    other ? ` data-other="${escape(other[key])}"` : "";
  const calendarName = `<span${otherValue("name")}>${escape(main.name)}</span>`;
  const link = (key: Link, text: string) => `<div class="indented">
                <a href="${escape(main[key])}"${otherValue(key)}>${text}</a>
              </div>`;
  const address = `<div class="indented">
                <a class="break-anywhere" href="${escape(main.https)}"${otherValue("https")}>${escape(main.https)}</a>
              </div>`;

  const androidSteps = `<li>In the top left, tap Menu ${icon("android-menu-icon-24dp.png")}.</li>
              <li>Tap Settings ${icon("android-settings-icon-24dp.png")}.</li>
              <li>
                Tap “${calendarName}”. If you don’t find the calendar listed,
                tap “Show more”.
              </li>
              <li>At the top of the page, make sure Sync is on.</li>
            </ol>
            <p>
              Note: It might take some time for your events to show up after you
              turn on sync. (If you still have trouble, try
              <a href="https://support.google.com/calendar/answer/6261951">Google’s sync troubleshooting tips</a>.)
            </p>`;
  const googleIcon = icon("google-calendar-icon-24dp.svg");

  return layout({
    title: `Subscribe to ${name} | CI Calendar UK`,
    description: `Lets you subscribe to the ${name.replace(/^The /, "")} calendar feed`,
    assets,
    head: `
    <script type="module" src="${assets.subscribeJs}"></script>`,
    body: `    <div class="column">
      ${nav(`<span>&nbsp;›&nbsp;<a href="/${region}">${escape(name)}</a></span><span class="wide-only">&nbsp;›&nbsp;Subscribe</span>`)}
      <div class="text">
        <p>
          You can subscribe to this calendar so the latest CI events in
          ${escape(nameInSentence)} automatically appear in your calendar app.
        </p>
        ${
          other
            ? `<p class="no-margin-bottom">
          Choose whether to include events from the rest of the UK:
        </p>
        <div class="indented">
          <input type="checkbox" id="include-rest-of-uk" checked autocomplete="off" />
          <label for="include-rest-of-uk">Include rest of UK (multi-day intensives and CI festivals only)</label>
        </div>
        <p>Then select your calendar app to see instructions:</p>`
            : `<p>Select your calendar app to see instructions:</p>`
        }
        <details>
          <summary>Google Calendar ${googleIcon}</summary>
          <p>Select your platform:</p>
          <details>
            <summary>To subscribe on Android</summary>
            <p class="italic">
              If you are signed in to multiple Google Accounts, you’ll need to
              subscribe on a computer instead.
            </p>
            <ol>
              <li>
                <em>Long-press</em> the following link and select
                <em>“Open in new tab”</em> (it won’t work if you just click it):
                ${link("google", "Add to Google Calendar")}
              </li>
              <li>
                Now switch to the Google Calendar tab you just opened (e.g. by
                swiping the address bar leftwards). You should be on the Google
                Calendar <em>website</em> (not app!).
              </li>
              <li>Accept the prompt it shows to add the calendar.</li>
              <li>Wait up to a minute, for the events to show up.</li>
              <li>Open the Google Calendar app&nbsp;${googleIcon}.</li>
              ${androidSteps}
          </details>
          <details>
            <summary>To subscribe on iPhone/iPad</summary>
            <ol>
              <li>
                Click the following link:
                ${link("google", "Add to Google Calendar")}
              </li>
              <li>
                <!-- It opens in the browser, so doesn't need the app. See
                     https://support.google.com/calendar/answer/37100?co=GENIE.Platform%3DiOS -->
                Google Calendar should open. Accept the prompt it shows to add
                the calendar.
              </li>
            </ol>
            <p>
              You should now see the “${calendarName}” calendar appear in your
              list of calendars on both iOS and web.
            </p>
            <p style="font-weight: 700">
              TODO: Please can someone confirm to John that this works on iOS?
            </p>
          </details>
          <details>
            <summary>To subscribe on a computer</summary>
            <ol>
              <li>
                Click the following link:
                ${link("google", "Add to Google Calendar")}
              </li>
              <li>
                The Google Calendar website should open, and show a prompt to
                add the calendar.
              </li>
              <li class="italic">
                If you are signed in to multiple Google Accounts, check that the
                profile photo in the top right is the account you want to use.
                If not, click Cancel on the prompt, switch account by clicking
                your profile photo, and then the prompt to add the calendar
                should reappear.
              </li>
              <li>Accept the prompt to add the calendar.</li>
            </ol>
            <p>
              You should now see the “${calendarName}” calendar appear in your
              list of calendars on web.
            </p>
            <p>
              If you also have Android phones/tablets, you’ll additionally need
              to configure each device to sync the calendar before it will show
              up there, by following
              <a href="https://support.google.com/calendar/answer/6261951#zippy=%2Cconfirm-that-the-correct-calendar-is-synced:~:text=Confirm%20that%20the%20correct%20calendar%20is%20synced">these instructions</a>,
              copied here:
            </p>
            <ol start="3">
              <li>
                Open the Google Calendar app&nbsp;${googleIcon} on your Android
                device.
              </li>
              ${androidSteps}
          </details>
          <blockquote class="callout tip">
            <span class="icon">💡</span> Once added you should be able to easily
            show/hide the “${calendarName}” calendar by toggling its checkbox in
            the left-hand sidebar. (Click
            ${icon("android-menu-icon-24dp.png")} to show the sidebar; on
            mobile, the calendar might appear under “Show more”.)
          </blockquote>
        </details>
        <details>
          <summary>iOS/macOS Calendar app ${icon("apple-icon-24dp.svg")}</summary>
          <ol>
            <li>
              Click the following link:
              ${link("webcal", "Add to calendar")}
            </li>
            <li>Choose iCloud from the Location dropdown, if applicable.</li>
            <li>
              Choose a short interval from the Auto-refresh dropdown, if
              applicable.
            </li>
          </ol>
          <p>
            If you subscribed on iOS, you’ll need to subscribe separately on any
            other Apple devices you use. If you subscribed on macOS and chose
            iCloud from the Location dropdown, it
            <a href="https://support.apple.com/en-gb/102301">should sync</a> to
            your other Apple devices.
          </p>
          <blockquote class="callout tip">
            <span class="icon">💡</span> Once added you should be able to easily
            show/hide the “${calendarName}” calendar by toggling its checkbox.
            On iOS this is in the Calendars list at the bottom of the screen. On
            macOS this is in the left sidebar.
          </blockquote>
        </details>
        <details>
          <summary>Microsoft Outlook ${icon("outlook-icon-24dp.svg")}</summary>
          <ol class="lettered">
            <li>
              If you use MS Office 365, try clicking the following link:
              ${link("office", "Add to Outlook calendar")}
            </li>
            <li>
              If you use the free Outlook.com, try clicking the following link:
              ${link("outlook", "Add to Outlook.com calendar")}
            </li>
            <li>
              If neither of those work, try clicking the following link:
              ${link("webcal", "Add to calendar")}
            </li>
            <li>
              If that doesn’t work,
              <a href="https://support.microsoft.com/en-us/office/import-or-subscribe-to-a-calendar-in-outlook-com-or-outlook-on-the-web-cff1429c-5af6-41ec-a5b4-74f2c278e98c">follow your calendar’s instructions</a>
              to <em>subscribe</em> to the following ICS (iCal) URL:
              ${address}
            </li>
          </ol>
        </details>
        <details>
          <summary>Other</summary>
          <ol class="lettered">
            <li>
              Try clicking the following link:
              ${link("webcal", "Add to calendar")}
            </li>
            <li>
              If that doesn’t work, follow your calendar’s instructions to
              subscribe to the following ICS (iCal) URL:
              ${address}
            </li>
          </ol>
        </details>
        <blockquote class="callout note">
          <span class="icon">ℹ️</span> New/updated events might take several
          hours to sync to your calendar.
        </blockquote>
      </div>
    </div>`,
  });
}
