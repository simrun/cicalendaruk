import RegionPage from "@/components/RegionPage";

export default function Page() {
  return (
    <RegionPage
      name="London"
      eventSources={[
        {
          name: "Rick Nodine",
          url: "/feeds/ricknodine.ics",
          format: "ics",
          color: "blue",
        },
        {
          name: "CI Goldsmiths",
          url: "/feeds/cigoldsmiths.ics",
          format: "ics",
          color: "gold",
          textColor: "black",
        },
        {
          name: "Marie Chabert",
          url: "/feeds/mariechabert.ics",
          format: "ics",
          color: "salmon",
        },
        {
          name: "Mark Rietema",
          url: "/feeds/markrietema.ics",
          format: "ics",
          color: "orange",
        },
        {
          name: "Moving Stillness",
          url: "/feeds/london-movingstillness.ics",
          format: "ics",
          color: "purple",
        },
        {
          name: "other London organisers",
          url: "/feeds/london-manual.ics",
          format: "ics",
          color: "green",
        },
        {
          name: "the rest of the UK",
          url: "/feeds/uk-manual.ics",
          format: "ics",
          color: "red",
        },
      ]}
    />
  );
}
