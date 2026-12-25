import RegionPage from "@/components/RegionPage";

export default function Page() {
  return (
    <RegionPage
      name="The South West"
      eventSources={[
        {
          name: "Bristol",
          url: "/feeds/bristol-manual.ics",
          format: "ics",
          color: "green",
        },
        {
          name: "Stroud & Gloucestershire",
          url: "/feeds/southwest-gloucestershire-manual.ics",
          format: "ics",
          color: "gold",
          textColor: "black",
        },
      ]}
    />
  );
}
