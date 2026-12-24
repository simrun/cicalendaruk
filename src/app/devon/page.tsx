import RegionPage from "@/components/RegionPage";

export default function Page() {
  return (
    <RegionPage
      name="Devon"
      eventSources={[
        {
          url: "/feeds/southwest-devon-manual.ics",
          format: "ics",
          color: "blue",
        },
      ]}
    />
  );
}
