import RegionPage from "@/components/RegionPage";

export default function Page() {
  return (
    <RegionPage
      name="Stroud & Gloucestershire"
      eventSources={[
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
