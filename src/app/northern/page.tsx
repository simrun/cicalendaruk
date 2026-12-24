import RegionPage from "@/components/RegionPage";

export default function Page() {
  return (
    <RegionPage
      name="Northern England"
      eventSources={[
        {
          url: "/feeds/northern-hebdenbridge-manual.ics",
          format: "ics",
          color: "green",
        },
        {
          url: "/feeds/northern-leeds-manual.ics",
          format: "ics",
          color: "gold",
          textColor: "black",
        },
        {
          url: "/feeds/northern-liverpool-manual.ics",
          format: "ics",
          color: "salmon",
          textColor: "black",
        },
        {
          url: "/feeds/northern-manchester-manual.ics",
          format: "ics",
          color: "blue",
        },
        {
          url: "/feeds/northern-sheffield-manual.ics",
          format: "ics",
          color: "purple",
        },
      ]}
    />
  );
}
