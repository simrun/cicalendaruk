import RegionPage from "@/components/RegionPage";

export default function Page() {
  return (
    <RegionPage
      name="The South West"
      eventSources={[
        {
          url: "/feeds/bristol-manual.ics",
          format: "ics",
          color: "green",
        },
        {
          url: "/feeds/southwest-gloucestershire-manual.ics",
          format: "ics",
          color: "gold",
          textColor: "black",
        },
        {
          url: "/feeds/southwest-devon-manual.ics",
          format: "ics",
          color: "blue",
        },
      ]}
    />
  );
}
